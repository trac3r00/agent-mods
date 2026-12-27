import { expect, setDefaultTimeout, test } from "bun:test";
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, watch, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ExtensionAPI } from "@code-yeongyu/senpi";
import { isolatedEvidence, productRequest, runProduct } from "../scripts/formal-products.ts";
import type { CheckResult } from "../src/modules/intelligence/formal.ts";
import { registerFormal } from "../src/modules/intelligence/formal-hook.ts";
import { checkProduct, loadProduct } from "../src/modules/intelligence/formal-product.ts";
import { isProduct, productAt, productPath, products } from "../src/modules/intelligence/formal-product-list.ts";
import { posixTest } from "./platform.ts";
import { useTempDir } from "./tmp.ts";

setDefaultTimeout(30_000);
const temp = useTempDir("formal-product-", { real: true });
const model = "formal/products/vw/contract.tla.ts";
const contract = { sources: ["src/a b.ts"], model, property: "Order" };
/** Passes only while the product's own function still adds. */
const realProbe = `import { appendFileSync } from "node:fs";
const root = process.argv[2];
const { add } = await import(root + "/src/a b.ts");
appendFileSync(root + "/runs", "x");
if (process.env.PRODUCT_SECRET) throw new Error("the environment leaked");
const ok = add(1, 2) === 3;
console.log("log line");
console.log(JSON.stringify(ok ? { status: "passed", checks: 1, evidence: "traces " + process.env.UNIFIED_TLA_TRACES } : { status: "failed", reason: "add is wrong" }));
process.exitCode = ok ? 0 : 1;
`;
const good = "export const add = (a: number, b: number) => a + b;\n";

function setup(probe = realProbe, data: unknown = contract) {
	const home = temp();
	const central = join(home, "central");
	const root = productPath("vw", home);
	const put = (file: string, text: string) => {
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, text);
	};
	put(join(central, "formal/products/vw/contract.json"), JSON.stringify(data));
	put(join(central, model), "export const holds = () => true;");
	put(join(central, "formal/products/vw/probe.ts"), probe);
	put(join(root, "src/a b.ts"), good);
	const runs = () => existsSync(join(root, "runs")) ? readFileSync(join(root, "runs"), "utf8").length : 0;
	return { home, central, root, put, runs, state: join(home, "state"), source: join(root, "src/a b.ts") };
}

const bounded: CheckResult = { status: "bounded", detail: "3 states" };
const free = { acquire: async () => undefined };
const checked = (s: ReturnType<typeof setup>, options: Partial<Parameters<typeof checkProduct>[1]> = {}) => checkProduct(loadProduct("vw", s.central), {
	root: s.root, state: s.state, slot: free, probeMs: 10_000, check: async () => bounded, ...options,
});

test("a product is recognised at its own path only", () => {
	const { home, root } = setup();
	const elsewhere = join(home, "copy/vw");
	mkdirSync(elsewhere, { recursive: true });
	expect(productAt(root, home)).toBe("vw");
	for (const other of [elsewhere, join(root, "src"), join(home, "src/unknown"), productPath("bop", home)]) expect(productAt(other, home), other).toBeUndefined();
});

test("contracts are exact and stay inside the product", async () => {
	for (const bad of [{ ...contract, command: "sh" }, { ...contract, sources: [] }, { ...contract, sources: ["../a.ts"] }, { ...contract, sources: ["/etc/hosts"] },
		{ ...contract, sources: ["a.ts", "a.ts"] }, { ...contract, model: "formal/products/bop/contract.tla.ts" }, { ...contract, property: "order" }, []]) {
		expect(() => loadProduct("vw", setup(realProbe, bad).central), JSON.stringify(bad)).toThrow();
	}
	const escaped = setup();
	escaped.put(join(escaped.home, "outside.ts"), good);
	rmSync(escaped.source);
	symlinkSync(join(escaped.home, "outside.ts"), escaped.source);
	chmodSync(join(escaped.home, "outside.ts"), 0);
	expect(await checked(escaped)).toMatchObject({ status: "inconclusive", text: expect.stringContaining("outside the product") });
	const rows: object[] = [];
	expect(await isolatedEvidence(loadProduct("vw", escaped.central), escaped.root, new AbortController().signal, (row) => rows.push(row))).toBe(false);
	expect(rows).toEqual([{ product: "vw", step: "copy", ok: false, detail: "mapped source is outside the product: src/a b.ts" }]);
	const twice = setup(realProbe, { ...contract, sources: ["src/a b.ts", "src/again.ts"] });
	symlinkSync(twice.source, join(twice.root, "src/again.ts"));
	expect(await checked(twice)).toMatchObject({ status: "inconclusive", text: expect.stringContaining("the same file: src/a b.ts, src/again.ts") });
	const outward = setup();
	outward.put(join(outward.home, "helper.ts"), "export {};");
	symlinkSync(join(outward.home, "helper.ts"), join(outward.central, "formal/products/vw/helper.ts"));
	await expect(checked(outward)).rejects.toThrow("leads outside this package");
});

