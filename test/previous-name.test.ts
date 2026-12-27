import { afterEach, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBundle } from "../src/modules/console/bundle-archive.ts";
import { isSessionPaneView } from "../src/modules/dashboard/teardown.ts";
import { scriptHandler } from "../src/modules/herdr/link-handler.ts";
import { isBundledSource } from "../src/modules/manager/skill-import.ts";
import { Keychain } from "../src/modules/messaging/keychain.ts";
import redactionModule from "../src/modules/redaction/index.ts";
import { registeredEntries } from "../src/modules/setup.ts";
import { enabledModules } from "../src/shared/modules-config.ts";
import { moveOldData } from "../src/shared/previous-name.ts";

const made: string[] = [];
const scratch = (): string => {
	const dir = mkdtempSync(join(tmpdir(), "previous-name-"));
	made.push(dir);
	return dir;
};
afterEach(() => {
	for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("old data moves once, and a session still writing to the old path reaches the new folder", () => {
	const home = scratch();
	const agent = join(home, ".omo", "agent");
	mkdirSync(join(agent, "omo-mods"), { recursive: true });
	mkdirSync(join(home, ".local", "state", "omo-mods"), { recursive: true });
	writeFileSync(join(agent, "omo-mods", "modules.json"), "mine");
	expect(moveOldData(agent, home)).toEqual([join(agent, "agent-mods"), join(home, ".local", "state", "agent-mods")]);
	expect(readFileSync(join(agent, "agent-mods", "modules.json"), "utf8")).toBe("mine");
	expect(lstatSync(join(agent, "omo-mods")).isSymbolicLink()).toBe(true);
	writeFileSync(join(agent, "omo-mods", "late"), "late");
	expect(readFileSync(join(agent, "agent-mods", "late"), "utf8")).toBe("late");
	expect(moveOldData(agent, home)).toEqual([]);
});

test("two folders that both exist are left alone", () => {
	const home = scratch();
	for (const name of ["omo-mods", "agent-mods"]) {
		mkdirSync(join(home, name));
		writeFileSync(join(home, name, "who"), name);
	}
	expect(moveOldData(home, home)).toEqual([]);
	expect(readFileSync(join(home, "omo-mods", "who"), "utf8")).toBe("omo-mods");
	expect(existsSync(join(home, "agent-mods", "who"))).toBe(true);
});

test("setup sees an install registered under the old name", () => {
	const agent = scratch();
	mkdirSync(join(agent, "old"));
	writeFileSync(join(agent, "old", "package.json"), JSON.stringify({ name: "omo-mods" }));
	writeFileSync(join(agent, "settings.json"), JSON.stringify({ packages: ["./old", "npm:omo-mods@1.0.0"] }));
	expect(registeredEntries(agent).map((entry) => entry.path)).toEqual([join(agent, "old"), "npm:omo-mods@1.0.0"]);
});

test("a token stored under the old name is read, moved and removed", async () => {
	const items = new Map([["omo-mods.messaging.slack", "xoxp-1-a"]]);
	const keychain = new Keychain(async ({ args, input }) => {
		const saved = input?.match(/-s (\S+) -a \S+ -w "([^"]+)"/);
		if (saved) items.set(saved[1]!, saved[2]!);
		const name = args[2]!;
		if (args[0] === "delete-generic-password") return { code: items.delete(name) ? 0 : 44, stdout: "", stderr: "" };
		if (args[0] === "find-generic-password") return items.has(name) ? { code: 0, stdout: items.get(name)!, stderr: "" } : { code: 44, stdout: "", stderr: "" };
		return { code: 0, stdout: "", stderr: "" };
	});
	expect(await keychain.get("slack")).toBe("xoxp-1-a");
	expect([...items]).toEqual([["agent-mods.messaging.slack", "xoxp-1-a"]]);
});

test("both environment names switch modules off", () => {
	const saved = { now: process.env.AGENT_MODS_DISABLE, old: process.env.OMO_MODS_DISABLE };
	try {
		process.env.AGENT_MODS_DISABLE = "usage";
		process.env.OMO_MODS_DISABLE = "dashboard";
		const on = enabledModules(["usage", "dashboard", "guard"], { enabled: [], disabled: [] } as never);
		expect([on.has("usage"), on.has("dashboard"), on.has("guard")]).toEqual([false, false, true]);
	} finally {
		for (const [key, value] of [["AGENT_MODS_DISABLE", saved.now], ["OMO_MODS_DISABLE", saved.old]] as const) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
});

test("records, bundles and open views from before the rename are still recognised", async () => {
	expect(["agent-mods (bundled)", "omo-mods (bundled)", "omo-extension (bundled)", "~/mine", undefined].map(isBundledSource)).toEqual([true, true, true, false, false]);
	const dir = scratch();
	mkdirSync(join(dir, "omo-mods-setup"));
	writeFileSync(join(dir, "omo-mods-setup", "manifest.json"), "{}");
	expect((await openBundle(dir)).root).toBe(join(dir, "omo-mods-setup"));
	expect(isSessionPaneView(["bun", "/x/bin/omo-mods.ts", "dashboard", "agent", "--owner", "p1"], "p1")).toBe(true);
});

test("a Linux link handler registered under the old name stays selected, and installing replaces it", async () => {
	const data = scratch();
	const old = join(data, "applications", "omo-mods-open.desktop");
	mkdirSync(join(data, "applications"));
	writeFileSync(old, "old");
	let current = "omo-mods-open.desktop";
	const handler = scriptHandler("linux", "/s/omo-open.mjs", async (_file, args) => {
		if (args[0] === "default") current = args[1]!;
		return current;
	}, () => "/usr/bin/bun", data);
	expect(await handler.selected()).toBe(true);
	await handler.register();
	expect([current, existsSync(old), await handler.selected()]).toEqual(["agent-mods-open.desktop", false, true]);
});

test("a resumed session cannot write back a marker that was hidden before the rename", async () => {
	const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
	redactionModule({ on: (name: string, run: never) => handlers.set(name, run) } as never);
	const cwd = scratch();
	const ctx = { cwd, sessionManager: { getBranch: async () => [] } };
	const note = "\n\n[omo-mods hid secret values above. The real ones are unchanged where they are stored: use them by variable name or read them inside a command without printing them. Never write a [REDACTED:...] marker back.]";
	const marker = "[REDACTED:api-key]";
	await handlers.get("context")!({ messages: [{ role: "toolResult", content: [{ type: "text", text: `KEY=${marker}` }, { type: "text", text: note }] }] }, ctx);
	const answer = await handlers.get("tool_call")!({ toolName: "write", input: { path: join(cwd, ".env"), content: `KEY=${marker}` } }, ctx);
	expect(answer).toMatchObject({ block: true });
});
