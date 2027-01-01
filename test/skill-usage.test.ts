import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { collectSkillUsage, renderSkillUsage, type SkillUsage } from "../src/modules/manager/skill-usage.ts";
import { composeMessage, type TxRoute } from "../src/modules/tx/route.ts";

const temp = mkdtempSync(join(tmpdir(), "skill-usage-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const HOME = "/home/someone/.omo/agent/skills";
const AT = "2026-12-20T12:00:00.000Z";
let ids = 0;
const entry = (message: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
	({ type: "message", id: `e${ids++}`, timestamp: AT, message, ...extra });
const user = (text: string, extra?: Record<string, unknown>) => entry({ role: "user", content: [{ type: "text", text }] }, extra);
const call = (name: string, args: unknown, isError = false, details?: Record<string, unknown>) => {
	const id = `c${ids++}`;
	return [
		entry({ role: "assistant", content: [{ type: "toolCall", id, name, arguments: args }] }),
		entry({ role: "toolResult", toolCallId: id, isError, details, content: [] }),
	];
};
const nested = (...calls: Array<{ name: string; arguments?: unknown; status?: string }>) =>
	entry({ role: "toolResult", toolCallId: "eval", content: [], nestedCalls: { calls: calls.map(c => ({ status: "ok", ...c })) } });
const expanded = (name: string, request: string) =>
	`The user explicitly invoked the "${name}" skill. Follow the instructions in <skill-instruction> as binding for this request, while respecting higher-priority instructions.\n\n<skill-instruction name="${name}" location="${HOME}/${name}/SKILL.md">\nBody that mentions <tx-mode tier="heavy" route="max-fast">.\n</skill-instruction>\n\n<user-request>\n${request}\n</user-request>`;

/** What TX sends for a pick of `skill`, as the engine then records it. */
const txSent = (skill: string, via: TxRoute["via"], request = "do the thing") => {
	const route: TxRoute = { intent: "", skills: [{ name: skill, mode: null }], tier: "standard", delegation: [], connectors: [], reason: "", via };
	const explicit = via === "explicit" ? [skill] : [];
	const sent = composeMessage(via === "explicit" ? `$${skill} ${request}` : request, route, explicit);
	return expanded(skill, sent.replace(`$${skill} `, ""));
};

async function usage(sessions: Record<string, ReadonlyArray<unknown>>): Promise<SkillUsage> {
	const dir = mkdtempSync(join(temp, "sessions-"));
	for (const [file, records] of Object.entries(sessions)) {
		mkdirSync(join(dir, file, ".."), { recursive: true });
		writeFileSync(join(dir, file), records.map(r => typeof r === "string" ? r : JSON.stringify(r)).join("\n"));
	}
	return collectSkillUsage({
		directories: [dir], since: new Date("2026-12-01T00:00:00Z"), until: new Date("2026-12-31T00:00:00Z"),
		bundled: ["max-build", "max-fast", "max-qa", "max-test"], installed: new Set(["max-qa"]), roots: ["/opt/skills", "D:\\Users\\Person\\Custom", "\\\\host\\share\\tools"],
	});
}

/** Only the nonzero classes of one row, as `calls/sessions`. */
const found = (result: SkillUsage, name: string) => {
	const row = name === "other" ? result.other : result.skills.find(s => s.name === name)!;
	return Object.fromEntries(Object.entries(row).flatMap(([kind, count]) => typeof count === "object" && count.calls ? [[kind, `${count.calls}/${count.sessions}`]] : []));
};

test("an invocation the user typed is direct and only a TX pick is automatic", async () => {
	const result = await usage({
		"typed.jsonl": [user(expanded("max-qa", "check the release")), user(expanded("max-qa", "again"))],
		"explicit.jsonl": [user(txSent("max-qa", "explicit"))],
		"inline.jsonl": [user(txSent("max-qa", "model", "then [skill: max-qa] it"))],
		"native.jsonl": [user(expanded("max-build", "run"), { timestamp: Date.parse(AT) })],
		"model.jsonl": [user(txSent("max-build", "model"))],
		"rules.jsonl": [user(txSent("max-test", "rules"))],
		"old.jsonl": [user(txSent("max-fast", "model").replace(' via="model"', ""))],
	});
	expect(found(result, "max-qa")).toEqual({ direct: "4/3", recommendedExplicit: "1/1", recommendedModel: "1/1" });
	expect(found(result, "max-build")).toEqual({ direct: "1/1", recommendedModel: "1/1", autoPick: "1/1" });
	expect(found(result, "max-test")).toEqual({ recommendedRules: "1/1", autoPick: "1/1" });
	expect(found(result, "max-fast")).toEqual({ recommendedUnknown: "1/1", unknownOrigin: "1/1" });
});

test("Windows paths in recorded sessions fold case without folding POSIX paths", async () => {
	const result = await usage({
		"cases.jsonl": [
			...call("read", { path: "d:\\users\\PERSON\\custom\\MAX-TEST\\skill.MD" }),
			...call("powershell", { command: "Get-Content C:\\USERS\\Somebody\\.AGENTS\\SKILLS\\MAX-QA\\SKILL.md" }),
			...call("powershell", { command: "node D:\\Users\\person\\CUSTOM\\max-fast\\SCRIPTS\\run.mjs" }),
			...call("read", { path: "\\\\HOST\\SHARE\\TOOLS\\MAX-FAST\\skill.md" }),
			...call("read", { path: "/OPT/skills/max-build/SKILL.md" }),
			...call("read", { path: "///OPT/skills/max-build/SKILL.md" }),
			...call("read", { path: "//OPT/skills/max-build/SKILL.md" }),
			...call("read", { path: "/opt/skills/max-build/skill.md" }),
		],
	});
	expect(found(result, "max-test")).toEqual({ autoRead: "1/1" });
	expect(found(result, "max-qa")).toEqual({ autoRead: "1/1" });
	expect(found(result, "max-fast")).toEqual({ autoRead: "1/1", executed: "1/1" });
	expect(found(result, "max-build")).toEqual({});
});

test("reading a SKILL.md is automatic use only under an installed root and before any invocation", async () => {
	const read = (path: string) => call("read", { path });
	const result = await usage({
		"powershell.jsonl": [
			...call("powershell", { command: 'Get-Content -LiteralPath "C:\\Users\\me\\.agents\\skills\\max-test\\SKILL.md"' }),
			...call("tools_powershell", { command: `GC ${HOME}/max-qa/SKILL.md` }),
			...call("powershell", { command: `type ${HOME}/max-fast/SKILL.md` }),
			...call("bash", { command: `type ${HOME}/max-build/SKILL.md` }),
		],
		"outside.jsonl": [
			...read("/opt/skills/../other/max-build/SKILL.md"),
			...read(`${HOME}/../../other/max-qa/SKILL.md`),
			...read("C:\\Users\\me\\.agents\\skills\\..\\other\\max-test\\SKILL.md"),
			...call("bash", { command: "cat /opt/skills/../other/max-fast/SKILL.md" }),
		],
		"alone.jsonl": [user("hi"), ...read(`${HOME}/max-qa/SKILL.md`), ...read(`${HOME}/max-qa/SKILL.md`), nested({ name: "bash", arguments: { command: "sed -n 1,40p /opt/skills/max-test/SKILL.md" } })],
		"after.jsonl": [user(expanded("max-qa", "go")), ...read(`${HOME}/max-qa/SKILL.md`)],
		"editing.jsonl": [
			user("improve the skill"), ...read("/home/someone/src/agent-mods/skills/max-build/SKILL.md"), ...read("skills/max-build/SKILL.md"),
			...read("/home/someone/src/app/.agents/skills/max-build/SKILL.md"),
			...call("read", { path: `${HOME}/max-fast/SKILL.md` }, true),
			...call("write", { path: `${HOME}/max-fast/SKILL.md` }),
		],
		"kernel.jsonl": [user("hi"), entry({ role: "toolResult", toolCallId: "x", content: [], details: { statusEvents: [{ op: "read", path: `${HOME}/max-fast/SKILL.md` }] } })],
		"cancelled.jsonl": [entry({ role: "toolResult", toolCallId: "y", content: [], details: { cancelled: true, statusEvents: [{ op: "read", path: `${HOME}/max-fast/SKILL.md` }] } })],
	});
	expect(found(result, "max-qa")).toEqual({ autoRead: "2/2", direct: "1/1" });
	expect(found(result, "max-test")).toEqual({ autoRead: "2/2" });
	expect(found(result, "max-fast")).toEqual({ autoRead: "2/2" });
	expect(found(result, "max-build")).toEqual({});
});

test("delegation counts each child that is given the skill, execution only a script that ran without error", async () => {
	const script = `${HOME}/max-test/scripts/mobile.mjs`;
	const [start, finish] = call("bash", { command: `node ${script}` });
	const result = await usage({
		"duplicate.jsonl": [start, start, finish, finish],
		"chain.jsonl": [
			...call("bash", { command: `node ${script} && echo complete` }),
			...call("bash", { command: `cd /tmp && node ${script} && node ${HOME}/max-fast/scripts/a.mjs` }),
			...call("bash", { command: `node ${script} && false` }, false, { exitCode: 1 }),
			...call("bash", { command: `echo blocked && node ${script} || true` }),
			...call("bash", { command: `echo "x && node ${script}"` }),
			...call("bash", { command: `exit 0 && node ${script}` }),
		],
		"eval.jsonl": [user("go"), ...call("eval", { code: `await Bun.$\`node ${HOME}/max-fast/scripts/x.mjs\`.text(); // node ${HOME}/max-build/scripts/y.mjs` })],
		"ambiguous.jsonl": [
			user("go"),
			...call("bash", { command: `node ${script}` }, false, { exitCode: 2 }),
			...call("bash", { command: `node ${script}` }, false, { cancelled: true }),
			...call("bash", { command: `node ${script}` }, false, { background: true }),
			...call("bash", { command: "node /opt/skills/max-test/scripts/../../other/unrelated.mjs" }),
			...call("bash", { command: `true || node ${script}` }),
			...call("bash", { command: `node ${script} || true` }),
			...call("bash", { command: `node ${script} | cat` }),
			...call("bash", { command: `echo 'node ${script}'` }),
			...call("bash", { command: "SCRIPT=/repo/node_modules/agent-mods/skills/max-test/scripts/check.mjs" }),
			...call("bash", { command: "SCRIPT='/repo/node_modules/agent-mods/skills/max-test/scripts/check.mjs'" }),
			...call("bash", { command: `node --check ${script}` }),
			...call("bash", { command: `node ${script}`, run_in_background: true }),
			...call("monitor", { command: `node ${script}` }),
			...call("eval", { code: `if (false) await Bun.$\`node ${script}\`` }),
			...call("eval", { code: `await Bun.$\`node ${script}\`.nothrow()` }),
		],
		"one.jsonl": [
			user("go"),
			...call("task", { load_skills: ["max-qa"], tasks: [{ prompt: "a" }, { prompt: "b", load_skills: ["max-test"] }] }),
			...call("bash", { command: `cd /tmp && node "${script}" run . flow.json` }),
			...call("bash", { command: `node ${script} run . flow.json` }, true),
			...call("bash", { command: `cat ${script}; grep -n x ${script}` }),
			...call("bash", { command: "node /home/someone/src/agent-mods/skills/max-test/scripts/mobile.mjs" }),
			nested({ name: "bash", arguments: { command: `${HOME}/max-qa/scripts/run.sh` } }, { name: "bash", status: "error", arguments: { command: `bash ${HOME}/max-qa/scripts/run.sh` } }, { name: "task", arguments: { load_skills: ["private-skill"] } }, { name: "bash" }),
		],
	});
	expect(found(result, "max-qa")).toEqual({ delegated: "1/1", executed: "1/1" });
	expect(found(result, "max-test")).toEqual({ delegated: "1/1", executed: "4/3" });
	expect(result.missing.duplicateRecords).toBe(2);
	expect(found(result, "other")).toEqual({ delegated: "1/1" });
	expect(found(result, "max-fast")).toEqual({ executed: "2/2" });
	expect(found(result, "max-build")).toEqual({});
	expect(result.missing.nestedCallsWithoutArguments).toBe(1);
});

test("the window, copies, broken lines and child sessions are accounted for, and nothing private is reported", async () => {
	const typed = user(expanded("max-qa", "secret plans"));
	const result = await usage({
		"parent.jsonl": [{ type: "session", id: "s1", timestamp: AT, cwd: "/home/someone/secret-project" }, typed, "{not json", { type: "custom" }, user("wake", { inputSource: "extension" })],
		"fork.jsonl": [typed],
		"old.jsonl": [user(expanded("max-qa", "long ago"), { timestamp: "2026-10-01T00:00:00.000Z" })],
		"child.jsonl": [user(`<skill name="max-test">\nbody\n</skill>\n\nYou are running as an omo senpi-task child "x".`), ...call("read", { path: `${HOME}/max-test/SKILL.md` })],
		"nest/other.jsonl": [user(expanded("private-skill", "secret plans"))],
	});
	expect(result.scanned).toEqual({ files: 5, sessions: 2, childSessions: 1, userMessages: 2 });
	expect(result.missing).toMatchObject({ badLines: 1, recordsWithoutTimestamp: 1, filesOutsideWindow: 1, duplicateRecords: 1 });
	expect(found(result, "max-qa")).toEqual({ direct: "1/1" });
	expect(found(result, "max-test")).toEqual({});
	expect(found(result, "other")).toEqual({ direct: "1/1" });
	for (const report of [JSON.stringify(result), renderSkillUsage(result).join("\n")]) expect(report).not.toMatch(/private-skill|secret|someone|sessions-/);
});

test("the CLI reads the default agent sessions and rejects a date that does not exist", async () => {
	const agent = join(temp, "agent");
	mkdirSync(join(agent, "sessions", "p"), { recursive: true });
	writeFileSync(join(agent, "sessions", "p", "a.jsonl"), JSON.stringify(user(expanded("max-qa", "go"), { timestamp: new Date().toISOString() })));
	const run = async (...args: string[]) => {
		const child = Bun.spawn([process.execPath, fileURLToPath(new URL("../bin/agent-mods.ts", import.meta.url)), "skills", "usage", ...args], {
			env: { ...process.env, OMO_CODING_AGENT_DIR: agent }, stdout: "pipe", stderr: "pipe",
		});
		return { out: await new Response(child.stdout).text(), code: await child.exited };
	};
	const ok = await run("--json");
	expect(ok.code).toBe(0);
	expect((JSON.parse(ok.out) as SkillUsage).skills.find(s => s.name === "max-qa")?.direct).toEqual({ calls: 1, sessions: 1 });
	expect((await run("--since", "2026-02-30")).code).toBe(2);
});
