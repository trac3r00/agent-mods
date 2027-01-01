import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { collectFleet, collectHostFacts, compareFleet, otherHerdrReporters, type FleetRow, type HostFacts } from "../src/modules/fleet.ts";
import type { Runner } from "../src/shared/process.ts";
import { posixTest } from "./platform.ts";

const facts = (host: string, over: Partial<{ engine: string; branch: string; commit: string; main: string; dirty: number; login: [string | null, string | null]; interactive: [string | null, string | null]; cli: boolean; hotfix: HostFacts["hotfixes"][number]["state"]; reporters: string[]; platform: NodeJS.Platform }> = {}): HostFacts => ({
	host,
	agentMods: { version: "0.10.0", root: `/r/${host}`, branch: over.branch ?? "main", commit: over.commit ?? "abc1234", dirty: over.dirty ?? 0, mainCommit: over.main ?? "abc1234" },
	engine: { version: over.engine ?? "2026.12.12", root: "/engine" },
	omo: {
		login: { path: (over.login ?? ["/u/.local/bin/omo", "5.1.108"])[0], version: (over.login ?? ["/u/.local/bin/omo", "5.1.108"])[1] },
		interactive: { path: (over.interactive ?? over.login ?? ["/u/.local/bin/omo", "5.1.108"])[0], version: (over.interactive ?? over.login ?? ["/u/.local/bin/omo", "5.1.108"])[1] },
	},
	hotfixes: [{ id: "host-session-reclaim", state: over.hotfix ?? "applied" }],
	otherHerdrReporters: over.reporters ?? [],
	cliOnPath: over.cli ?? true,
	platform: over.platform ?? "linux",
});
const host = (f: HostFacts): FleetRow => ({ machine: f.host, kind: "host", facts: f });

test("machines that agree produce no findings", () => {
	expect(compareFleet([host(facts("a")), host(facts("b")), { machine: "omo-runner-01", kind: "runner", detail: "runner without agent-mods (expected)" }])).toEqual([]);
});

test("each kind of drift is named on the machine that has it", () => {
	const rows = [
		host(facts("mbp", { login: ["/opt/homebrew/bin/omo", "5.1.73"], interactive: ["/u/.bun/bin/omo", "5.1.108"], cli: false, branch: "feat/x", dirty: 48 })),
		host(facts("mini", { engine: "2026.12.9", commit: "old0000", reporters: ["herdr-agent-state.ts"], hotfix: "pending" })),
	];
	const issues = compareFleet(rows).map((f) => `${f.machine}: ${f.issue}`);
	expect(issues).toEqual([
		"mbp: a non-interactive login shell runs /opt/homebrew/bin/omo (5.1.73) but an interactive one runs /u/.bun/bin/omo (5.1.108)",
		"mbp: the agent-mods command is not on the login PATH",
		"mbp: OmO loads agent-mods from branch feat/x",
		"mbp: the agent-mods checkout has 48 uncommitted change(s), so it runs code no commit describes",
		"mini: OmO engine 2026.12.9 is older than 2026.12.12 elsewhere",
		"mini: agent-mods is at old0000, not origin/main abc1234",
		"mini: engine hotfix host-session-reclaim is pending",
		"mini: other Herdr reporters installed: herdr-agent-state.ts",
	]);
	expect(compareFleet([host(facts("x", { login: [null, null] }))]).map((f) => f.issue)).toEqual([
		"`omo` is not found in a non-interactive login shell (hc exec, scripts, Herdr launches)",
	]);
});

test("Windows fleet advice names the command the installer writes", () => {
	const missing = compareFleet([host(facts("pc", { cli: false, platform: "win32", login: [null, null] }))]);
	expect(missing.map((finding) => finding.fix)).toEqual([
		"install OmO so omo.cmd is on the user Path",
		"run install.ps1, which writes agent-mods.cmd into %USERPROFILE%\\.local\\bin",
	]);
	expect(missing.some((finding) => finding.fix.includes("dist/bin/agent-mods.js") || finding.fix.includes("~/.local/bin/agent-mods"))).toBe(false);
	const legacy = { ...facts("pc", { cli: false, login: [null, null] }), platform: undefined, agentMods: { version: "0.10.0", root: "C:\\agent-mods", branch: "main", commit: "abc1234", dirty: 0, mainCommit: "abc1234" } };
	expect(compareFleet([host(legacy)]).map((finding) => finding.fix)).toContain("run install.ps1, which writes agent-mods.cmd into %USERPROFILE%\\.local\\bin");
});

test("fleet ranks a numeric senpi serial after earlier builds of the same day", () => {
	const rows = [
		host(facts("plain", { engine: "2026.12.23" })),
		host(facts("recent", { engine: "2026.12.23-12" })),
		host(facts("earlier", { engine: "2026.12.23-4" })),
	];
	expect(compareFleet(rows).map((finding) => `${finding.machine}: ${finding.issue}`)).toEqual([
		"plain: OmO engine 2026.12.23 is older than 2026.12.23-12 elsewhere",
		"earlier: OmO engine 2026.12.23-4 is older than 2026.12.23-12 elsewhere",
	]);
});

