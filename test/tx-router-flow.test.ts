import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI } from "@code-yeongyu/senpi";
import { engineEntry } from "../src/shared/engine.ts";
import source from "../src/modules/tx/index.ts";
import { PLAN_DIRECTIVE, type Scan } from "../src/modules/tx/route.ts";
import { ASSISTANT_QUESTION, GO_AHEAD, type Flow } from "./tx-corpus.ts";
import { useTempDir } from "./tmp.ts";

const dist: typeof source = (await import(join(import.meta.dir, "../dist/src/modules/tx/index.js"))).default;
const scan: Scan = (await import(engineEntry(realpathSync(join(import.meta.dir, "../.host/senpi"))))).findReservedKeywordSpans;
const temp = useTempDir("tx-router-");
const path = process.env.PATH;
beforeAll(() => { process.env.PATH = join(import.meta.dir, "no-browser-probes"); });
afterAll(() => { if (path === undefined) delete process.env.PATH; else process.env.PATH = path; });

interface Case {
	q: string;
	reply: "deliver" | "report" | "plan" | "DELIVER" | "missing" | "broken" | "throws";
	want: Flow;
	noScan?: boolean;
	heavy?: boolean;
	review?: boolean;
	build?: boolean;
}

const cases: Case[] = [
	{ q: "tidy the logs", reply: "deliver", want: "deliver" },
	{ q: "list the fix options", reply: "report", want: "answer" },
	{ q: "review the parser", reply: "report", want: "advise" },
	{ q: "Review the API update for regressions", reply: "throws", want: "advise" },
	{ q: "Just review the API update for regressions", reply: "throws", want: "advise" },
	{ q: "Could you please just review the bug fix?", reply: "deliver", want: "advise" },
	{ q: "로그인 버그 수정안을 검토해줘", reply: "deliver", want: "advise" },
	{ q: "기능을 어떻게 구현해야 할지 알려줘", reply: "deliver", want: "answer" },
	{ q: "Review the API update and fix any bugs", reply: "throws", want: "deliver" },
	{ q: "Fix the API bug; do not add dependencies", reply: "deliver", want: "deliver" },
	{ q: "Fix the API bug and do not add dependencies", reply: "deliver", want: "deliver" },
	{ q: "Do not add a module and do not refactor it", reply: "throws", want: "answer" },
	{ q: "Do not add dependencies; fix the API bug", reply: "throws", want: "deliver" },
	{ q: "Do not refactor the API. Explain the tradeoffs.", reply: "deliver", want: "answer" },
	{ q: "수정 금지. 고쳐줘", reply: "deliver", want: "answer" },
	{ q: "do not edit the config; update the parser", reply: "deliver", want: "answer" },
	{ q: `fix ${"x".repeat(3100)} "do not edit" ${"y".repeat(1100)}`, reply: "deliver", want: "answer" },
	{ q: "계획만 세우지 말고 구현해줘", reply: "deliver", want: "deliver" },
	{ q: "ulw-plan으로 정리해줘", reply: "plan", want: "plan" },
	{ q: "fix the parser", reply: "plan", want: "answer" },
	{ q: "ulw-plan fix the parser", reply: "plan", want: "answer", noScan: true },
	{ q: "$ulw-plan fix the parser", reply: "deliver", want: "plan" },
	{ q: "ulw-plan이 뭐야?", reply: "report", want: "advise" },
	{ q: "ulw-plan 금지, 그냥 고쳐줘", reply: "deliver", want: "deliver" },
	{ q: "ULW 로그인 버그 잡아줘", reply: "deliver", want: "deliver", heavy: true },
	{ q: "계속", reply: "deliver", want: "answer" },
	{ q: "add a cache after ultrabrain review", reply: "deliver", want: "deliver", review: true },
	{ q: "ulw-plan이 뭐야?", reply: "DELIVER", want: "plan" },
	{ q: "ulw-plan이 뭐야?", reply: "missing", want: "plan" },
	{ q: "fix the parser", reply: "broken", want: "deliver" },
	{ q: "fix the parser", reply: "throws", want: "deliver" },
];

function fixture(tx: typeof source, row: Case) {
	const agentDir = temp();
	const handlers = new Map<string, (event: object, ctx: object) => unknown>();
	const messages: { role: string; content: string; toolName?: string; isError?: boolean }[] = [{ role: "user", content: "do not edit; ulw-plan" }];
	const sessionManager = {
		getSessionId: () => "router",
		getBranch: async () => messages.map(message => ({ type: "message", message })),
	};
	const ctx = { agentDir, sessionManager, thinkingLevel: "medium", ui: { notify() {} } };
	let calls = 0;
	const pi = {
		on: (name: string, fn: (event: object, ctx: object) => unknown) => handlers.set(name, fn),
		getCommands: () => row.build ? ["aside-browser", "max-build", "programming", "finish-pr"].map(name => ({ name: `skill:${name}`, source: "skill" })) : [],
		getAllTools: () => [{ name: "task", description: "Available categories:\n- ultrabrain: review" }, { name: "request_user_input" }],
		setThinkingLevel(level: string) { ctx.thinkingLevel = level; },
	};
	tx(pi as unknown as ExtensionAPI, undefined, async () => {
		calls++;
		if (row.reply === "throws") throw new Error("router unavailable");
		if (row.reply === "broken") return '{"flow":"report"';
		const skills = row.build ? [{ name: "max-build", mode: "master" }] : [];
		return JSON.stringify({ tier: "standard", flow: row.reply === "missing" ? undefined : row.reply, intent: "$ulw-execute", skills });
	}, async () => row.noScan ? undefined : scan, undefined, () => ({ aside: true }));
	function emit(name: string, event: object = {}) {
		const handler = handlers.get(name);
		if (!handler) throw new Error(`Missing ${name}`);
		return handler(event, ctx);
	}
	return {
		messages,
		calls: () => calls,
		record: () => JSON.parse(readFileSync(join(agentDir, "agent-mods/tx/last.json"), "utf8")),
		async input(text: string) {
			const result = await emit("input", { source: "interactive", attribution: "user", text });
			if (!result || typeof result !== "object" || !("text" in result) || typeof result.text !== "string")
				throw new Error("Expected transformed input");
			messages.push({ role: "user", content: result.text }, { role: "assistant", content: ASSISTANT_QUESTION });
			return result.text;
		},
		abort: () => emit("session_abort"),
		settle: () => emit("agent_before_settle", {
			context: { contextMessages: messages, pendingMessages: [] }, outcome: "completed", entries: [], continue: false,
		}),
	};
}

