import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

test("TX preserves a long work list without buying a partial rewrite", async t => {
	const dir = mkdtempSync(join(tmpdir(), "tx-list-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const prior = process.env.OMO_TX_DICTIONARY;
	process.env.OMO_TX_DICTIONARY = "on";
	t.after(() => {
		if (prior === undefined) delete process.env.OMO_TX_DICTIONARY;
		else process.env.OMO_TX_DICTIONARY = prior;
	});
	const calls = [];
	const input = hooks("heavy", async prompt => { calls.push(prompt); }).get("input");
	const send = async request => {
		const { text } = await input({ source: "interactive", text: `TX ${request}` },
			{ cwd: dir, agentDir: dir, ui: { notify() {} } });
		assert.ok(text.startsWith(request));
		return JSON.parse(readFileSync(join(dir, "agent-mods/tx/last.json"), "utf8"));
	};
	const first = "고쳐줘: - 자막 싱크\n- 검색\n- 저장\n- 미리보기";
	const examples = "\n> - 인용\n```\n- example\n- example\n```\n2026. 12. 27. 기록";
	const short = await send(first + examples);
	assert.equal(calls.length, 1);
	assert.equal(short.policy.listItems, 4);
	const long = await send(first + "\n5. 내보내기\n6) 자동 저장\n* 복구\n+ 초기화" + examples);
	assert.equal(calls.length, 1);
	assert.equal(long.policy.listItems, 8);
	assert.ok(long.route.dictionary.terms.some(term => term.en === "subtitle timing"));
	for (const stride of [1, 2]) {
		const targets = Array.from({ length: 8 }, (_, i) => i % stride ? `- src/${i}.ts` : `- \`src/${i}.ts\``);
		const files = await send(`고쳐줘:\n${targets.join("\n")}\n\`- example\`${examples}`);
		assert.equal(files.policy.listItems, 8);
		assert.equal(calls.length, 1);
	}
	assert.equal((await send("- 자막 수정해줘\n- 검색 고쳐줘")).policy.listItems, 2);
	const report = await send(`분석만 해줘. 수정하지 마\n${first}`);
	assert.equal(report.policy.listItems, undefined);
});

test("English TX keeps useful terms without Korean in the message or saved dictionary", async () => {
	const dir = mkdtempSync(join(tmpdir(), "tx-english-"));
	const prior = process.env.OMO_TX_DICTIONARY;
	try {
		process.env.OMO_TX_DICTIONARY = "on";
		execFileSync("git", ["init", "-q", dir]);
		const term = { said: ["wobble"], ko: "흔들림", en: "layout shift", means: "레이아웃 이동", path: "src/화면.ts" };
		mkdirSync(join(dir, "src"));
		writeFileSync(join(dir, term.path), "export const wobble = 1;");
		writeFileSync(join(dir, "src/wobble.ts"), "export const wobble = 2;");
		writeFileSync(join(dir, ".harness.json"), JSON.stringify({ terms: [term] }));
		const request = "Fix wobble and lag when the API is timing out";
		const bilingual = { ko: "지연 수정", en: request, usual: "가", terms: [{ said: "lag", ko: "지연", en: "latency", means: "느림" }] };
		for (const reply of [bilingual, { en: request, terms: [{ said: "lag", en: "latency" }] }, { en: "Fix 지연", usual: "ㄱ" }, undefined]) {
			const result = await hooks("standard", async () => JSON.stringify(reply)).get("input")(
				{ source: "interactive", text: `TX ${request}` }, { cwd: dir, agentDir: dir, ui: { notify() {} } });
			const saved = JSON.parse(readFileSync(join(dir, "agent-mods/tx/last.json"), "utf8"));
			assert.doesNotMatch(result.text + JSON.stringify(saved.route), /\p{Script=Hangul}|KO:/u);
			assert.ok(result.text.startsWith(request));
			assert.ok(result.text.includes("src/wobble.ts"));
			assert.match(result.text, /"wobble" = layout shift/);
			assert.match(result.text, /"timing out" = request timeout/);
			if (reply?.terms) {
				assert.match(result.text, /"lag" = latency/);
				assert.ok(result.text.includes(`EN: ${request}`));
			}
		}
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
