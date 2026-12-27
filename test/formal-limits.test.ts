import { expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, watch, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { loadPlan, MANIFEST } from "../src/modules/intelligence/formal.ts";
import { runFormalProcess } from "../src/modules/intelligence/formal-process.ts";
import { HostSlot } from "../src/modules/intelligence/formal-slot.ts";
import { verify } from "../src/modules/intelligence/unified-tla.ts";
import { posixTest } from "./platform.ts";
import { useTempDir } from "./tmp.ts";

setDefaultTimeout(30_000);
const temp = useTempDir("formal-limits-", { real: true });
const module = (name: string) => JSON.stringify(join(import.meta.dir, "../src/modules/intelligence", name));

test("the host slot admits one process and the system frees it when that process is killed", async () => {
	const dir = temp();
	const holder = spawn(process.execPath, ["-e", `
		const { HostSlot } = await import(${module("formal-slot.ts")});
		console.log(await new HostSlot({ dir: ${JSON.stringify(dir)} }).acquire() ?? "held");
		setInterval(() => {}, 1000);
	`], { stdio: ["ignore", "pipe", "inherit"] });
	try {
		expect(String((await once(holder.stdout, "data"))[0]).trim()).toBe("held");
		const slot = new HostSlot({ dir });
		expect(await slot.acquire()).toContain("another check is running");
		const closed = once(holder, "close");
		holder.kill("SIGKILL");
		await closed;
		expect(await slot.acquire()).toBeUndefined();
		slot.release();
	} finally {
		holder.kill("SIGKILL");
	}
});

test("a waiter wakes on release; a cancelled waiter never takes the slot; a busy host defers", async () => {
	const dir = temp();
	const first = new HostSlot({ dir });
	expect(await first.acquire()).toBeUndefined();
	const stop = new AbortController();
	const cancelled = new HostSlot({ dir, waitMs: 20_000, signal: stop.signal });
	const abandoned = cancelled.acquire();
	stop.abort();
	expect(await abandoned).toContain("cancelled");
	const waiting = new HostSlot({ dir, waitMs: 20_000 });
	const won = waiting.acquire();
	const began = performance.now();
	first.release();
	expect(await won).toBeUndefined();
	expect(performance.now() - began).toBeLessThan(10_000);
	waiting.release();
	expect(await new HostSlot({ dir, maxLoad: 2, load: () => 3 }).acquire()).toContain("busy");
	const free = new HostSlot({ dir, maxLoad: 2, load: () => 1 });
	expect(await free.acquire()).toBeUndefined();
	free.release();
});

test("a release while the waiter is still starting to watch is not missed", async () => {
	const waits: number[] = [];
	const phases = ["sync", "microtask", "turn", "write", "afterWrite", "secondWrite"];
	for (const phase of [...phases, ...phases]) {
		const dir = temp();
		const holder = new HostSlot({ dir });
		await holder.acquire();
		const waiter = new HostSlot({ dir, waitMs: 8_000 });
		const won = waiter.acquire();
		if (phase === "microtask") await Promise.resolve();
		if (phase === "turn") await setImmediate();
		if (phase === "write" || phase === "afterWrite" || phase === "secondWrite") {
			await writeFile(join(dir, "unrelated"), "first");
			if (phase !== "write") await setImmediate();
			if (phase === "secondWrite") await writeFile(join(dir, "unrelated"), "second");
		}
		const began = performance.now();
		holder.release();
		expect(await won).toBeUndefined();
		waiter.release();
		waits.push(performance.now() - began);
	}
	expect(Math.max(...waits)).toBeLessThan(4_000);
});

posixTest("cancellation and timeouts stop the grandchildren of a checker too", async () => {
	const dir = temp();
	const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
	for (const reason of ["cancelled", "timeout"] as const) {
		const file = join(dir, reason);
		const stop = new AbortController();
		const events = watch(dir);
		const run = runFormalProcess({
			executable: "/bin/sh", args: ["-c", 'sleep 30 & echo $! > "$1.tmp"; mv "$1.tmp" "$1"; wait', "sh", file],
			cwd: dir, env: { PATH: "/usr/bin:/bin" }, signal: stop.signal, timeoutMs: reason === "timeout" ? 1500 : 20_000,
		});
		try {
			if (reason === "cancelled") {
				while (!existsSync(file)) await once(events, "change");
				stop.abort();
			}
		} finally {
			events.close();
		}
		expect((await run).failure).toBe(reason);
		const pid = Number(readFileSync(file, "utf8"));
		const deadline = performance.now() + 1000;
		while (alive(pid) && performance.now() < deadline) await setImmediate();
		expect(alive(pid)).toBe(false);
	}
});

test("checks that do not fit the budget or the slot are deferred, never green, and later runs are serial", async () => {
	const root = temp();
	mkdirSync(join(root, "formal"));
	writeFileSync(join(root, MANIFEST), JSON.stringify({ "a.tla.ts": ["a.ts"], "b.tla.ts": ["a.ts"] }));
	const plan = loadPlan(root);
	const ran: string[] = [];
	let now = 0;
	const check = async (model: string) => {
		ran.push(model);
		now += 30;
		return { status: "bounded" as const, detail: "ok" };
	};
	const clock = spyOn(performance, "now").mockImplementation(() => now);
	const late = await verify(plan, { root, check, budgetMs: 10 }).finally(() => clock.mockRestore());
	expect(ran).toEqual(["a.tla.ts"]);
	expect(late?.status).toBe("deferred");
	expect(late?.text).toContain("b.tla.ts [deferred]");
	const busy = await verify(plan, { root, check, slot: { acquire: async () => "another check is running" } });
	expect(ran).toHaveLength(1);
	expect(busy?.status).toBe("deferred");
	expect(busy?.text).toStartWith("unified-TLA [deferred] 0 bounded, 0 violation, 0 inconclusive, 2 deferred");
});

const bounded = "Model checking completed. No error has been found.\n3 states generated, 3 distinct states found, 0 states left on queue.";
const model = "formal/queue.tla.ts";

/** A home with a stand-in for the managed checker that logs each start. */
function host() {
	const home = temp();
	const root = join(home, "project");
	const install = join(home, ".omo/tools/tla-0.0.22");
	mkdirSync(join(install, "tla/dist"), { recursive: true });
	mkdirSync(join(root, "formal"), { recursive: true });
	const put = (file: string, text: string) => writeFileSync(join(root, file), text);
	const checker = (output: string, code = 0) => writeFileSync(join(install, "node"),
		`#!/bin/sh\necho start >> "$HOME/starts"\ncat <<'END'\n${output}\nEND\nexit ${code}\n`, { mode: 0o700 });
	writeFileSync(join(install, "tla/dist/cli.js"), "");
	writeFileSync(join(install, "tla/package.json"), "{}");
	checker(bounded);
	put(MANIFEST, JSON.stringify({ [model]: { property: "Order", sources: ["queue.ts"] } }));
	put(model, "export const holds = () => true;");
	put("queue.ts", "1");
	const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, OMO_TLA_STATE_DIR: join(home, "state") };
	delete env.OMO_TLA_BIN;
	const starts = () => existsSync(join(home, "starts")) ? readFileSync(join(home, "starts"), "utf8").split("\n").length - 1 : 0;
	const run = async (...flags: string[]) => {
		const before = starts();
		const child = Bun.spawn([process.execPath, join(import.meta.dir, "../scripts/formal.ts"), ...flags], { cwd: root, env, stdout: "pipe", stderr: "pipe" });
		const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
		return { text: out + err, code, started: starts() - before };
	};
	return { home, install, put, checker, run };
}