for (const [surface, tx] of Object.entries({ source, dist })) {
	const links = Array.from({ length: 9 }, (_, i) => `https://example.org/pr/read-only/${i}?id=TX`).join(" ; ");
	const build = `${links} - 이걸 기반으로 기존 제품을 처음부터끝까지 만들어`;
	for (const reply of ["throws", "deliver"] as const) test(`${surface}: source-led builds stay in delivery until checked (router: ${reply})`, async () => {
		const f = fixture(tx, { q: build, reply, want: "deliver", build: true });
		const sent = await f.input(`TX ${build}`);
		expect(sent.split("\n")[0]).toBe(`$aside-browser $max-build ${build}`);
		expect(f.record().route).toMatchObject({ references: 9, tier: "heavy" });
		expect(f.calls()).toBe(1);
		f.messages.pop();
		f.messages.push({ role: "toolResult", toolName: "apply_patch", content: "" },
			{ role: "toolResult", toolName: "todo", content: "" }, { role: "assistant", content: "완료했습니다." });
		expect(await f.settle()).toMatchObject({ continue: true });
		expect(await f.settle()).toBeUndefined();
	});

	test(`${surface}: an explicit build mode remains the user's choice`, async () => {
		const q = `$max-build master ${build}`;
		const f = fixture(tx, { q, reply: "deliver", want: "deliver", build: true });
		expect((await f.input(`TX ${q}`)).split("\n")[0]).toBe(q);
		expect(f.record().policy.delivery).toBeUndefined();
	});

	test(`${surface}: only live links count and report-only requests cannot start delivery`, async () => {
		const q = "https://example.org/a `https://example.org/b` 파일 변환기를 만들어";
		const f = fixture(tx, { q, reply: "deliver", want: "deliver", build: true });
		await f.input(`TX ${q}`);
		expect(f.record().route.references).toBe(1);
		await f.input(`TX ${links} - 분석만 해줘`);
		expect(f.record().policy.flow).toBe("answer");
		expect(f.record().route.skills.map((s: { name: string }) => s.name)).toEqual(["aside-browser"]);
		expect(await f.settle()).toBeUndefined();
	});

	for (const failed of [true, false]) test(`${surface}: after an edit, a check tool error cannot count as success (failed=${failed})`, async () => {
		const q = "implement the parser API";
		const f = fixture(tx, { q, reply: "deliver", want: "deliver", build: true });
		await f.input(`TX ${q}`);
		f.messages.pop();
		f.messages.push({ role: "toolResult", toolName: "edit", content: "" },
			{ role: "toolResult", toolName: "eval", content: "", isError: failed }, { role: "assistant", content: "완료했습니다." });
		if (failed) expect(await f.settle()).toMatchObject({ continue: true });
		expect(await f.settle()).toBeUndefined();
	});

	for (const row of cases) test(`${surface}: ${row.reply} → ${row.want}: ${row.q.slice(0, 50)}`, async () => {
		const f = fixture(tx, row);
		const text = await f.input(`TX ${row.q}`);
		expect(text).toContain(`flow="${row.want}"`);
		expect(text.includes(PLAN_DIRECTIVE)).toBe(row.want === "plan");
		expect(text).not.toContain("$ulw-execute");
		const { route, policy, historyTurns } = f.record();
		expect(historyTurns).toBe(1);
		expect(route.flow).toBe(["deliver", "report", "plan"].includes(row.reply) ? row.reply : undefined);
		expect(route.via).toBe(row.q.startsWith("$") ? "explicit" : ["broken", "throws"].includes(row.reply) ? "rules" : "model");
		if (row.heavy) expect(route.tier).toBe("heavy");
		if (row.review) expect(policy.review).toEqual({ name: "ultrabrain", available: true });
		const first = await f.settle();
		if (row.want === "advise") expect(first).toMatchObject({ entries: [{ content: expect.stringContaining("request_user_input") }] });
		else if (row.want === "deliver" && !row.review) expect(first).toMatchObject({ continue: true });
		else expect(first).toBeUndefined();
		expect(await f.settle()).toBeUndefined();
		if (row.q === "ulw-plan 금지, 그냥 고쳐줘") expect(await f.input(GO_AHEAD)).toContain('flow="resume"');
		expect(f.calls()).toBe(1);
	});

	test(`${surface}: repeated aborts clear a routed delivery`, async () => {
		const f = fixture(tx, { q: "tidy the logs", reply: "deliver", want: "deliver" });
		expect(await f.input("TX tidy the logs")).toContain('flow="deliver"');
		await f.abort();
		await f.abort();
		expect(await f.settle()).toBeUndefined();
	});
}