test("an outdated OmO is updated the way it was installed", () => {
	const at = (name: string, engine: string, root: string): FleetRow => { const f = facts(name, { engine }); return host({ ...f, engine: { ...f.engine, root } }); };
	const fixes = compareFleet([at("new", "2026.12.23", "/engine"), at("binary", "2026.12.22", "/u/.omo/binary-runtime/5.1.187"), at("pc", "2026.12.22", "C:\\Users\\u\\.omo\\binary-runtime\\5.1.187"), at("package", "2026.12.22", "/u/.bun/install/global/node_modules/@code-yeongyu/senpi")]);
	expect(fixes.map(({ machine, fix }) => [machine, fix])).toEqual([["binary", "omo update"], ["pc", "omo update"], ["package", "agent-mods upgrade latest"]]);
});

test("unreachable, missing, old and runner machines become rows instead of failing the run", async () => {
	const local = facts("mbp");
	const run: Runner = async (argv) => {
		const args = argv.slice(1);
		if (args[0] === "machine") return { code: 0, stdout: JSON.stringify({ machines: [
			{ name: "mini", state: "connected" }, { name: "imac", state: "connecting" }, { name: "omo-runner-02", state: "connected" },
			{ name: "studio", state: "connected" }, { name: "old", state: "connected" }, { name: "slow", state: "connected" },
		] }), stderr: "" };
		const machine = args[2];
		if (machine === "mini") return { code: 0, stdout: `${JSON.stringify(facts("bob-mini"))}\n`, stderr: "" };
		if (machine === "omo-runner-02" || machine === "studio") return { code: 127, stdout: "", stderr: "sh: agent-mods: command not found" };
		if (machine === "old") return { code: 2, stdout: "", stderr: "usage: agent-mods doctor [--json] [--offline] [--engine-root PATH]" };
		return { code: 143, stdout: "", stderr: "" };
	};
	const rows = await collectFleet(run, async () => local);
	expect(rows.map((row) => [row.machine, row.kind])).toEqual([
		["mbp", "host"], ["mini", "host"], ["imac", "unreachable"], ["omo-runner-02", "runner"], ["studio", "no-agent-mods"], ["old", "old-agent-mods"], ["slow", "unreachable"],
	]);
	expect(compareFleet(rows).map((f) => f.machine)).toEqual(["imac", "studio", "old", "slow"]);
});

posixTest("the engine reported is the one inside the omo the user's own shell starts, not an older one sh finds first", async () => {
	const home = realpathSync(mkdtempSync(join(tmpdir(), "fleet-home-")));
	const saved = { ...process.env };
	const put = (path: string, text: string) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text, { mode: 0o755 }); };
	try {
		const modules = join(home, ".bun/install/global/node_modules");
		put(join(home, "package.json"), JSON.stringify({ name: "agent-mods", version: "1.5.0" }));
		put(join(modules, "omo-ai/package.json"), JSON.stringify({ name: "omo-ai", version: "5.1.164", dependencies: { "@code-yeongyu/senpi": "1" } }));
		put(join(modules, "omo-ai/bin/omo.js"), "");
		put(join(modules, "@code-yeongyu/senpi/package.json"), JSON.stringify({ name: "@code-yeongyu/senpi", version: "2026.12.19-12" }));
		mkdirSync(join(home, ".bun/bin"));
		symlinkSync(join(modules, "omo-ai/bin/omo.js"), join(home, ".bun/bin/omo"));
		const program = '#!/bin/sh\necho "omo 5.1.187 (engine: senpi 2026.12.22-10; scheme nodef)"\n';
		const files = join(home, ".omo/binary-runtime/5.1.187");
		put(join(files, "omo"), program);
		put(join(files, "package.json"), JSON.stringify({ name: "omo", version: "5.1.187" }));
		put(join(home, ".local/bin/omo"), program);
		put(join(home, ".omo/install.json"), JSON.stringify({ method: "standalone", version: "5.1.187", binPath: join(home, ".local/bin/omo") }));
		Object.assign(process.env, { OMO_HOME: join(home, ".omo"), PATH: `${join(home, ".bun/bin")}:/usr/bin:/bin` });
		delete process.env.AGENT_MODS_ENGINE_ROOT;
		const engineFor = async (omo: string) => (await collectHostFacts(async (argv) => ({ code: 0, stderr: "", stdout: argv.at(-1)?.includes("__agent_mods_fleet__") ? `__agent_mods_fleet__${omo}\nomo 5.1.0\n` : "" }), home, home)).engine;
		expect(await engineFor(join(home, ".local/bin/omo"))).toEqual({ version: "2026.12.22-10", root: files });
		expect(await engineFor(join(home, ".bun/bin/omo"))).toEqual({ version: "2026.12.19-12", root: join(modules, "@code-yeongyu/senpi") });
		expect((await engineFor("")).version).toBe("2026.12.19-12");
	} finally {
		for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
		Object.assign(process.env, saved);
		rmSync(home, { recursive: true, force: true });
	}
});

test("only Herdr reporters that report agent state count, not every herdr-* file", () => {
	const agentDir = mkdtempSync(join(tmpdir(), "fleet-agent-"));
	try {
		mkdirSync(join(agentDir, "extensions"));
		writeFileSync(join(agentDir, "extensions", "herdr-agent-state.ts"), "// HERDR_INTEGRATION_ID=pi\n");
		writeFileSync(join(agentDir, "extensions", "herdr-theme.ts"), "export default () => {}\n");
		writeFileSync(join(agentDir, "extensions", "tps.js"), "// HERDR_INTEGRATION_ID=pi\n");
		expect(otherHerdrReporters(agentDir)).toEqual(["herdr-agent-state.ts"]);
	} finally {
		rmSync(agentDir, { recursive: true, force: true });
	}
});
