import { expect, test } from "bun:test";
import type { ExtensionAPI } from "@code-yeongyu/senpi";
import { join } from "node:path";
import { readFileSync, realpathSync } from "node:fs";
import { engineEntry } from "../src/shared/engine.ts";
import { writeJsonAtomic } from "../src/shared/data.ts";
import tx from "../src/modules/tx/index.ts";
import { ASSISTANT_QUESTION, WORDING_ROWS } from "./tx-corpus.ts";
import { useTempDir } from "./tmp.ts";

const temp = useTempDir("tx-flow-");
interface Routing {
	readonly skills: readonly string[];
	readonly reply?: string;
}

function fixture(config: object = {}, tools = ["request_user_input", "read"], routing?: Routing) {
	const agentDir = temp();
	writeJsonAtomic(join(agentDir, "agent-mods", "tx.json"), config);
	const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
	const messages: { role: string; content: string; toolName?: string; isError?: boolean }[] = [];
	const manager = {
		getSessionId: () => "s1", getLeafId: () => "leaf",
		getBranch: async () => messages.map(message => ({ type: "message", message })),
	};
	const ctx = { sessionManager: manager, agentDir, ui: { notify() {} }, thinkingLevel: "medium" };
	let calls = 0;
	tx({
		on: (event: string, handler: (event: unknown, ctx: unknown) => unknown) => handlers.set(event, handler),
		getCommands: () => (routing?.skills ?? ["max-build"]).map(name => ({ name: `skill:${name}`, source: "skill" })),
		getAllTools: () => tools.map(name => name === "task" ? { name, description: "Available categories:\n- deep: Deep lane" } : { name }), getActiveTools: () => tools, setThinkingLevel() {},
	} as unknown as ExtensionAPI, undefined, async () => {
		calls++;
		return routing ? routing.reply : '{"tier":"standard","intent":"Report only"}';
	});
	return {
		messages, calls: () => calls, handlers, agentDir, manager,
		last: () => JSON.parse(readFileSync(join(agentDir, "agent-mods/tx/last.json"), "utf8")),
		async input(text: string, attribution = "user") {
			const result = await handlers.get("input")!({ source: "interactive", attribution, text }, ctx) as { action: string; text?: string };
			messages.push({ role: "user", content: result.text ?? text });
			return result;
		},
		async settle(outcome = "completed", pendingMessages: unknown[] = []) {
			return handlers.get("agent_before_settle")?.({
				context: { contextMessages: messages, pendingMessages }, outcome, entries: [], continue: false,
			}, ctx);
		},
	};
}

const coding = ["max-build", "programming", "debugging", "max-test", "max-fast", "refactor", "frontend", "visual-qa", "swarm"];
const thin = JSON.stringify({ tier: "quick", flow: "deliver", skills: [] });

