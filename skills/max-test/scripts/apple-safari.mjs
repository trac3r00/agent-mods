const PAGE_TIMEOUT_MS = 10_000;
const CLEANUP_TIMEOUT_MS = 2_000;

async function command(endpoint, path, { method = 'POST', body, signal, timeout = 15_000 } = {}) {
  const deadline = AbortSignal.timeout(timeout);
  const response = await fetch(`${endpoint}${path}`, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
  }).catch(error => {
    if (deadline.aborted) throw new Error(`Safari ${method} ${path} timed out after ${timeout / 1000}s`);
    throw error;
  });
  const { value } = await response.json();
  if (!response.ok || value?.error) {
    const hint = path === '/session' && value?.message ? ` ${value.message}` : '';
    throw new Error(`Safari ${method} ${path}: ${value?.error ?? response.status}.${hint}`);
  }
  return value;
}

export async function checkPage(endpoint, target, url, expect, signal) {
  const mobile = target.family !== 'mac';
  const alwaysMatch = {
    browserName: 'Safari',
    platformName: mobile ? 'iOS' : 'macOS',
    ...(mobile && {
      'safari:useSimulator': true,
      'safari:deviceType': target.family,
      'safari:deviceUDID': target.udid,
    }),
  };
  const session = await command(endpoint, '/session', {
    body: { capabilities: { alwaysMatch } },
    signal,
    timeout: mobile ? 90_000 : 15_000,
  });
  const id = session.sessionId;
  if (!id) throw new Error('Safari WebDriver did not create a session');

  try {
    await command(endpoint, `/session/${encodeURIComponent(id)}/url`, { body: { url }, signal });
    const result = await command(endpoint, `/session/${encodeURIComponent(id)}/execute/async`, {
      body: {
        script: `const expected = arguments[0], done = arguments[arguments.length - 1];
          const deadline = Date.now() + ${PAGE_TIMEOUT_MS};
          const inspect = () => {
            const body = document.body;
            const text = body?.innerText ?? '';
            if (text.includes(expected) && expected.length > 0) {
              observer.disconnect();
              clearInterval(timer);
              const { clientWidth: width, clientHeight: height, scrollWidth } = document.documentElement;
              done({ matched: true, width, height, overflow: scrollWidth > width });
            } else if (Date.now() >= deadline) {
              observer.disconnect();
              clearInterval(timer);
              done({ matched: false });
            }
          };
          const observer = new MutationObserver(inspect);
          observer.observe(document, { childList: true, subtree: true, characterData: true });
          const timer = setInterval(inspect, 100);
          inspect();`,
        args: [expect],
      },
      signal,
      timeout: PAGE_TIMEOUT_MS + 5_000,
    });
    if (!result?.matched) throw new Error('Rendered page did not contain the expected text');
    return { width: result.width, height: result.height, overflow: result.overflow };
  } finally {
    await command(endpoint, `/session/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      timeout: CLEANUP_TIMEOUT_MS,
    });
  }
}
