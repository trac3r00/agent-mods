import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isRecord } from "../src/shared/data.ts";
import { loadPlan } from "../src/modules/intelligence/formal.ts";
import { replayPaths, type Replay } from "../src/modules/intelligence/formal-replay.ts";
import { HostSlot } from "../src/modules/intelligence/formal-slot.ts";
import { traceSteps } from "../src/modules/intelligence/formal-trace.ts";
import { runReplay, type Trace } from "../scripts/formal-replay.ts";
import { posixTest } from "./platform.ts";

const root = join(import.meta.dir, "..");
/** Loaders without steps cut the trace here, so a trace this long may have lost its end. */
const DETAIL_LIMIT = 4000;

export function tracesOf(model: string, raw: string): Trace[] {
	const rows: unknown = JSON.parse(raw);
	if (!Array.isArray(rows)) throw new Error("UNIFIED_TLA_TRACES must be an array");
	return rows.filter((row) => isRecord(row) && row.model === model).map(({ detail, steps }) => {
		if (typeof detail !== "string") throw new Error(`${model}: a trace needs its detail`);
		if (steps === undefined && detail.length >= DETAIL_LIMIT) throw new Error(`${model}: this loader shortened the trace; replay it with the current CLI`);
		const actions: unknown = steps ?? traceSteps(detail);
		if (!Array.isArray(actions) || !actions.length || !actions.every((step) => typeof step === "string")) throw new Error(`${model}: a trace needs its steps`);
		return { model, detail, steps: actions };
	});
}

function nativeReplay(model: string): Replay {
	const replay = loadPlan(root).contracts.get(model)?.replay;
	if (!replay || replay.runner === "bun") throw new Error(`${model} has no native replay`);
	for (const path of replayPaths(replay)) expect(existsSync(join(root, path)), path).toBe(true);
	return replay;
}

/** A tool that records its arguments and the schedule it received, then reports one passing test as cargo and swift do. */
async function throughRecorder(replay: Replay, traces: readonly Trace[]) {
	const dir = mkdtempSync(join(tmpdir(), "formal-native-"));
	try {
		const tool = `#!/bin/sh
printf '%s\\n' "$@" > "$RECORD/args"
printf '%s' "$UNIFIED_TLA_STEPS" > "$RECORD/steps"
echo 'test result: ok. 1 passed; 0 failed; 0 ignored'
echo 'Executed 1 test, with 0 failures'
`;
		for (const name of ["cargo", "swift"]) writeFileSync(join(dir, name), tool, { mode: 0o700 });
		const result = await runReplay(replay, traces, { root, env: { PATH: `${dir}:/usr/bin:/bin`, HOME: dir, RECORD: dir } });
		return { result, args: readFileSync(join(dir, "args"), "utf8").trimEnd().split("\n"), steps: readFileSync(join(dir, "steps"), "utf8") };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

/**
 * The replay that loaders before typed replays start. During a replay, which sets the traces, it runs the model's
 * native test. In an ordinary test run it checks the mapping and what the native tool would be given, without a build.
 */
export function nativeReplayTest(model: string): void {
	const raw = process.env.UNIFIED_TLA_TRACES;
	if (raw === undefined) {
		test(`${model} is mapped to an existing native project`, () => {
			expect(nativeReplay(model).runner).not.toBe("bun");
		});
		posixTest(`${model} hands its schedule to its native test`, async () => {
			const replay = nativeReplay(model);
			const { result, args, steps } = await throughRecorder(replay, [{ model, detail: "", steps: ["first", "second(1)"] }]);
			expect(result.status, result.detail).toBe("passed");
			expect(args[0]).toBe("test");
			if (!("test" in replay)) throw new Error(`${model} names no test`);
			expect(args.some((arg) => arg.replaceAll("\\", "").includes(replay.test))).toBe(true);
			for (const path of replayPaths(replay)) expect(args).toContain(path);
			expect(steps).toBe(`${model}\tfirst\n${model}\tsecond(1)`);
		});
		return;
	}
	test(`${model} replays in its native test`, async () => {
		const replay = nativeReplay(model);
		const traces = tracesOf(model, raw);
		const slot = new HostSlot({ waitMs: 60_000 });
		try {
			expect(await slot.acquire()).toBeUndefined();
			const result = await runReplay(replay, traces, { root });
			expect(result.status, `${result.detail}\n${result.output ?? ""}`).toBe("passed");
		} finally {
			slot.release();
		}
	}, 15 * 60_000);
}