posixTest("only a real probe result passes, and a good model never hides a bad probe", async () => {
	const s = setup();
	process.env.PRODUCT_SECRET = "value";
	try {
		expect(await checked(s)).toMatchObject({ status: "passed", text: expect.stringContaining("probe [passed] 1 checks; traces []") });
	} finally {
		delete process.env.PRODUCT_SECRET;
	}
	s.put(s.source, good.replace("a + b", "a - b"));
	expect(await checked(s)).toMatchObject({ status: "failed", text: expect.stringContaining("add is wrong") });
	rmSync(s.source);
	expect(await checked(s)).toMatchObject({ status: "inconclusive", text: expect.stringContaining("missing: src/a b.ts") });
	const says = (line: string, code = 0) => checked(setup(`console.log(${JSON.stringify(line)}); process.exitCode = ${code};`));
	const pass = '{"status":"passed","checks":1,"evidence":"x"}';
	for (const [line, code] of [["", 0], ["ok", 0], [pass, 1], [`${pass}\ntrailing`, 0], ['{"status":"passed","checks":0,"evidence":"x"}', 0], ['{"status":"passed","checks":1}', 0], ['{"status":"unsupported","reason":"no rustc"}', 3]] as const) {
		expect((await says(line, code))?.status, line).toBe("inconclusive");
	}
	expect(await checked(setup("while (true);"), { probeMs: 300 })).toMatchObject({ status: "inconclusive", text: expect.stringContaining("timeout") });
	expect((await checked(setup(), { check: async () => ({ status: "inconclusive", detail: "no checker" }) }))?.status).toBe("inconclusive");
});

posixTest("a model counterexample reaches the probe and stays a violation when the probe passes", async () => {
	const result = await checked(setup(), { check: async () => ({ status: "violation", detail: "Error", steps: ["start", "cancel"] }) });
	expect(result?.status).toBe("violation");
	expect(result?.text).toContain(`probe [passed] 1 checks; traces [{"model":"${model}","detail":"Error","steps":["start","cancel"]}]`);
});

posixTest("an edit during the probe and a cancelled run give no result to trust", async () => {
	const s = setup(`${realProbe}appendFileSync(root + "/src/a b.ts", "\\n");`);
	expect(await checked(s)).toMatchObject({ status: "inconclusive", text: expect.stringContaining("inputs changed") });
	const stop = new AbortController();
	const busy = setup("while (true);");
	setTimeout(() => stop.abort(), 200);
	expect(await checked(busy, { signal: stop.signal })).toBeUndefined();
});

function session(s: ReturnType<typeof setup>, slot: () => string | undefined = () => undefined, load = () => loadProduct("vw", s.central)) {
	type Handler = (event: object, ctx: object) => unknown;
	const handlers = new Map<string, Handler>();
	const messages: string[] = [];
	let trust = true;
	let released = 0;
	registerFormal({ on: (name: string, handler: Handler) => handlers.set(name, handler), sendMessage: ({ content }: { content: string }) => messages.push(content) } as unknown as ExtensionAPI,
		async () => bounded, async () => ({ slot: { acquire: async () => slot(), release: () => { released++; } } }),
		{ locate: (cwd) => productAt(cwd, s.home), load: async () => load() });
	const ctx = { cwd: s.root, sessionManager: { getSessionId: () => "one" }, isProjectTrusted: () => trust, refreshProjectTrust: async () => trust };
	const turn = async (edit: () => void = () => {}, event = {}) => {
		messages.length = 0;
		await handlers.get("agent_start")?.({}, ctx);
		edit();
		await handlers.get("agent_end")?.(event, ctx);
		return messages.join("\n");
	};
	const shutdown = () => handlers.get("session_shutdown")?.({}, ctx);
	return { turn, shutdown, released: () => released, distrust: () => { trust = false; } };
}

