import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { isRecord, readJson, writeJsonAtomic } from "../../shared/data.ts";
import { commandOnPath, extensionPackageRoot } from "../../shared/paths.ts";
import type { checkModel, Contract } from "./formal.ts";
import { VerdictCache } from "./formal-cache.ts";
import { bestEffort, runFormalProcess, type Execution } from "./formal-process.ts";
import type { ProductId } from "./formal-product-list.ts";
import { formalStateDir } from "./formal-slot.ts";
import { verify } from "./unified-tla.ts";

const SLOW_MS = 30 * 60_000;

export interface ProductContract {
	readonly id: ProductId;
	/** This package, which holds the model and the probe. */
	readonly central: string;
	readonly dir: string;
	readonly model: string;
	readonly property: string;
	readonly sources: readonly string[];
}

export interface ProductOptions {
	readonly root: string;
	readonly signal?: AbortSignal;
	readonly slot: { acquire(): Promise<string | undefined> };
	readonly fresh?: boolean;
	readonly probeMs: number;
	/** For automatic runs: a probe that needed longer than probeMs is left to the CLI for a while. */
	readonly automatic?: boolean;
	readonly modelMs?: number;
	/** Accept a probe that passed this recently on identical files, so two sessions do not repeat one edit. */
	readonly reuseMs?: number;
	readonly active?: () => Promise<boolean>;
	readonly check?: typeof checkModel;
	readonly state?: string;
}

export interface ProductResult {
	readonly status: "passed" | "violation" | "failed" | "inconclusive" | "deferred";
	readonly text: string;
}

const sha = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const sourcePath = (value: unknown): value is string => typeof value === "string" && value.length > 0 && !/[\\\p{Cc}]/u.test(value)
	&& value.split("/").every((part) => part !== "" && part !== "." && part !== "..");

export function loadProduct(id: ProductId, central = extensionPackageRoot()): ProductContract {
	const folder = `formal/products/${id}`;
	const dir = join(central, folder);
	const value: unknown = JSON.parse(readFileSync(join(dir, "contract.json"), "utf8"));
	if (!isRecord(value) || Object.keys(value).sort().join() !== "model,property,sources") throw new Error(`${id}: contract.json needs exactly sources, model and property`);
	const { sources, model, property } = value;
	if (model !== `${folder}/contract.tla.ts` || typeof property !== "string" || !/^[A-Z][A-Za-z0-9]*$/.test(property)
		|| !Array.isArray(sources) || !sources.length || !sources.every(sourcePath) || new Set(sources).size !== sources.length) {
		throw new Error(`${id}: invalid contract.json`);
	}
	return { id, central, dir, model, property, sources };
}

