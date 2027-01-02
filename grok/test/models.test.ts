import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { appendFileSync, cpSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { test } from "node:test";
import { promisify } from "node:util";

const models = ["grok-4.7", "grok-4.7-build-fast", "grok-4.6", "grok-4.5", `custom-${randomUUID()}`];
const catalog = models.map(id => ({ id, object: "model", created: 1710000000, owned_by: "xai" }));
const requests = new Map<string, { model: string; payload: string }>();

function stream(path: "/chat/completions" | "/responses", model: string, receipt: string) {
	const frame = (data: object) => `data: ${JSON.stringify(data)}\n\n`;
	if (path === "/chat/completions") {
		const delta = { role: "assistant", content: receipt };
		return frame({
			id: "chatcmpl-local", created: 1710000000, object: "chat.completion.chunk", model,
			choices: [{ index: 0, delta, finish_reason: "stop" }],
		}) + "data: [DONE]\n\n";
	}
	const item = {
		type: "message", id: "msg_local", status: "completed", role: "assistant",
		content: [{ type: "output_text", text: receipt, annotations: [] }],
	};
	const response = { id: "resp_local", created_at: 1710000000, object: "response", model };
	return [
		{ type: "response.created", response: { ...response, status: "in_progress", output: [] } },
		{ type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } },
		{ type: "response.output_text.delta", item_id: item.id, output_index: 0, content_index: 0, delta: receipt },
		{ type: "response.output_item.done", output_index: 0, item },
		{ type: "response.completed", response: { ...response, status: "completed", output: [item] } },
	].map((event, sequence_number) => `event: ${event.type}\n${frame({ ...event, sequence_number })}`).join("");
}

const server = createServer((req, res) => {
	const path = req.url;
	if (path !== "/responses" && path !== "/chat/completions") {
		res.setHeader("content-type", "application/json");
		res.end(path === "/models" ? JSON.stringify({ object: "list", data: catalog }) : "{}");
		return;
	}
	text(req).then(raw => {
		const body: unknown = JSON.parse(raw);
		assert.ok(body && typeof body === "object" && "model" in body && typeof body.model === "string");
		const input = "input" in body ? body.input : "messages" in body ? body.messages : undefined;
		assert.ok(Array.isArray(input));
		const receipt = randomUUID();
		requests.set(receipt, { model: body.model, payload: JSON.stringify(input) });
		res.writeHead(200, { "content-type": "text/event-stream" });
		res.end(stream(path, body.model, receipt));
	}).catch(error => res.destroy(error));
});

void test("Grok delivers each skill and the reviewer to the selected model", async t => {
	const home = mkdtempSync(join(tmpdir(), "grok-models-"));
	t.after(() => {
		server.close();
		server.closeAllConnections();
		rmSync(home, { recursive: true, force: true });
	});
	const ready = once(server, "listening");
	server.listen(0, "127.0.0.1");
	await ready;
	const address = server.address();
	assert.ok(address && typeof address === "object");
	const api = `http://127.0.0.1:${address.port}`;
	const env = {
		HOME: home, USERPROFILE: home, GROK_HOME: join(home, ".grok"), PATH: process.env.PATH,
		GROK_DISABLE_AUTOUPDATER: "1", GROK_MEMORY: "0", XAI_API_KEY: "xai-offline-fixture",
		XAI_API_BASE_URL: api, GROK_XAI_API_BASE_URL: api, GROK_CLI_CHAT_PROXY_BASE_URL: api,
	};
	const exec = promisify(execFile);
	const grok = (args: string[]) => exec("grok", args, { env, cwd: home, timeout: 15000 });
	const plugin = join(home, "plugin");
	for (const path of ["plugin.json", "skills", "agents"]) {
		cpSync(join(import.meta.dirname, "..", path), join(plugin, path), { recursive: true });
	}
	const reviewer = join(plugin, "agents", "gate-reviewer.md");
	const cases = ["max-build", "max-test", "max-qa", "gate-reviewer"].map(name => {
		const marker = randomUUID();
		const agent = name === "gate-reviewer";
		appendFileSync(agent ? reviewer : join(plugin, "skills", name, "SKILL.md"), `\n${marker}\n`);
		return { name, marker, agent };
	});
	await grok(["plugin", "install", plugin, "--trust"]);
	for (const model of models) {
		for (const { name, marker, agent } of cases) {
			const input = `호출 확인 ${randomUUID()}`;
			requests.clear();
			const { stdout } = await grok([
				"--model", model, "--output-format", "json", "--max-turns", "1", "--permission-mode", "dontAsk",
				"--disable-web-search", ...(agent ? ["--agent", reviewer, "-p", input] : ["-p", `/mods:${name} ${input}`]),
			]);
			const result: unknown = JSON.parse(stdout);
			assert.ok(result && typeof result === "object" && "stopReason" in result && "text" in result);
			assert.equal(result.stopReason, "end_turn", `${model}: ${name}`);
			assert.ok(typeof result.text === "string");
			const sent = requests.get(result.text);
			assert.ok(sent, `No response receipt for ${name} on ${model}`);
			assert.equal(sent.model, model, name);
			assert.ok(sent.payload.includes(marker), `Missing ${name} instructions on ${model}`);
			assert.ok(sent.payload.includes(input), `Missing ${name} argument on ${model}`);
		}
	}
	console.log(`PASS: ${models.length} model selections × ${cases.length} Grok entry points (local API)`);
});