/** The hook keeps its receipts in the shared state directory. */
async function withState(state: string, run: () => Promise<void>) {
	const before = process.env.OMO_TLA_STATE_DIR;
	process.env.OMO_TLA_STATE_DIR = state;
	try {
		await run();
	} finally {
		if (before === undefined) delete process.env.OMO_TLA_STATE_DIR;
		else process.env.OMO_TLA_STATE_DIR = before;
	}
}

posixTest("the hook probes a related edit once and leaves everything else alone", async () => {
	const s = setup();
	await withState(s.state, async () => {
		const { turn, released, distrust } = session(s);
		expect(await turn()).toBe("");
		expect(await turn(() => s.put(join(s.root, "README.md"), "x"))).toBe("");
		expect(await turn(() => s.put(s.source, `${good}\n`), { aborted: true })).toBe("");
		expect(s.runs()).toBe(0);
		expect(await turn(() => s.put(s.source, `${good}\n\n`))).toStartWith("unified-TLA [passed] product=vw");
		expect(await session(s).turn(() => s.put(s.source, `${good}\n\n`))).toContain("same files, checked moments ago");
		expect(s.runs()).toBe(1);
		expect(await turn(() => s.put(s.source, "export const add = () => 0;"))).toStartWith("unified-TLA [failed] product=vw");
		expect(await turn(() => rmSync(s.source))).toStartWith("unified-TLA [inconclusive] product=vw");
		expect(released()).toBe(3);
		distrust();
		expect(await turn(() => s.put(s.source, good))).toBe("");
		expect(s.runs()).toBe(2);
	});
});

posixTest("a busy host or a slow probe is deferred once with a way forward, never waited for", async () => {
	const s = setup();
	await withState(s.state, async () => {
		let busy: string | undefined = "this host is busy";
		const { turn } = session(s, () => busy);
		expect(await turn(() => s.put(s.source, `${good}\n`))).toStartWith("unified-TLA [deferred] product=vw");
		expect(await turn()).toBe("");
		expect(s.runs()).toBe(0);
		busy = undefined;
		expect(await turn()).toStartWith("unified-TLA [passed]");
	});
	const slow = setup("while (true);");
	const first = await checked(slow, { automatic: true, probeMs: 300 });
	expect(first).toMatchObject({ status: "deferred", text: expect.stringContaining(`bun ${slow.central}/scripts/formal-products.ts --product vw`) });
});

posixTest("a slow probe is tried again when its code changes or half an hour has passed, not on every edit", async () => {
	const probe = (text: string) => `import { appendFileSync } from "node:fs";\nappendFileSync(process.argv[2] + "/runs", "x");\n${text}`;
	const s = setup(probe("while (true);"));
	const automatic = () => checked(s, { automatic: true, probeMs: 400 });
	expect((await automatic())?.status).toBe("deferred");
	s.put(s.source, `${good}\n`);
	expect((await automatic())?.status).toBe("deferred");
	expect(s.runs()).toBe(1);
	const receipts = join(s.state, "probes");
	const [name = ""] = readdirSync(receipts);
	const record = JSON.parse(readFileSync(join(receipts, name), "utf8"));
	writeFileSync(join(receipts, name), JSON.stringify({ ...record, at: Date.now() - 31 * 60_000 }));
	expect((await automatic())?.status).toBe("deferred");
	expect(s.runs()).toBe(2);
	s.put(join(s.central, "formal/products/vw/probe.ts"), probe('console.log(JSON.stringify({ status: "passed", checks: 1, evidence: "x" }));'));
	expect((await automatic())?.status).toBe("passed");
	expect(s.runs()).toBe(3);
});

