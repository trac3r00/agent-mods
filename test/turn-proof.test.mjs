import assert from "node:assert/strict";
import test from "node:test";
import { registerOpenEnds } from "../src/modules/intelligence/open-ends.ts";

const user = (content, timestamp = 1) => ({ role: "user", timestamp, content });
const tool = (toolName, text, isError = false) => ({ role: "toolResult", toolName, content: [{ type: "text", text }], isError });
const read = tool("read", "README");
const edit = tool("apply_patch", "add: src/a.ts");
const passed = tool("eval", "ℹ tests 18\nℹ pass 18\nℹ fail 0");
const failed = tool("bash", "18 passed, 1 failed", true);
const opened = tool("eval", "https://github.com/org/repo/pull/42");

function session(active = ["request_user_input"]) {
	const hooks = new Map();
	registerOpenEnds({ on: (name, handler) => hooks.set(name, handler), getActiveTools: () => active });
	return (messages, text, event = {}) => hooks.get("agent_before_settle")({
		outcome: "completed", continue: false, entries: [],
		context: { contextMessages: [...messages, { role: "assistant", stopReason: "stop", content: text }], pendingMessages: [] },
		...event,
	}, { sessionManager: { getSessionId: () => "one" } });
}

test("a green suite cannot close an operator handoff after a missing, stale or failed check", () => {
	const request = user("Build a booking app\n<tx-mode tier=\"standard\" route=\"max-build\" flow=\"deliver\">\n</tx-mode>");
	const frozen = tool("eval", "delivery required: product (9 checks) 123456789abcdef0");
	const receipt = tool("eval", "delivery ok: product (9 checks) 123456789abcdef0");
	const start = [request, frozen, edit, passed];
	for (const events of [[], [receipt, edit], [receipt, tool("bash", "delivery failed: configure")],
		[receipt, tool("eval", "scope: report report.md missing", true)],
		[tool("eval", "delivery ok: product (7 checks) 123456789abcdef0")],
		[tool("eval", "delivery ok: product (9 checks) 0000000000000000")],
		[tool("eval", "delivery ok: product (1 checks)")],
		[tool("read", "delivery ok: product (7 checks)")], [tool("eval", "delivery ok: feature (3 checks)")]]) {
		assert.equal(session()([...start, ...events], "Done.")?.continue, true);
	}
	assert.equal(session()([...start, receipt], "Done."), undefined);
	for (const claim of ["Done. Tested rollback after a failed deployment.", "Done. No deployment approval was needed.",
		"Done. No permission changes.", "Done. Permission controls tested.", "권한 설정을 구현했습니다."])
		assert.equal(session()(start, claim)?.continue, true);
	for (const blocker of ["Blocked: no access to staging.", "Waiting for deployment approval.", "Code done. Approval required.",
		"Implementation done. I need permission to run it.", "구현 완료. 승인이 필요합니다.", "작업 완료. 승인 대기 중입니다."])
		assert.equal(session()(start, blocker), undefined, blocker);
	assert.equal(session()([user("Build a booking app without tests"), edit], "Done."), undefined);
});

test("direct build invocations check delivery, not preview, advice or unrelated edits", () => {
	const send = request => session()([user(request), edit, passed], "Done.");
	assert.equal(send("$max-build Build a booking app")?.continue, true);
	assert.equal(send("$max-build Build a booking CLI from scratch")?.continue, true);
	assert.equal(send("$max-build Add password reset to the existing app")?.continue, true);
	assert.equal(send("$max-build Build a booking app. Do not run any tests."), undefined);
	assert.equal(send("$max-build 예약 앱을 만들어줘. 테스트는 돌리지 마."), undefined);
	assert.equal(send("$max-build preview Build a booking app"), undefined);
	assert.equal(send("$max-build prompt Create a booking app"), undefined);
	assert.equal(send("Build a booking app\n<tx-mode route=\"max-build\" flow=\"plan\">"), undefined);
	assert.equal(send("서비스 기능 구현 방법만 설명해줘\n<tx-mode route=\"max-build\" flow=\"answer\">"), undefined);
	assert.equal(send("Fix an unrelated typo"), undefined);
});

test("success needs relevant results from this request, not a read, an error or a different artifact", () => {
	for (const [events, claim] of [
		[[], "테스트 18개 모두 통과했습니다."],
		[[read], "All tests passed."],
		[[tool("read", "18 tests passed")], "18 tests passed."],
		[[failed], "Tests passed."],
		[[passed, failed], "All tests passed."],
		[[passed, edit], "All tests passed."],
		[[tool("bash", "ℹ tests 0\nℹ pass 0")], "Tests passed."],
		[[tool("eval", "18 passed, 1 failed")], "Tests passed."],
		[[passed], "19 tests passed."],
		[[passed, user("다시 확인", 2), read], "Tests passed."],
		[[edit], "Created `src/b.ts`."],
		[[read], "`src/a.ts`를 생성했습니다."],
		[[read], "PR #42를 열었습니다."],
		[[opened], "Opened PR #43."],
	]) assert.equal(session()([user("fix"), ...events], claim)?.continue, true, claim);
});

