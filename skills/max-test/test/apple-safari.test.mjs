import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { checkPage } from '../scripts/apple-safari.mjs';

function execute({ script, args }, text, scrollWidth) {
  const document = {
    body: { innerText: text },
    documentElement: { clientWidth: 390, clientHeight: 844, scrollWidth },
  };
  let value;
  let tick;
  let now = 0;
  runInNewContext(`(function () { ${script} })(...args, done)`, {
    args, document, done: result => { value = result; },
    Date: { now: () => now },
    MutationObserver: class { observe() {} disconnect() {} },
    setInterval: callback => { tick = callback; },
    clearInterval: () => { tick = undefined; },
  });
  now = 11_000;
  tick?.();
  return value;
}

async function fixture({ body = 'Expected content', scrollWidth = 390, cleanupFails = false } = {}) {
  const requests = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const payload = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
    requests.push({ method: request.method, url: request.url, payload });
    response.setHeader('content-type', 'application/json');
    if (request.method === 'POST' && request.url === '/session') {
      response.end(JSON.stringify({ value: { sessionId: 'owned-session', capabilities: {} } }));
    } else if (request.method === 'POST' && request.url === '/session/owned-session/url') {
      response.end(JSON.stringify({ value: null }));
    } else if (request.method === 'POST' && request.url === '/session/owned-session/execute/async') {
      response.end(JSON.stringify({ value: execute(payload, body, scrollWidth) }));
    } else if (request.method === 'DELETE' && request.url === '/session/owned-session') {
      response.end(JSON.stringify({ value: cleanupFails ? { error: 'cleanup failed' } : null }));
    } else {
      response.statusCode = 404;
      response.end(JSON.stringify({ value: { error: 'unknown command', message: 'Unexpected fixture request' } }));
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  return { endpoint: `http://127.0.0.1:${port}`, requests, close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())) };
}

test('checkPage returns dimensions and always deletes the owned session on a match', async t => {
  const mock = await fixture();
  t.after(mock.close);

  assert.deepEqual(
    await checkPage(mock.endpoint, { family: 'mac' }, 'https://private.invalid/path?secret=yes', 'Expected content', new AbortController().signal),
    { width: 390, height: 844, overflow: false },
  );
  assert.deepEqual(mock.requests.map(request => `${request.method} ${request.url}`), [
    'POST /session',
    'POST /session/owned-session/url',
    'POST /session/owned-session/execute/async',
    'DELETE /session/owned-session',
  ]);
  assert.equal(mock.requests[1].payload.url, 'https://private.invalid/path?secret=yes');
});

test('an overflowing page reports viewport width, not document width', async t => {
  const mock = await fixture({ scrollWidth: 800 });
  t.after(mock.close);
  const result = await checkPage(mock.endpoint, { family: 'iPad', udid: 'tablet' }, 'https://example.org', 'Expected');
  assert.deepEqual(result, { width: 390, height: 844, overflow: true });
  assert.equal(mock.requests[0].payload.capabilities.alwaysMatch['safari:deviceType'], 'iPad');
});

test('a failed session teardown must not be reported as a pass', async t => {
  const mock = await fixture({ cleanupFails: true });
  t.after(mock.close);
  await assert.rejects(checkPage(mock.endpoint, { family: 'mac' }, 'https://example.org', 'Expected'), /cleanup failed/);
});

test('checkPage rejects a rendered-body mismatch and still deletes its session', async t => {
  const mock = await fixture({ body: 'Different rendered text' });
  t.after(mock.close);

  await assert.rejects(
    checkPage(mock.endpoint, { family: 'mac' }, 'https://private.invalid', 'Expected content', new AbortController().signal),
    error => {
      assert.match(error.message, /rendered page did not contain/i);
      assert.equal(error.message.includes('private.invalid'), false);
      return true;
    },
  );
  assert.equal(mock.requests.at(-1).method, 'DELETE');
});

test('checkPage sends mobile capabilities only for iOS targets', async t => {
  const mock = await fixture();
  t.after(mock.close);

  await checkPage(mock.endpoint, { family: 'iPhone', udid: 'device-123' }, 'https://private.invalid', 'Expected content', new AbortController().signal);
  const capabilities = mock.requests[0].payload.capabilities.alwaysMatch;
  assert.equal(capabilities.browserName, 'Safari');
  assert.equal(capabilities.platformName, 'iOS');
  assert.equal(capabilities['safari:useSimulator'], true);
  assert.equal(capabilities['safari:deviceType'], 'iPhone');
  assert.equal(capabilities['safari:deviceUDID'], 'device-123');

  const desktop = await fixture();
  t.after(desktop.close);
  await checkPage(desktop.endpoint, { family: 'mac' }, 'https://private.invalid', 'Expected content', new AbortController().signal);
  const desktopCapabilities = desktop.requests[0].payload.capabilities.alwaysMatch;
  assert.equal(desktopCapabilities.platformName, 'macOS');
  assert.equal('safari:useSimulator' in desktopCapabilities, false);
  assert.equal('safari:deviceType' in desktopCapabilities, false);
  assert.equal('safari:deviceUDID' in desktopCapabilities, false);
});
