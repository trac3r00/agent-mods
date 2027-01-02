import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const parent = "gpt-6.3-astra";
const child = "gpt-6-luna-fast";
const requests = [];
const server = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const { model, messages } = JSON.parse(body);
  const system = messages.filter(m => ["system", "developer"].includes(m.role)).map(m => m.content).join("\n");
  requests.push({ model, system });
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const send = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({
    id: "chatcmpl-fixture", object: "chat.completion.chunk", created: 1, model,
    choices: [{ index: 0, delta, finish_reason }],
  })}\n\n`);
  send({ role: "assistant" });
  if (requests.length === 1) {
    const args = {
      category: "quick", description: "Offline prompt check", task_summary: "Offline prompt check",
      prompt: "Return the word ready only.", load_skills: [], run_in_background: false,
    };
    send({ tool_calls: [{ index: 0, id: "call_fixture", type: "function", function: { name: "task", arguments: JSON.stringify(args) } }] });
    send({}, "tool_calls");
  } else {
    send({ content: "ready" });
    send({}, "stop");
  }
  res.end("data: [DONE]\n\n");
});

const root = mkdtempSync(join(tmpdir(), "category-child-"));
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const home = join(root, ".omo");
  const agent = join(home, "agent");
  mkdirSync(join(agent, "agent-mods"), { recursive: true });
  writeFileSync(join(home, "omo.jsonc"), JSON.stringify({
    task: { default_execution_mode: "process", process_runner: "child-process" },
    categories: { quick: { models: [`fixture/${child}`] } },
  }));
  writeFileSync(join(agent, "agent-mods", "modules.json"), JSON.stringify({ profile: "lite", enabled: ["intelligence"] }));
  writeFileSync(join(agent, "models.json"), JSON.stringify({ providers: { fixture: {
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`, api: "openai-completions", apiKey: "fixture",
    models: [parent, child].map(id => ({ id, contextWindow: 128000, maxTokens: 8192 })),
  } } }));
  await promisify(execFile)("omo", [
    "--offline", "--no-session", "-e", join(import.meta.dirname, "../dist/src/index.js"),
    "--no-context-files", "--no-skills", "--model", `fixture/${parent}`, "-p", "Check a local prompt fixture.",
  ], {
    cwd: root, timeout: 60000,
    env: {
      HOME: root, USERPROFILE: root, OMO_HOME: home, OMO_CODING_AGENT_DIR: agent, SENPI_CODING_AGENT_DIR: agent,
      PATH: process.env.PATH, TMPDIR: root, TEMP: root, TMP: root, SystemRoot: process.env.SystemRoot,
      AGENT_MODS_NO_OPEN: "1", AGENT_MODS_AUTO_REPAIR: "0",
    },
  });
  assert.deepEqual(requests.map(r => r.model), [parent, child, parent]);
  for (const { model, system } of requests) {
    assert.equal(system.split(`<agent-mods-model key="fixture%2F${model}">`).length, 2, model);
    assert.equal(system.split("<agent-mods-intelligence ").length, 2, model);
    assert.ok(system.includes(`model="${model}"`), model);
  }
  console.log("Category quick: parent -> child -> parent, one matching profile and route per request");
} finally {
  server.close();
  server.closeAllConnections();
  rmSync(root, { recursive: true, force: true });
}
