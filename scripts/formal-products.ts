#!/usr/bin/env bun
import { createHash } from "node:crypto";
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { ExtensionAPI } from "@code-yeongyu/senpi";
import { registerFormal } from "../src/modules/intelligence/formal-hook.ts";
import { checkProduct, loadProduct, productProblem, type ProductContract, type ProductResult } from "../src/modules/intelligence/formal-product.ts";
import { isProduct, productPath, type ProductId } from "../src/modules/intelligence/formal-product-list.ts";
import { HostSlot } from "../src/modules/intelligence/formal-slot.ts";

const PROBE_MS = 120_000;
const usage = "Usage: bun run unified-TLA --product <id> [--root PATH | --isolate] [--fresh]";

interface Request { readonly id: ProductId; readonly root: string; readonly isolate: boolean; readonly fresh: boolean }

export function productRequest(args: readonly string[]): Request {
	const [flag, id = "", ...rest] = args;
	if (flag !== "--product" || !isProduct(id)) throw new Error(`${usage}\nUnknown product: ${id || "(none)"}`);
	let root: string | undefined;
	const flags = new Set<string>();
	while (rest.length) {
		const next = rest.shift() ?? "";
		if (next === "--root" && root === undefined && rest[0]) root = resolve(rest.shift() ?? "");
		else if ((next === "--isolate" || next === "--fresh") && !flags.has(next)) flags.add(next);
		else throw new Error(usage);
	}
	const isolate = flags.has("--isolate");
	if (isolate && root !== undefined) throw new Error(usage);
	return { id, root: root ?? productPath(id), isolate, fresh: flags.has("--fresh") };
}

const digest = (files: readonly string[]) => createHash("sha256").update(JSON.stringify(files.map((file) => [file, createHash("sha256").update(readFileSync(file)).digest("hex")]))).digest("hex");

/** Drives the real hook in a session whose directory is the copy. */
function session(contract: ProductContract, copy: string, slot: () => HostSlot) {
	const handlers = new Map<string, (event: object, ctx: object) => Promise<void> | void>();
	const messages: string[] = [];
	let trust = true;
	registerFormal({
		on: (name: string, handler: (event: object, ctx: object) => void) => handlers.set(name, handler),
		sendMessage: ({ content }: { content: string }) => messages.push(content),
	} as unknown as ExtensionAPI, undefined, async () => ({ slot: slot() }), { locate: (cwd) => cwd === copy ? contract.id : undefined, load: async () => contract });
	const ctx = { cwd: copy, sessionManager: { getSessionId: () => "evidence" }, isProjectTrusted: () => trust, refreshProjectTrust: async () => trust };
	return async (edit: () => void, trusted = true): Promise<string | undefined> => {
		trust = true;
		messages.length = 0;
		await handlers.get("agent_start")?.({}, ctx);
		edit();
		trust = trusted;
		await handlers.get("agent_end")?.({}, ctx);
		await handlers.get("session_shutdown")?.({}, ctx);
		return messages.join("\n") || undefined;
	};
}

/** Checks a disposable copy of the mapped sources, so a probe that reads anything unmapped fails here. The product is only read. */
export async function isolatedEvidence(contract: ProductContract, root: string, signal: AbortSignal, log: (row: object) => void): Promise<boolean> {
	const { id, sources } = contract;
	const originals = sources.map((source) => join(root, source));
	const problem = productProblem(contract, root);
	if (problem) {
		log({ product: id, step: "copy", ok: false, detail: problem });
		return false;
	}
	const before = digest(originals);
	const scratch = realpathSync(mkdtempSync(join(tmpdir(), "unified-tla-product-")));
	const copy = join(scratch, id);
	const held = process.env.OMO_TLA_STATE_DIR;
	const wait = { waitMs: 60_000, signal };
	const shared = new HostSlot(wait);
	let passed = true;
	const step = (name: string, ok: boolean, detail: string) => {
		passed &&= ok;
		log({ product: id, step: name, ok, detail });
	};
	const said = (result?: ProductResult) => result?.text ?? "cancelled";
	try {
		for (const source of sources) {
			mkdirSync(dirname(join(copy, source)), { recursive: true });
			copyFileSync(join(root, source), join(copy, source));
		}
		const busy = await shared.acquire();
		if (busy) {
			step("slot", false, `deferred: ${busy}`);
			return false;
		}
		process.env.OMO_TLA_STATE_DIR = join(scratch, "state");
		const options = { root: copy, signal, slot: shared, probeMs: PROBE_MS };
		const clean = await checkProduct(contract, options);
		step("mapped sources alone pass", clean?.status === "passed", said(clean));
		if (clean?.status !== "passed") return false;
		const turn = session(contract, copy, () => new HostSlot());
		const first = join(copy, sources[0] ?? "");
		const unrelated = await turn(() => writeFileSync(join(copy, "unified-tla-unrelated.txt"), "x"));
		step("unrelated edit runs nothing", unrelated === undefined, unrelated ?? "no message");
		const untrusted = await turn(() => appendFileSync(first, "\n"), false);
		step("untrusted project runs nothing", untrusted === undefined, untrusted ?? "no message");
		const related = await turn(() => appendFileSync(first, "\n"));
		const automatic = related?.startsWith("unified-TLA [passed]") || (related?.startsWith("unified-TLA [deferred]") && related.includes("--product"));
		step("related edit is checked, or deferred with its command", Boolean(automatic), related ?? "no message");
		const saved = originals.map((_, index) => readFileSync(join(copy, sources[index] ?? "")));
		for (const source of sources) truncateSync(join(copy, source));
		const emptied = await checkProduct(contract, options);
		step("emptied sources do not pass", emptied !== undefined && emptied.status !== "passed" && emptied.status !== "deferred", said(emptied));
		for (const [index, source] of sources.entries()) writeFileSync(join(copy, source), saved[index] ?? "");
		const deleted = await turn(() => rmSync(first));
		step("deleted source does not pass", Boolean(deleted?.startsWith("unified-TLA [inconclusive]")), deleted ?? "no message");
	} finally {
		if (held === undefined) delete process.env.OMO_TLA_STATE_DIR;
		else process.env.OMO_TLA_STATE_DIR = held;
		shared.release();
		rmSync(scratch, { recursive: true, force: true });
		step("the product was not changed", !productProblem(contract, root) && digest(originals) === before, `${sources.length} mapped files`);
	}
	return passed;
}

export async function runProduct({ id, root, isolate, fresh }: Request, contract = loadProduct(id)): Promise<number> {
	const stop = new AbortController();
	const cancel = () => stop.abort();
	for (const event of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.once(event, cancel);
	const { signal } = stop;
	if (isolate) {
		const passed = await isolatedEvidence(contract, root, signal, (row) => console.log(JSON.stringify(row)));
		if (signal.aborted) throw new Error("cancelled");
		console.log(JSON.stringify({ product: id, status: passed ? "passed" : "failed", files: contract.sources.length }));
		return passed ? 0 : 1;
	}
	const slot = new HostSlot({ waitMs: 60_000, signal });
	try {
		const result = await checkProduct(contract, { root, signal, slot, fresh, probeMs: PROBE_MS });
		if (!result) throw new Error("cancelled");
		console.log(result.text);
		return result.status === "passed" ? 0 : 1;
	} finally {
		slot.release();
	}
}

if (import.meta.main) {
	try {
		process.exitCode = await runProduct(productRequest(process.argv.slice(2)));
	} catch (error) {
		console.error("unified-TLA [inconclusive]", error instanceof Error ? error.message : String(error));
		process.exitCode = 2;
	}
}