posixTest("only an unchanged, completed search is reused; any changed input or engine runs again", async () => {
	const { home, install, put, run } = host();
	expect(await run()).toMatchObject({ code: 0, started: 1 });
	const again = await run();
	expect(again).toMatchObject({ code: 0, started: 0 });
	expect(again.text).toContain("[bounded] contract=Order 3 states generated, 3 distinct states found, 0 states left on queue. (cached)");
	const changes: Record<string, () => void> = {
		"mapped source": () => put("queue.ts", "2"),
		"model": () => put(model, "export const holds = () => 1 === 1;"),
		"contract": () => put(MANIFEST, JSON.stringify({ [model]: { property: "Renamed", sources: ["queue.ts"] } })),
		"compiler settings": () => put("tsconfig.json", "{}"),
		"engine": () => appendFileSync(join(install, "tla/dist/cli.js"), "// patched"),
		"damaged verdict": () => {
			const dir = join(home, "state/verdicts");
			for (const file of readdirSync(dir)) writeFileSync(join(dir, file), "{");
		},
	};
	for (const [name, change] of Object.entries(changes)) {
		change();
		expect((await run()).started, name).toBe(1);
		expect((await run()).started, name).toBe(0);
	}
	expect((await run("--fresh")).started).toBe(1);
	put(model, 'import "./shared.ts";');
	expect((await run()).started).toBe(1);
	expect((await run()).started, "a model with imports has unknown inputs").toBe(1);
});

posixTest("counterexamples and incomplete searches are never remembered", async () => {
	const { checker, run } = host();
	for (const [output, code, status] of [
		["Error: Invariant holds is violated.\nState 1: <Initial predicate>\nState 2: <push() line 1, col 2 to line 3, col 4 of module ProgramCode>", 12, "violation"],
		["nothing", 0, "inconclusive"],
	] as const) {
		checker(output, code);
		for (let i = 0; i < 2; i++) {
			const result = await run();
			expect(result).toMatchObject({ code: 1, started: 1 });
			expect(result.text).toContain(`[${status}]`);
		}
	}
	checker(bounded);
	expect(await run()).toMatchObject({ code: 0, started: 1 });
});
