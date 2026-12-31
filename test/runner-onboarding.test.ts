import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readSetupState } from "../src/modules/console/state.ts";
import { consoleSection } from "../src/modules/console/section.ts";
import { runnerCommand } from "../src/modules/runner/cli.ts";
import { setupAgentMods } from "../src/modules/setup.ts";
import { writeModulesConfig } from "../src/shared/modules-config.ts";
import { useTempDir } from "./tmp.ts";

const temp = useTempDir("runner-onboarding-");
const original = process.env.OMO_RUNNER_CONFIG;
let dataDir: string;
let path: string;
beforeEach(() => {
	dataDir = temp();
	path = join(dataDir, "custom.json");
	process.env.OMO_RUNNER_CONFIG = path;
});
afterEach(() => {
	if (original === undefined) delete process.env.OMO_RUNNER_CONFIG;
	else process.env.OMO_RUNNER_CONFIG = original;
});

function modules() {
	const moduleInfo = ["runner", "console"].map(id => ({ id, description: id }));
	const state = readSetupState({ dataDir, home: dataDir, agentDir: dataDir, moduleInfo });
	return state.modules.available.filter(m => m.enabled).map(m => m.id);
}

async function cli(...args: string[]) {
	const output: string[] = [];
	const calls: string[][] = [];
	const code = await runnerCommand(args, {
		dataDir, out: text => output.push(text),
		exec: async argv => {
			calls.push(argv);
			return { code: 1, stdout: "", stderr: "offline" };
		},
	});
	expect(calls).toEqual([]);
	return { code, text: output.join("\n") };
}

test("without a server the console stays available, no probe runs and an empty check is not success", async () => {
	expect(modules()).toEqual(["console"]);
	expect(JSON.parse((await cli("status", "--json")).text)).toEqual([]);
	expect((await cli("setup", "check")).code).toBe(1);
	expect((await cli("run", ".", "work", "--to", "worker")).code).toBe(1);
	expect(existsSync(path)).toBe(false);
	writeFileSync(path, JSON.stringify({ provider: "pve", runners: [] }));
	expect(modules()).toEqual(["console"]);
	writeFileSync(path, "{");
	expect(modules()).toEqual(["console"]);
	expect((await cli("setup", "connect", "ssh", "worker")).code).toBe(1);
	expect(readFileSync(path, "utf8")).toBe("{");
});

test.each(["ssh", "pve"])("first %s registration enables the runner until the last host is removed", async provider => {
	expect((await cli("setup", "connect", provider, "build-1")).code).toBe(0);
	const saved = readFileSync(path, "utf8");
	expect(JSON.parse((await cli("setup", "show")).text)).toMatchObject({ provider, runners: [{ name: "build-1" }] });
	expect(modules()).toContain("runner");
	expect((await cli("setup", "connect", "ssh", "other")).code).toBe(1);
	expect(readFileSync(path, "utf8")).toBe(saved);
	expect((await cli("setup", "remove", "build-1")).code).toBe(0);
	expect(modules()).toEqual(["console"]);
});

test("compute-only pools still respect lite and module opt-outs", () => {
	writeFileSync(path, JSON.stringify({ runners: [{ name: "builder", computeVia: "relay" }] }));
	expect(modules()).toContain("runner");
	writeModulesConfig(dataDir, { profile: "lite", enabled: [], disabled: [] });
	expect(modules()).toEqual(["console"]);
	writeModulesConfig(dataDir, { profile: "full", enabled: [], disabled: ["runner"] });
	expect(modules()).toEqual(["console"]);
});

test("enabling an unconfigured runner cannot partially save a multi-module change", async () => {
	const moduleInfo = () => ["runner", "console"].map(id => ({ id, description: id }));
	const section = consoleSection({ dataDir, agentDir: dataDir, home: dataDir, moduleInfo });
	const enable = async () => section.action?.("modules", { words: ["on", "console", "runner"] });
	await expect(enable()).rejects.toThrow(/setup wizard/);
	expect(existsSync(join(dataDir, "modules.json"))).toBe(false);
	writeFileSync(path, JSON.stringify({ runners: [{ name: "existing" }] }));
	await enable();
	expect(JSON.parse(readFileSync(join(dataDir, "modules.json"), "utf8")).enabled).toEqual(["console", "runner"]);
});

test("an empty custom pool gets runnable setup steps without overwriting its thresholds", async () => {
	const source = JSON.stringify({ provider: "pve", runners: [], heavy: { minMinutes: 42 } });
	writeFileSync(path, source);
	const preview = await cli("setup", "connect", "ssh", "build-2");
	expect(preview.code).toBe(1);
	expect(readFileSync(path, "utf8")).toBe(source);
	for (const command of preview.text.split("\n").filter(line => line.startsWith("agent-mods runner "))) {
		expect((await cli(...command.split(" ").slice(2))).code).toBe(0);
	}
	expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({ provider: "ssh", runners: [{ name: "build-2" }], heavy: { minMinutes: 42 } });
});

test.each(["localhost", "localhost.localdomain", "127.0.0.1", "-oProxyCommand", "user@host", "not an alias"])("rejects %s before creating the first config", async alias => {
	expect((await cli("setup", "connect", "ssh", alias)).code).not.toBe(0);
	expect(existsSync(path)).toBe(false);
});

test("only a successful first installation offers onboarding, not a retry after registration", async () => {
	const root = temp();
	writeFileSync(join(root, "package.json"), JSON.stringify({ name: "agent-mods" }));
	const events: string[] = [];
	const install = (code: number) => setupAgentMods(["--replace"], {
		root, agentDir: dataDir, write: () => undefined,
		omo: async () => { events.push("install"); return code; },
		onFirstInstall: async () => { events.push("offer"); },
	});
	expect(await install(7)).toBe(7);
	expect(await install(0)).toBe(0);
	writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ packages: [root] }));
	expect(await install(0)).toBe(0);
	expect(events).toEqual(["install", "install", "offer"]);
});