test.each([
	["결제 모듈을 새 아키텍쳐로 리팩토링해줘", undefined, "heavy", ["max-build", "refactor", "programming"]],
	["프론트엔드 대시보드에 필터 추가하고 회귀 테스트도 작성해줘", undefined, "standard", ["max-build", "frontend", "visual-qa"]],
	["add pagination to the products API", undefined, "standard", ["max-build", "programming"]],
	["로그인 버그를 고쳐줘", thin, "standard", ["max-build", "debugging", "programming"]],
	["캐시 모듈 구조 개선해줘", thin, "standard", ["max-build", "programming"]],
	["구독 API 구현해줘", '{"tier":"standard","skills":["swarm"]}', "standard", ["max-build", "programming"]],
	["debugging 없이 로그인 버그를 고쳐줘", thin, "standard", ["max-build", "programming"]],
	["테스트 추가해줘", undefined, "standard", ["max-test"]],
	["지금 프로젝트에 인증 기능 구현 ㄱㄱ", undefined, "heavy", ["max-build", "programming"]],
	["앱 디자인을 구현해주세요", '{"tier":"standard","flow":"deliver","skills":["frontend","visual-qa"]}', "standard", ["max-build", "frontend", "visual-qa"]],
	["화면 말고 CLI와 API를 추가하고 기존 아키텍처를 개선해주세요.", undefined, "heavy", ["max-build", "programming"]],
	["로그인 화면 테스트만 진행해줘", undefined, "standard", ["max-test"]],
	["로그인 화면 테스트만 진행해줘", thin, "standard", ["max-test"]],
	["프론트엔드 화면 만들어줘. 회귀 테스트도 작성해줘.", undefined, "standard", ["max-build", "frontend", "visual-qa"]],
	["UI 성능을 최적화해줘", undefined, "standard", ["max-fast"]],
	["UI 성능을 최적화해줘", thin, "standard", ["max-fast"]],
	["새로운 화면을 빠르게 구현해줘", thin, "standard", ["max-build", "frontend", "visual-qa"]],
	["파일 변환기를 만들어줘", thin, "standard", ["max-build"]],
	["구독 API 고쳐줘. 테스트는 실행하지 마.", undefined, "standard", ["max-build", "programming"]],
	["권한 관리를 개선해주세요", thin, "heavy", ["max-build", "programming"]],
	["인증 API를 만들고 단위 테스트 작성해줘", undefined, "heavy", ["max-build", "max-test", "programming"]],
	["프로젝트를 분석해서 최적화 진행", thin, "standard", ["max-fast"]],
] as const)("TX delivers %s through installed skills even without a usable skill selection", async (request, reply, tier, wanted) => {
	const f = fixture({}, [], { skills: coding, reply });
	const result = await f.input(`TX ${request}`);
	expect(result.text?.split("\n")[0]).toBe([...wanted.map(name => `$${name}`), request].join(" "));
	expect(f.last()).toMatchObject({ policy: { flow: "deliver" }, route: { tier } });
	if (tier === "heavy") expect(f.last().policy.delivery).toBe("architecture");
	expect(f.calls()).toBe(1);
});

test.each([
	["$max-test dogfood 로그인 버그 고쳐줘", thin],
	["고치지 마. 결제 모듈 아키텍처 분석만 해줘", thin],
	["do not add caching to the API, explain the tradeoffs", undefined],
	["리팩토링 방법 설명만 해줘", undefined],
	["$ulw-plan 결제 API 구현해줘", thin],
	["fix a typo in the API title", thin],
	["구현하고 작업이 느려졌는데 왜 그런지 설명만 해줘", thin],
	["기능을 구현하고 작업이 느려졌어. 왜 그럴까?", undefined],
	["버그가 왜 생기는지 분석만 해줘", thin],
	["캐시 구현 방법만 설명해줘", thin],
	["기능 수정하지 말고 원인 알려줘", thin],
	["no changes, just review the proposed fix", undefined],
] as const)("automatic coding skills leave explicit, report, planner and quick requests alone: %s", async (text, reply) => {
	const f = fixture({}, [], { skills: coding, reply });
	expect((await f.input(`TX ${text}`)).text?.split("\n")[0]).toBe(text);
	expect(f.last().policy.delivery).toBeUndefined();
});

test("an inline swarm invocation leaves worker selection to the skill, including a misleading router draft", async () => {
	const f = fixture({}, ["task"], { skills: coding, reply: '{"tier":"heavy","flow":"deliver","skills":["max-build"],"delegation":[{"category":"deep","part":"work"}]}' });
	const request = "API 구현해주세요 $swarm";
	expect((await f.input(`TX ${request}`)).text?.split("\n")[0]).toBe(request);
	expect(f.last().route).toMatchObject({ via: "explicit", skills: [{ name: "swarm" }], delegation: [] });
});

test("a verification restriction survives the final edit", async () => {
	const f = fixture({}, [], { skills: coding, reply: thin });
	await f.input("TX 필터 API 구현해줘. 테스트는 실행하지 마.");
	f.messages.push({ role: "toolResult", toolName: "edit", isError: false, content: "" }, { role: "assistant", content: "반영했습니다." });
	expect(await f.settle()).toBeUndefined();
});

test("only installed skills are added and library reference work uses the available docs connector", async () => {
	const f = fixture({}, ["mcp_context7_query-docs"], { skills: ["programming"], reply: thin });
	const result = await f.input("TX implement the cache API using the latest library docs");
	expect(result.text?.split("\n")[0]).toBe("$programming implement the cache API using the latest library docs");
	expect(f.last().route.connectors).toEqual(["mcp_context7"]);
});