const relativeImport = /(?:^(?:import|export)\b(?:[^"'`;=(]*\bfrom)?\s*|\bimport\s*\(\s*)["'](\.\.?\/[^"']+)["']/gm;

const isScript = (file: string) => /\.[cm]?[jt]s$/.test(file);
const within = (base: string, file: string) => {
	const path = relative(base, file);
	return path !== "" && !isAbsolute(path) && path.split(/[\\/]/)[0] !== "..";
};

/** `seeds` and every file they import, all inside this package. */
function withImports(central: string, seeds: readonly string[]): Set<string> {
	const base = realpathSync(central);
	const files = new Set(seeds);
	for (const file of files) {
		if (!existsSync(file)) throw new Error(`the probe imports a missing file: ${relative(central, file)}`);
		if (!within(base, realpathSync(file))) throw new Error(`a product contract leads outside this package: ${relative(central, file)}`);
		if (!isScript(file)) continue;
		for (const [, path = ""] of readFileSync(file, "utf8").matchAll(relativeImport)) files.add(resolve(dirname(file), path));
	}
	return files;
}

/** The product's folder here and every file its scripts import, such as a harness shared by several products, with the files beside a shared one that looks in its own folder. */
function centralFiles(central: string, dir: string): string[] {
	const entries = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => !entry.isDirectory());
	const files = withImports(central, entries.map((entry) => join(entry.parentPath, entry.name)));
	const besideShared = [...files].filter((file) => !within(dir, file) && isScript(file) && readFileSync(file, "utf8").includes("import.meta"))
		.flatMap((file) => readdirSync(dirname(file), { withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)));
	return [...new Set([...files, ...besideShared])].sort();
}

/** A parent folder in text that cannot open a file: an import followed above, a containment check, the name of a replaced module. */
const harmlessParent = [relativeImport, /\.startsWith\(\s*(["'`])\.\.\1\s*\)/g, /^\s*(["'])\.\.\/[^"'\n]+\1\s*:/gm];

/** Whether a script that the probe runs may read a file that is neither imported nor in the product's folder here. */
function readsElsewhere({ central, dir }: ProductContract): boolean {
	return [...withImports(central, [join(dir, "probe.ts")])].filter(isScript).some((file) => {
		const text = harmlessParent.reduce((rest, pattern) => rest.replace(pattern, ""), readFileSync(file, "utf8"));
		return /["'`]\.\.(?:\/|["'`])|\bdirname\s*\(/.test(text);
	});
}

/** Everything whose change makes a product check relevant or outdated, by absolute path. */
export function productFiles({ central, dir, sources }: ProductContract, root: string): string[] {
	return [...centralFiles(central, dir), ...sources.map((source) => join(root, source))];
}

/** Why the mapped sources cannot stand for the product, or undefined. Call it before reading any of them: it follows links without opening files. */
export function productProblem({ sources }: ProductContract, root: string): string | undefined {
	if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) return "the product is not on this host";
	const base = realpathSync(root);
	const seen = new Map<string, string>();
	for (const source of sources) {
		const info = statSync(join(root, source), { bigint: true, throwIfNoEntry: false });
		if (!info?.isFile()) return `mapped source is missing: ${source}`;
		if (!within(base, realpathSync(join(root, source)))) return `mapped source is outside the product: ${source}`;
		const file = `${info.dev}:${info.ino}`;
		const same = seen.get(file);
		if (same) return `mapped sources are the same file: ${same}, ${source}`;
		seen.set(file, source);
	}
	return undefined;
}

function bun(): string | undefined {
	if (/^bun(?:\.exe)?$/.test(basename(process.execPath))) return process.execPath;
	const usual = join(homedir(), ".bun", "bin", "bun");
	return commandOnPath("bun") ?? (existsSync(usual) ? usual : undefined);
}

type Probe = { readonly status: "passed" | "failed" | "inconclusive"; readonly detail: string };

function probeVerdict({ code, stdout, stderr, failure }: Execution): Probe {
	if (failure) return { status: "inconclusive", detail: `probe stopped: ${failure}` };
	const last = stdout.trimEnd().split("\n").at(-1) ?? "";
	let value: unknown;
	try {
		value = JSON.parse(last);
	} catch {
		value = undefined;
	}
	const said = isRecord(value) ? value : {};
	const text = [said.evidence, said.reason, said.detail].find((part) => typeof part === "string") as string | undefined;
	const detail = (text ?? (stderr.trim().slice(-600) || "no result line")).slice(0, 600);
	if (code === 0 && said.status === "passed" && Number.isSafeInteger(said.checks) && Number(said.checks) > 0 && typeof said.evidence === "string" && said.evidence.trim()) {
		return { status: "passed", detail: `${said.checks} checks; ${detail}` };
	}
	if (code !== 0 && said.status === "failed") return { status: "failed", detail };
	return { status: "inconclusive", detail: `exit ${code ?? "unknown"} ${typeof said.status === "string" ? said.status : "without a valid result"}: ${detail}` };
}

/** One receipt per product folder. None when the probe may read a file that is not known here. */
class Receipts {
	private readonly file: string;
	constructor(contract: ProductContract, root: string, state: string) {
		this.file = join(state, "probes", `${sha(JSON.stringify([contract.dir, realpathSync(root)]))}.json`);
	}

	/** `code` stands for the probe and its runtime, `key` for those and the product's files. */
	static keys(contract: ProductContract, root: string, executable: string): { code: string; key?: string } {
		const { size, mtimeMs } = statSync(executable);
		const own = centralFiles(contract.central, contract.dir).map((file) => [file, readFileSync(file)] as const);
		const code = sha(JSON.stringify([executable, size, mtimeMs, own.map(([file, data]) => [file, sha(data)])]));
		if (readsElsewhere(contract)) return { code };
		return { code, key: sha(JSON.stringify([code, contract.sources.map((source) => [source, sha(readFileSync(join(root, source)))])])) };
	}

	private read(): Record<string, unknown> {
		const value = readJson<unknown>(this.file, undefined);
		return isRecord(value) ? value : {};
	}

	get(key: string, maxAgeMs: number): string | undefined {
		const { key: known, at, detail } = this.read();
		if (known !== key || typeof at !== "number" || typeof detail !== "string") return undefined;
		const age = Date.now() - at;
		return age >= 0 && age <= maxAgeMs ? detail : undefined;
	}

	/** The same probe recently needed longer than this. It expires, because the product or a tool may be faster by now. */
	slow(code: string, limitMs: number): boolean {
		const last = this.read();
		const age = Date.now() - Number(last.at);
		return last.code === code && Number(last.ms) > limitMs && age >= 0 && age < SLOW_MS;
	}

	set(ms: number, code: string, passed?: { readonly key?: string; readonly detail: string }): void {
		bestEffort(() => writeJsonAtomic(this.file, { ms, code, at: Date.now(), ...passed }));
	}
}

/** Runs the bounded model, then the probe against the real product. A model never stands in for a probe that did not pass. */
export async function checkProduct(contract: ProductContract, options: ProductOptions): Promise<ProductResult | undefined> {
	const { root, signal, slot, fresh, automatic, probeMs, modelMs = 30_000, reuseMs = 0, active, check, state = formalStateDir() } = options;
	const { id, central, dir, model, property } = contract;
	const result = (status: ProductResult["status"], ...lines: string[]): ProductResult => ({ status, text: [`unified-TLA [${status}] product=${id}`, ...lines].join("\n") });
	const blocked = productProblem(contract, root);
	if (blocked) return result("inconclusive", blocked);
	const executable = bun();
	if (!executable) return result("inconclusive", "bun is not installed; the product probe did not run");
	const contents = () => {
		const problem = productProblem(contract, root);
		return problem ?? sha(JSON.stringify(productFiles(contract, root).map((file) => {
			const { ino, size, mtimeNs, ctimeNs } = statSync(file, { bigint: true });
			return [file, `${ino}:${size}:${mtimeNs}:${ctimeNs}`, sha(readFileSync(file))];
		})));
	};
	const before = contents();
	const stopped = async () => signal?.aborted || (active && !await active());
	const entry: Contract = { engine: "TLA-ts", property, combines: [] };
	const report = await verify({ models: new Map([[model, [`formal/products/${id}/contract.json`]]]), contracts: new Map([[model, entry]]) }, {
		root: central, signal, slot, active, check, stale: () => contents() !== before, budgetMs: modelMs, cache: fresh ? undefined : new VerdictCache(central, join(state, "verdicts")),
	});
	const row = report?.rows[0];
	if (!row) return undefined;
	const modelLine = `model ${row.model} [${row.status}] contract=${property} ${row.detail}`;
	if (row.status === "deferred") return result("deferred", modelLine, "probe not run");
	const receipts = new Receipts(contract, root, state);
	const { code, key } = Receipts.keys(contract, root, executable);
	const traces = row.status === "violation" ? [{ model, detail: row.detail, steps: row.steps ?? [] }] : [];
	const known = !fresh && key && !traces.length ? receipts.get(key, reuseMs) : undefined;
	const manual = `run it with: bun ${join(central, "scripts/formal-products.ts")} --product ${id}`;
	const slow = () => result(row.status === "violation" ? "violation" : "deferred", modelLine, `probe not completed: it needs more than ${probeMs / 1000} s; ${manual}`);
	let probe: Probe;
	let took = 0;
	if (known) probe = { status: "passed", detail: `${known} (same files, checked moments ago)` };
	else {
		const busy = await slot.acquire();
		if (await stopped()) return undefined;
		if (busy) return result(row.status === "violation" ? "violation" : "deferred", modelLine, `probe not run: ${busy}`);
		if (automatic && receipts.slow(code, probeMs)) return slow();
		const started = performance.now();
		const scratch = mkdtempSync(join(tmpdir(), "tla-"));
		const run = await runFormalProcess({
			executable, args: ["--no-install", resolve(dir, "probe.ts"), realpathSync(root)], cwd: dir, signal, timeoutMs: probeMs,
			env: { PATH: process.env.PATH, HOME: homedir(), TMPDIR: scratch, TMP: scratch, TEMP: scratch, LANG: process.env.LANG, UNIFIED_TLA_TRACES: JSON.stringify(traces) },
		}).finally(() => rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }));
		if (await stopped()) return undefined;
		took = Math.ceil(performance.now() - started);
		receipts.set(took, code);
		if (run.failure === "timeout" && automatic) return slow();
		probe = probeVerdict(run);
	}
	if (contents() !== before) return result("inconclusive", modelLine, "inputs changed during verification; rerun");
	const probeLine = `probe [${probe.status}] ${probe.detail}`;
	if (row.status === "violation") return result("violation", modelLine, probeLine);
	if (probe.status === "failed") return result("failed", modelLine, probeLine);
	if (row.status !== "bounded" || probe.status !== "passed") return result("inconclusive", modelLine, probeLine);
	if (!known) receipts.set(took, code, { key, detail: probe.detail });
	return result("passed", modelLine, probeLine);
}
