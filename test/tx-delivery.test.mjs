import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import tx from "../src/modules/tx/index.ts";

function fixture(t, suggestion) {
	const dir = mkdtempSync(join(tmpdir(), "tx-operator-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const handlers = new Map();
	const skills = ["init", "max-build", "max-qa", "max-test", "finish-pr", "programming", "ulw-plan", "messenger", "moffice", "eli10"];
	tx({
		on: (name, handler) => handlers.set(name, handler),
		getCommands: () => skills.map(name => ({ name: `skill:${name}`, source: "skill" })),
		getAllTools: () => [], setThinkingLevel() {},
	}, undefined, async () => suggestion && JSON.stringify({
		flow: "deliver", tier: "standard", skills: [suggestion],
	}), async () => () => []);
	return async request => {
		const result = await handlers.get("input")({ source: "interactive", text: `TX ${request}` },
			{ cwd: dir, agentDir: dir, ui: { notify() {} } });
		const { route } = JSON.parse(readFileSync(join(dir, "agent-mods/tx/last.json"), "utf8"));
		return { skills: route.skills.map(s => s.name), text: result.text };
	};
}

test("TX explains for a reader without treating a mental model as a build", async t => {
	const send = fixture(t);
	for (const request of ["재시도를 초등학생 눈높이로 설명해 줘", "Explain a retry to my manager", "Help me build a mental model of the cache", "캐시의 멘탈 모델을 만들어 줘"]) {
		const result = await send(request);
		assert.deepEqual(result.skills, ["eli10"], request);
		assert.ok(result.text.startsWith(`$eli10 ${request}`));
		assert.match(result.text, /<tx-mode [^>]*flow="answer"/);
		assert.doesNotMatch(result.text, /--delivery /);
	}
	assert.deepEqual((await send("Write a progress report for my manager")).skills, []);
});

test("a request to implement keeps the build owner even when explanation is mentioned", async t => {
	for (const suggestion of [undefined, "eli10"]) {
		const send = fixture(t, suggestion);
		for (const request of ["쉽게 설명하지 말고 바로 구현해", "Fix the cache bug and explain it to my manager"]) {
			const result = await send(request);
			assert.equal(result.skills[0], "max-build", request);
			assert.ok(result.text.includes(request));
		}
		assert.deepEqual((await send("$eli10 Explain the cache fix")).skills, ["eli10"]);
	}
});

for (const suggestion of [undefined, "finish-pr"]) {
	test(`a product with handoff details keeps the build owner (${suggestion ?? "rules"})`, async t => {
		const send = fixture(t, suggestion);
		for (const [request, profile] of [
			["현장 예약 관리 앱을 만들어줘. PR은 올리지 마", "product"],
			["Build a ticket service from scratch with a README", "product"],
			["Create a booking app with regression tests", "product"],
			["Build a ticket service with a Slack integration", "product"],
			["Build a CLI app for generating Excel reports", "product"],
			["Build a booking service, not a demo", "product"],
			["Build a booking CLI from scratch", "product"],
			["데모 말고 실제 예약 앱을 만들어줘", "product"],
			["Don't create a plan first, build the full booking service.", "product"],
			["예약 프로젝트를 처음부터 만들어줘", "product"],
			["새 API와 관리자 기능을 구현해줘. PR은 올리지 마", "feature"],
			["Add CSV export to the app. No PR.", "feature"],
			["Build CSV export for the existing app", "feature"],
			["Add password reset to the existing app", "feature"],
			["서비스에 파일 다운로드 기능만 구현해줘", "feature"],
		]) {
			const { skills, text } = await send(request);
			assert.equal(skills[0], "max-build", request);
			assert.ok(!skills.includes("finish-pr"), request);
			assert.ok(text.includes(request));
			assert.ok(text.includes(`--delivery ${profile}`), request);
		}
	});
}

test("an isolated edit, a prototype and a read-only request never start acceptance", async t => {
	const send = fixture(t);
	for (const request of [
		"Fix the typo in the app", "Build a prototype app only", "예약 앱 시안만 만들어줘",
		"서비스 기능 구현 방법만 설명해줘", "Add tests for the app", "Write a README for the service",
		"Build a service without tests", "$ulw-plan Build a service", "$max-qa Check this app",
		"Create an error handler in the app", "Don't create a service, just explain it.",
		"Open a PR for the new app", "Build a service without max-build",
	]) assert.doesNotMatch((await send(request)).text, /--delivery (?:product|feature)/, request);
	assert.equal((await send("Open a PR for the new app")).skills[0], "finish-pr");
	for (const request of ["Build a booking app. Do not run any tests.", "예약 앱을 만들어줘. 테스트는 돌리지 마."]) {
		const result = await send(request);
		assert.ok(result.skills.includes("max-build"));
		assert.ok(!result.skills.includes("max-test"));
		assert.doesNotMatch(result.text, /--delivery (?:product|feature)/);
	}
});