test("a refused docs connector stays out even if the classifier returns it", async () => {
	const f = fixture({}, ["mcp_context7_query-docs"], { skills: coding, reply: '{"flow":"deliver","tier":"standard","connectors":["mcp_context7"]}' });
	await f.input("TX implement the API from the latest library docs without Context7");
	expect(f.last().route.connectors).toEqual([]);
});

test.each([
	["apply_patch", false, true], ["edit", false, true], ["write", true, false], ["eval", false, false], ["request_user_input", false, false],
] as const)("an unchecked final edit gets one verification turn, respecting %s (error=%s)", async (toolName, isError, needsCheck) => {
	const f = fixture({}, [], { skills: coding, reply: thin });
	await f.input("TX implement pagination in the API");
	f.messages.push({ role: "toolResult", toolName: "write", content: "", isError: false },
		{ role: "toolResult", toolName, content: "", isError }, { role: "assistant", content: "구현했습니다." });
	expect(await f.settle("completed", [{}])).toBeUndefined();
	if (needsCheck) expect(await f.settle()).toMatchObject({ continue: true, entries: [{ type: "custom_message" }] });
	expect(await f.settle()).toBeUndefined();
});

for (const row of WORDING_ROWS.filter(row => row.level === "purpose")) {
	test(`${row.id} follow-through respects the requested scope: ${row.q}`, async () => {
		const f = fixture();
		const flow = row.after?.flow ?? row.base.flow;
		const result = await f.input(`TX ${row.q}`);
		expect(result.text).toContain(`flow="${flow}"`);
		f.messages.push({ role: "assistant", content: ASSISTANT_QUESTION });
		if (flow === "answer") expect(await f.settle()).toBeUndefined();
		else expect(await f.settle()).toMatchObject({ continue: true, entries: [{ type: "custom_message" }] });
		expect(await f.settle()).toBeUndefined();
	});
}

test("a Korean go-ahead applies only to the preceding TX proposal, without a second classifier or report brief", async () => {
	const f = fixture();
	await f.input("TX 저장 버튼 오류를 조사해줘");
	f.messages.push({ role: "assistant", content: "버튼 연결을 수정할까요?" });
	const next = await f.input("작업 ㄱㄱ ");
	expect(next.action).toBe("transform");
	expect(next.text).toContain('flow="resume"');
	expect(next.text).not.toContain("Report only");
	expect(f.calls()).toBe(1);
});

test("native Senpi dispatch admits one corrective entry for a promise with no execution", async () => {
	const f = fixture({ thinking: false });
	const host = await import(engineEntry(realpathSync(join(import.meta.dir, "../.host/senpi"))));
	const handlers = new Map(Array.from(f.handlers, ([k, v]) => [k, [v]]));
	const extension = { path: "tx", handlers, sourceInfo: { source: "local" }, tools: new Map() };
	const runner = new host.ExtensionRunner([extension], host.createExtensionRuntime(), f.agentDir, f.manager, new host.ModelRegistry({}));
	const noop = () => undefined;
	runner.bindCore({ getActiveTools: () => ["read"] }, {
		getAgentDir: () => f.agentDir, isProjectTrusted: () => true, isIdle: () => false, getSignal: noop,
		getModel: noop, getServiceTier: noop, sessionSettings: runner.createContext().sessionSettings,
	});
	const input = await runner.emitInput("TX 저장 오류를 수정해줘", undefined, "interactive", undefined, "u1", "user");
	expect(input.action).toBe("transform");
	f.messages.push({ role: "user", content: input.text }, { role: "assistant", content: "이제 수정하겠습니다." });
	const settle = () => runner.emitBoundary({ type: "agent_before_settle", outcome: "completed" }, (entries: unknown[]) => ({
		contextMessages: f.messages, pendingMessages: [], contextEntries: [], llmMessages: [], canContinue: entries.length > 0,
	}));
	expect(await settle()).toMatchObject({ continue: true, entries: [{ type: "custom_message" }] });
	expect(await settle()).toMatchObject({ continue: false, entries: [] });
});

