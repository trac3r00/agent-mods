#!/usr/bin/env bun
import { relative, resolve } from "node:path";
import { changedInputs, snapshot } from "../src/modules/intelligence/formal-inputs.ts";
import type { HostSlot } from "../src/modules/intelligence/formal-slot.ts";
import type { verify } from "../src/modules/intelligence/unified-tla.ts";

const root = process.cwd();
const args = process.argv.slice(2);
async function run() {
	if (args[0] === "--check-updates" || args[0] === "--update") {
		const { manage } = await import("./formal-update.ts");
		return manage(args);
	}
	if (args[0] === "--product") {
		const { productRequest, runProduct } = await import("./formal-products.ts");
		process.exitCode = await runProduct(productRequest(args));
		return;
	}
	if (args[0] === "--explain") {
		const json = args[1] === "--json";
		const rest = args.slice(json ? 2 : 1);
		if (rest.length && (rest[0] !== "--changed" || rest.length === 1)) throw new Error("Usage: unified-TLA --explain [--json] [--changed path ...]");
		const { graphOutput } = await import("../src/modules/harness/graph.ts");
		console.log(await graphOutput({ cwd: root, paths: rest.slice(1), json, requireManifest: true }));
		return;
	}
	const flags = new Set<string>();
	while (args[0] === "--replay" || args[0] === "--fresh") flags.add(args.shift() ?? "");
	if (args.length && (args[0] !== "--changed" || args.length === 1)) {
		throw new Error("Usage: bun run unified-TLA [--fresh] [--replay] [--changed path ...] | --explain [--json] [--changed path ...] | --product id [--root PATH | --isolate] [--fresh] | --check-updates [engine] | --update engine [x.y.z]");
	}
	const { loadPlan, selectedModels, isRunnerSource } = await import("../src/modules/intelligence/formal.ts");
	const changed = args.length ? args.slice(1).map((path) => relative(root, resolve(path)).replaceAll("\\", "/")) : undefined;
	const { verify } = await import("../src/modules/intelligence/unified-tla.ts");
	const plan = loadPlan(root);
	const selected = selectedModels(plan.models, changed);
	if (!selected.length) {
		console.log((await verify(plan, { root, changed }))?.text);
		return;
	}
	const baseline = snapshot(root, plan.models, selected);
	const stale = () => changedInputs(root, baseline).length > 0;
	const fresh = flags.has("--fresh") || changed?.some(isRunnerSource);
	const { HostSlot } = await import("../src/modules/intelligence/formal-slot.ts");
	const { VerdictCache } = await import("../src/modules/intelligence/formal-cache.ts");
	const stop = new AbortController();
	const cancel = () => stop.abort();
	for (const event of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.once(event, cancel);
	const { signal } = stop;
	const slot = new HostSlot({ waitMs: 60_000, signal });
	try {
		const result = await verify(plan, { root, changed, signal, slot, stale, cache: fresh ? undefined : new VerdictCache(root) });
		if (!result) throw new Error("cancelled");
		console.log(result.text);
		if (result.status === "violation" || result.status === "inconclusive" || result.status === "deferred") process.exitCode = 1;
		if (flags.has("--replay")) {
			await replayAll(result.rows, slot, signal);
			if (stale()) throw new Error("inputs changed during replay; rerun");
		}
	} finally {
		slot.release();
	}
}

type Rows = NonNullable<Awaited<ReturnType<typeof verify>>>["rows"];

async function replayAll(rows: Rows, slot: HostSlot, signal: AbortSignal) {
	const { replayName } = await import("../src/modules/intelligence/formal-replay.ts");
	const { runReplay } = await import("./formal-replay.ts");
	const replays = new Map(rows.flatMap(row => row.replay ? [[JSON.stringify(row.replay), row.replay]] : []));
	if (!replays.size) throw new Error("no replay tests mapped for selected models");
	const unmapped = rows.filter(row => !row.replay).map(row => row.model);
	if (unmapped.length) console.log(`unified-TLA replay [unmapped] ${unmapped.join(", ")}`);
	const busy = await slot.acquire();
	if (busy) {
		console.log(`unified-TLA replay [deferred] not run: ${busy}`);
		process.exitCode = 1;
		return;
	}
	for (const [id, replay] of replays) {
		const traces = rows.filter(row => row.status === "violation" && JSON.stringify(row.replay) === id)
			.map(({ model, detail, steps = [] }) => ({ model, detail, steps }));
		const result = await runReplay(replay, traces, { root, signal });
		const label = replay.runner === "bun" && result.code !== undefined ? `exit ${result.code}` : result.status;
		console.log(`unified-TLA replay ${replayName(replay)} [${label}] ${traces.length} counterexamples${replay.runner === "bun" ? "" : `; ${result.detail}`}`);
		if (result.status === "cancelled") throw new Error("cancelled");
		if (result.status !== "passed") {
			if (result.output) console.error(result.output);
			console.error(`unified-TLA [${result.status}] replay ${result.status} for ${replayName(replay)}`);
			process.exitCode = 1;
		}
	}
}

try {
	await run();
} catch (error) {
	console.error("unified-TLA [inconclusive]", error instanceof Error ? error.message : String(error));
	process.exitCode = 2;
}
