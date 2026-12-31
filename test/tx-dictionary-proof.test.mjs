import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tx from "../src/modules/tx/index.ts";

function hooks(tier, rewrite) {
	const handlers = new Map();
	tx({ on: (name, fn) => handlers.set(name, fn), getCommands: () => [], getAllTools: () => [], setThinkingLevel() {} },
		undefined, async () => JSON.stringify({ tier, intent: "fix", skills: [], flow: "deliver", delegation: [], connectors: [], reason: "fix" }),
		async () => () => [], rewrite);
	return handlers;
}

test("real TX input keeps the original domain request on a dictionary outage; off stays off", async () => {
	const dir = mkdtempSync(join(tmpdir(), "tx-turn-proof-"));
	const prior = process.env.OMO_TX_DICTIONARY;
	const input = "영상 자막 싱크가 안 맞아. 수정해줘";
	try {
		const send = async (tier, rewrite, request = input) => {
			const result = await hooks(tier, rewrite).get("input")({ source: "interactive", text: `TX ${request}` },
				{ cwd: dir, agentDir: dir, ui: { notify() {} } });
			assert.ok(result.text.startsWith(request));
			return result.text;
		};
		process.env.OMO_TX_DICTIONARY = "on";
		for (const reply of [async () => undefined, async () => "not JSON", async () => { throw new Error("offline"); }]) {
			assert.match(await send("standard", reply), /subtitle timing/);
		}
		let calls = 0;
		const rewrite = async () => { calls++; };
		const quick = await send("quick", rewrite, "자막 싱크가 뭔지 알려줘");
		assert.match(quick, /tier="quick"/);
		assert.match(quick, /subtitle timing/);
		assert.equal(calls, 0);
		assert.match(await send("quick", rewrite), /tier="standard"/);
		assert.equal(calls, 1);
		process.env.OMO_TX_DICTIONARY = "off";
		assert.doesNotMatch(await send("standard", rewrite), /subtitle timing/);
		assert.equal(calls, 1);
	} finally {
		if (prior === undefined) delete process.env.OMO_TX_DICTIONARY;
		else process.env.OMO_TX_DICTIONARY = prior;
		rmSync(dir, { recursive: true, force: true });
	}
});

test("standard TX reuses only an identical full skill in the same payload and tier", () => {
	const send = hooks("standard").get("before_provider_request");
	const rules = readFileSync(new URL("../skills/max-build/SKILL.md", import.meta.url), "utf8");
	const message = (task, tier = "standard", body = rules) => ({
		role: "user", content: `The user explicitly invoked the "max-build" skill. Follow the instructions in <skill-instruction> as binding for this request, while respecting higher-priority instructions.\n\n<skill-instruction name="max-build" location="/skills/max-build/SKILL.md">\n${body}\n</skill-instruction>\n\n<user-request>\n${task}\n<tx-mode tier="${tier}" route="max-build">\nwork\n</tx-mode>\n</user-request>`,
	});
	const first = message("자막 싱크를 고쳐줘");
	const next = message("배포하지 말고 테스트해줘");
	const payload = { messages: [first, next] };
	const result = send({ payload }) ?? payload;
	assert.equal(result.messages[0].content, first.content);
	const compact = result.messages[1].content;
	assert.equal(compact.slice(compact.indexOf("<user-request>")), next.content.slice(next.content.indexOf("<user-request>")));
	assert.ok(compact.length * 10 < next.content.length);
	for (const messages of [[next], [first, message("next", "heavy")], [first, message("next", "standard", `${rules} changed`)]])
		assert.equal(send({ payload: { messages } }), undefined);
});