test("an unrelated answer, an agent, or history disabled cannot supply a go-ahead", async () => {
	for (const [config, sender] of [[{ context: "off" }, "user"], [{}, "agent"]] as const) {
		const f = fixture(config);
		await f.input("TX 오류 분석해줘");
		f.messages.push({ role: "assistant", content: "진행할까요?" });
		expect((await f.input("작업 ㄱㄱ", sender)).action).toBe("continue");
	}
});

test("view and tool policy resolve separately; an unavailable question tool cannot trigger a new turn", async () => {
	const f = fixture({ view: "outside", tools: "minimal" }, ["read"]);
	await f.input("TX 저장 오류 조사해줘");
	const last = JSON.parse(readFileSync(join(f.agentDir, "agent-mods/tx/last.json"), "utf8"));
	expect(last.policy).toEqual({ view: "outside", tools: "minimal", flow: "advise" });
	f.messages.push({ role: "assistant", content: "구현할까요?" });
	expect(await f.settle()).toBeUndefined();
});

test("environment overrides local view and tools without changing the user's request", async () => {
	const oldView = process.env.OMO_TX_VIEW, oldTools = process.env.OMO_TX_TOOLS;
	try {
		process.env.OMO_TX_VIEW = "both";
		process.env.OMO_TX_TOOLS = "discover";
		const f = fixture({ view: "inside", tools: "minimal" });
		const result = await f.input("TX 버튼을 고쳐줘");
		expect(result.text?.startsWith("버튼을 고쳐줘\n")).toBe(true);
		const last = JSON.parse(readFileSync(join(f.agentDir, "agent-mods/tx/last.json"), "utf8"));
		expect(last.policy).toMatchObject({ view: "both", tools: "discover", question: "request_user_input" });
	} finally {
		if (oldView === undefined) delete process.env.OMO_TX_VIEW; else process.env.OMO_TX_VIEW = oldView;
		if (oldTools === undefined) delete process.env.OMO_TX_TOOLS; else process.env.OMO_TX_TOOLS = oldTools;
	}
});

test("a user cancellation disarms the pending TX boundary", async () => {
	const f = fixture();
	await f.input("TX 버튼 구현해줘");
	f.messages.push({ role: "assistant", content: "구현할까요?" });
	await f.handlers.get("session_abort")?.({}, {});
	expect(await f.settle()).toBeUndefined();
});

test.each(["수정하고 검증했습니다.", "배포 권한을 부여한 뒤 진행할까요?", "삭제를 진행할까요?"])("no corrective turn after a result or permission request: %s", async content => {
	const f = fixture();
	await f.input("TX 버튼을 수정해줘");
	f.messages.push({ role: "assistant", content });
	expect(await f.settle()).toBeUndefined();
});

test.each(["다른 작업 설명해줘", "아니요", "그만", "TX 없이 답해"])("a new turn breaks implicit TX continuation: %s", async text => {
	const f = fixture();
	await f.input("TX 오류 조사해줘");
	await f.input(text);
	f.messages.push({ role: "assistant", content: "진행할까요?" });
	expect((await f.input("작업 ㄱㄱ")).action).toBe("continue");
});

test("unfinished implementation gets one boundary correction; abort, input and final results do not", async () => {
	const f = fixture();
	await f.input("TX 저장 버튼 오류 고쳐줘");
	f.messages.push({ role: "assistant", content: "원인을 찾았습니다. 이대로 진행할까요?" });
	expect(await f.settle("aborted")).toBeUndefined();
	expect(await f.settle("completed", [{}])).toBeUndefined();
	expect(await f.settle()).toMatchObject({ continue: true, entries: [{ type: "custom_message", display: false }] });
	expect(await f.settle()).toBeUndefined();
});

test("a research decision uses the available question tool, not permission to edit", async () => {
	const f = fixture();
	await f.input("TX 저장 버튼 원인 조사해줘");
	f.messages.push({ role: "assistant", content: "원인은 연결 누락입니다. 수정할까요?" });
	expect(await f.settle()).toMatchObject({ entries: [{ content: expect.stringContaining("request_user_input") }] });
});

test.each(["TX 분석만 해줘", "TX 보고만 해줘", "TX report only, do not edit"])("no extra turn when the requested deliverable is just a report: %s", async request => {
	const f = fixture();
	await f.input(request);
	f.messages.push({ role: "assistant", content: "진행할까요?" });
	expect(await f.settle()).toBeUndefined();
});