posixTest("a stopped probe and its children leave no temporary files", async () => {
	const s = setup(`import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
const dir = mkdtempSync(tmpdir() + "/build-");
spawn("sh", ["-c", 'while :; do echo x > "$0/object"; sleep 0.01; done', dir]);
setInterval(() => {}, 1000);
`);
	const before = process.env.TMPDIR;
	const scratch = join(s.home, "tmp");
	mkdirSync(scratch);
	process.env.TMPDIR = scratch;
	try {
		expect((await checked(s, { automatic: true, probeMs: 500 }))?.status).toBe("deferred");
		expect(readdirSync(scratch)).toEqual([]);
		const stop = new AbortController();
		setTimeout(() => stop.abort(), 400);
		expect(await checked(s, { signal: stop.signal })).toBeUndefined();
		expect(readdirSync(scratch)).toEqual([]);
	} finally {
		if (before === undefined) delete process.env.TMPDIR;
		else process.env.TMPDIR = before;
	}
});

posixTest("a source that changed and changed back, or a cancelled run, leaves nothing to reuse", async () => {
	const swap = `import { readFileSync, writeFileSync } from "node:fs";
const file = process.argv[2] + "/src/a b.ts";
const text = readFileSync(file);
writeFileSync(file, "other");
writeFileSync(file, text);
`;
	const s = setup(`${swap}${realProbe}`);
	expect(await checked(s)).toMatchObject({ status: "inconclusive", text: expect.stringContaining("inputs changed") });
	expect((await checked(s, { reuseMs: 60_000 }))?.text).not.toContain("same files");
	const stopped = setup(`${realProbe}
import { existsSync, watch } from "node:fs";
if (!existsSync(root + "/ready")) {
	watch(root, () => {});
	appendFileSync(root + "/ready", "x");
}`);
	const stop = new AbortController();
	const events = watch(stopped.root, () => {
		if (existsSync(join(stopped.root, "ready"))) stop.abort();
	});
	try {
		expect(await checked(stopped, { signal: stop.signal })).toBeUndefined();
	} finally {
		events.close();
	}
	const retried = await checked(stopped, { reuseMs: 60_000 });
	expect(retried?.status).toBe("passed");
	expect(retried?.text).not.toContain("same files");
	expect(stopped.runs()).toBe(2);
});

posixTest("an identical contract error is shown once per session, a new one or a recovered one again", async () => {
	const s = setup();
	await withState(s.state, async () => {
		let problem: string | undefined = "contract is broken";
		const load = () => {
			if (problem) throw new Error(problem);
			return loadProduct("vw", s.central);
		};
		const { turn, shutdown, distrust } = session(s, undefined, load);
		expect(await turn()).toContain("[inconclusive] product=vw\ncontract is broken");
		expect(await turn()).toBe("");
		expect(await turn(() => s.put(s.source, `${good}\n`))).toBe("");
		problem = "another error";
		expect(await turn()).toContain("another error");
		problem = undefined;
		expect(await turn(() => s.put(s.source, `${good}\n\n`))).toStartWith("unified-TLA [passed]");
		problem = "another error";
		expect(await turn()).toContain("another error");
		expect(await turn()).toBe("");
		await shutdown();
		expect(await turn()).toContain("another error");
		problem = "untrusted error";
		distrust();
		expect(await turn()).toBe("");
	});
});