test("grounded claims, quotes, examples, negatives and forecasts are not completion errors", () => {
	for (const [events, claim] of [
		[[failed, passed], "18 tests passed."],
		[[edit], "Created `src/a.ts`."],
		[[edit], "Created `./src/a.ts`."],
		[[read], "테스트 통과했다고 가정하면 PR 가능"],
		[[opened], "Opened PR #42."],
		[[read], "예시:\n> 테스트 18개 통과\n```\nTests passed.\n```"],
		[[read], "If all tests pass, open a PR."],
		[[read], "테스트 통과 여부는 알 수 없습니다."],
		[[read], "Tests did not pass."],
		[[read], "The tests passed yesterday, according to the user."],
	]) assert.equal(session()([user("fix"), ...events], claim), undefined, claim);
});

test("missing requested PR differs from instructions, optional extras, denial and uncertain delivery", () => {
	for (const request of ["수정하고 PR 만들어줘", "Fix it and open a draft PR"]) {
		const settle = session();
		const turn = [user(request), edit, passed];
		assert.equal(settle(turn, "수정했습니다.")?.continue, true);
		assert.equal(settle(turn, "수정했습니다."), undefined);
		assert.equal(session()([...turn, opened], "수정했습니다."), undefined);
		assert.equal(session()(turn, "권한 부족으로 PR 생성이 차단됐습니다."), undefined);
	}
	for (const text of ["고쳐줘", "PR 만들지 마", "Don't open a PR", "How do I open a PR?", "설명해줘\n<tx-mode tier=\"heavy\">open a PR</tx-mode>"])
		assert.equal(session()([user(text), edit, passed], "수정했습니다."), undefined, text);
});

test("a delegated next step is not completion, but an unsolicited extra is not assigned", () => {
	assert.equal(session()([user("고치고 테스트해줘"), edit], "원하시면 테스트를 실행하겠습니다.")?.continue, true);
	assert.equal(session()([user("fix it"), edit], "If you want, I can open a PR."), undefined);
});

test("only unresolved material choices use an available question tool", () => {
	for (const name of ["AskUserQuestion", "request_user_input", "ask_user_question"]) {
		const turn = [user("저장 방식 바꿔줘")];
		const ask = "A와 B 중 어느 쪽을 선택하시겠어요?";
		assert.ok(session([name])(turn, ask)?.entries[0].content.includes(name));
		assert.equal(session([])(turn, ask), undefined);
		assert.equal(session([name])([...turn, tool(name, "B")], ask), undefined);
		assert.equal(session([name])(turn, "삭제를 승인하시겠어요?"), undefined);
		assert.equal(session([name])(turn, "What is a queue? A FIFO structure."), undefined);
	}
	assert.equal(session()([user("choose storage"), read], "Which database do you prefer, SQLite or Postgres?")?.continue, true);
	assert.equal(session()([user("저장 방식은 결정 전에 나한테 물어봐"), read], "일단 SQLite로 진행하겠습니다.")?.continue, true);
	assert.equal(session()([user("저장 방식은 네가 정해"), read], "일단 SQLite로 진행하겠습니다."), undefined);
});

test("a TX continuation already consumed the review for this turn", () => {
	for (const customType of ["agent-mods.tx-follow-through", "omo-mods.tx-follow-through", "agent-mods.open-ends"]) {
		const previous = { role: "custom", customType, content: "check" };
		assert.equal(session()([user("fix"), edit, previous], "Tests passed."), undefined);
		assert.equal(session()([previous, user("fix"), edit], "Tests passed.")?.continue, true);
	}
});

test("outer success cannot certify inner errors, updates or closed PR listings", () => {
	for (const [result, claim] of [
		[tool("eval", "18 passed, 1 error in 3.01s\nCommand exited with code 1"), "All tests passed."],
		[tool("eval", "18 passed, 1 error"), "All tests passed."],
		[tool("eval", "18 passed\nCommand exited with code 1"), "All tests passed."],
		[tool("github_list_pull_requests", "Closed: https://github.com/org/repo/pull/42"), "Opened PR #42."],
		[tool("eval", "Closed: https://github.com/org/repo/pull/42"), "Opened PR #42."],
		[tool("apply_patch", "update: src/a.ts"), "Created `src/a.ts`."],
	]) assert.equal(session()([user("fix"), result], claim)?.continue, true, JSON.stringify(result));
});

test("a ban on merging is not a ban on opening the requested PR", () => {
	for (const request of ["Fix it and open a PR. Do not merge.", "고쳐서 PR 만들어줘. 머지는 하지 마."])
		assert.equal(session()([user(request), edit, passed], "Fixed it.")?.continue, true);
});

test("approval in the preceding sentence still requires a direct permission request", () => {
	for (const text of ["배포하려면 승인이 필요합니다. 허용 또는 거부 중 하나를 선택해 주세요.", "Publishing needs your approval. Please choose one: Allow or Deny."])
		assert.equal(session()([user("릴리스 준비해줘"), read], text), undefined);
});