const checkout = join(import.meta.dir, "..");
/** The real contracts and everything they import, with each probe stopping before it builds or runs anything. */
function realContracts() {
	const home = temp();
	const central = join(home, "central");
	cpSync(join(checkout, "formal"), join(central, "formal"), { recursive: true, filter: (path) => !/\/(?:target|\.build)$/.test(path) });
	const pass = 'console.log(JSON.stringify({ status: "passed", checks: 1, evidence: "representative" }));\nprocess.exit(0);\n';
	return Object.keys(products).filter(isProduct).map((id) => {
		const probe = join(central, "formal/products", id, "probe.ts");
		writeFileSync(probe, pass + readFileSync(probe, "utf8").replace(/^#!.*/, ""));
		const loaded = loadProduct(id, central);
		const root = join(home, "products", id);
		for (const source of loaded.sources) {
			mkdirSync(dirname(join(root, source)), { recursive: true });
			writeFileSync(join(root, source), `representative ${source}`);
		}
		const run = () => checkProduct(loaded, { root, state: join(home, "state"), slot: free, probeMs: 10_000, reuseMs: 60_000, check: async () => bounded });
		return { id, central, root, sources: loaded.sources, run };
	});
}

posixTest("every real contract reuses one pass, until a mapped source or the code it shares changes", async () => {
	const reused = "same files, checked moments ago";
	const contracts = realContracts();
	expect(contracts).toHaveLength(12);
	const kept: string[] = [];
	for (const { id, run } of contracts) {
		expect((await run())?.text, id).toContain("probe [passed] 1 checks; representative");
		if ((await run())?.text.includes(reused)) kept.push(id);
	}
	expect(kept).toEqual(contracts.map(({ id }) => id));
	for (const { id, root, sources, run } of contracts) {
		const last = join(root, sources.at(-1) ?? "");
		writeFileSync(last, "changed");
		expect((await run())?.text, id).not.toContain(reused);
		expect((await run())?.text, id).toContain(reused);
	}
	const shared: Record<string, readonly string[]> = {
		"formal/products/church-transcribe/harness.ts": ["church-transcribe", "opencua-browser", "openusage", "open-wispr", "OpenX32", "OpenPresenter"],
		"formal/products/bop/lockstep.ts": ["praise-rm", "Chodae-Control", "bop", "bop-gadget-sdk", "agent-memory-platform", "vw"],
	};
	for (const [file, users] of Object.entries(shared)) {
		const [{ central } = { central: "" }] = contracts;
		appendFileSync(join(central, file), "\nexport const edited = true;\n");
		for (const { id, run } of contracts) expect((await run())?.text.includes(reused), `${id} after ${file}`).toBe(!users.includes(id));
	}
});

posixTest("a probe that names an input it did not declare is never reused", async () => {
	const reads = (code: string) => `import { dirname, join, resolve } from "node:path";\nimport { existsSync } from "node:fs";\n${code}\n${realProbe}`;
	const again = async (probe: string) => {
		const s = setup(probe);
		expect((await checked(s))?.status, probe).toBe("passed");
		return (await checked(s, { reuseMs: 60_000 }))?.text.includes("same files");
	};
	for (const code of ['existsSync(join(import.meta.dir, "..", "x"));', 'existsSync("../x");', "existsSync(`../${1}`);", 'existsSync(new URL("../x", import.meta.url));', 'const up = "..";\nexistsSync(resolve(up));', 'const names = ["../x"];\nexistsSync(names[0]);', 'existsSync(join(dirname(import.meta.dir), "x"));']) {
		expect(await again(reads(code)), code).toBe(false);
	}
	for (const code of ['"a".startsWith("..");', 'const stubs = {\n\t"../server/x": "export {};",\n};']) expect(await again(reads(code)), code).toBe(true);
});

posixTest("a file that a shared module reads beside itself is an input too", async () => {
	const s = setup(`import "../shared/table.ts";\n${realProbe}`);
	const data = join(s.central, "formal/products/shared/table.txt");
	s.put(join(s.central, "formal/products/shared/table.ts"), 'import { readFileSync } from "node:fs";\nreadFileSync(`${import.meta.dir}/table.txt`);');
	s.put(data, "one");
	expect((await checked(s))?.status).toBe("passed");
	expect((await checked(s, { reuseMs: 60_000 }))?.text).toContain("same files");
	s.put(data, "two");
	expect((await checked(s, { reuseMs: 60_000 }))?.text).not.toContain("same files");
});

posixTest("isolated evidence fails when the original changes meanwhile, although every step on the copy passed", async () => {
	const s = setup();
	const checker = join(s.home, "checker");
	writeFileSync(checker, "#!/bin/sh\necho 'Model checking completed. No error has been found.'\necho '2 states generated, 2 distinct states found, 0 states left on queue.'\n", { mode: 0o700 });
	const before = process.env.OMO_TLA_BIN;
	process.env.OMO_TLA_BIN = checker;
	const log = console.log;
	const lines: string[] = [];
	console.log = (line: string) => { lines.push(line); };
	const isolate = () => runProduct({ id: "vw", root: s.root, isolate: true, fresh: false }, loadProduct("vw", s.central));
	try {
		await withState(s.state, async () => {
			expect(await isolate()).toBe(0);
			expect(JSON.parse(lines.at(-1) ?? "")).toMatchObject({ status: "passed" });
			for (const [damage, reason] of [["appendFileSync(original, 'edited');", "edited"], ["rmSync(original, { force: true });", "removed"]] as const) {
				s.put(s.source, good);
				s.put(join(s.central, "formal/products/vw/probe.ts"), `import { rmSync } from "node:fs";\nconst original = ${JSON.stringify(s.source)};\n${realProbe}${damage}`);
				lines.length = 0;
				expect(await isolate(), reason).toBe(1);
				const rows = lines.map((line) => JSON.parse(line) as { step?: string; ok?: boolean; status?: string });
				expect(rows.filter(({ ok }) => ok === false).map(({ step }) => step), reason).toEqual(["the product was not changed"]);
				expect(rows.at(-1)?.status, reason).toBe("failed");
			}
		});
	} finally {
		console.log = log;
		if (before === undefined) delete process.env.OMO_TLA_BIN;
		else process.env.OMO_TLA_BIN = before;
	}
});

posixTest("a harness shared between products is an input: changing it ends the reuse", async () => {
	const s = setup(`import "../shared/harness.ts";\n${realProbe}`);
	const harness = join(s.central, "formal/products/shared/harness.ts");
	s.put(harness, 'import {\n\ttype A,\n} from "./deep.ts";\nconst stub = [\n\t`export { a } from "./only-text";`,\n];');
	s.put(join(s.central, "formal/products/shared/deep.ts"), "export {};");
	const again = () => checked(s, { reuseMs: 60_000 });
	expect((await again())?.status).toBe("passed");
	expect((await again())?.text).toContain("same files");
	s.put(join(s.central, "formal/products/shared/deep.ts"), "export const changed = 1;");
	expect((await again())?.text).not.toContain("same files");
	await withState(s.state, async () => {
		expect(await session(s).turn(() => s.put(harness, 'import "./deep.ts";\nexport const edited = 1;'))).toStartWith("unified-TLA [passed] product=vw");
	});
	s.put(harness, 'import "./deep.ts";\nexport const parent = [".."];');
	await again();
	expect((await again())?.text).not.toContain("same files");
	expect(s.runs()).toBe(5);
});

posixTest("a manifest in the product takes precedence, and an unreadable contract is reported", async () => {
	const s = setup();
	s.put(join(s.root, "formal/models.json"), JSON.stringify({ "own.tla.ts": ["own.ts"] }));
	expect(await session(s).turn(() => s.put(s.source, `${good}\n`))).toBe("");
	expect(await session(s).turn(() => s.put(join(s.root, "own.ts"), "x"))).toContain("TLA-ts own.tla.ts [bounded]");
	expect(s.runs()).toBe(0);
	const broken = setup(realProbe, {});
	expect(await session(broken).turn()).toStartWith("unified-TLA [inconclusive] product=vw");
});

test("the product command accepts known ids and its own options only", () => {
	expect(productRequest(["--product", "vw", "--root", "/tmp/copy", "--fresh"])).toEqual({ id: "vw", root: "/tmp/copy", isolate: false, fresh: true });
	expect(productRequest(["--product", "vw", "--isolate"])).toMatchObject({ root: productPath("vw"), isolate: true });
	for (const bad of [["--product"], ["--product", "toString"], ["--product", "vw", "--root"], ["--product", "vw", "sh"], ["--product", "vw", "--isolate", "--root", "/tmp"], ["--product", "vw", "--fresh", "--fresh"]]) {
		expect(() => productRequest(bad), bad.join(" ")).toThrow("Usage");
	}
});
