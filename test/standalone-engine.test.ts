import { expect, setDefaultTimeout } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { linkHostDeps } from "../scripts/host-deps.mjs";
import { offlineStandaloneRoot } from "../scripts/standalone-engine.ts";
import { engineVersions } from "../src/modules/guard/seams.ts";
import { commandOnPath } from "../src/shared/paths.ts";
import { posixTest } from "./platform.ts";
import { useTempDir } from "./tmp.ts";

setDefaultTimeout(30_000);
const temp = useTempDir("standalone-engine-", { real: true });
const engine = "2026.12.22-7";
const alias = (name: string) => `npm:@code-yeongyu/${name}@${engine}`;
const platform = `@esbuild/${process.platform}-${process.arch}`;
const packages: Record<string, { version: string; dependencies?: Record<string, string>; optionalDependencies?: Record<string, string> }> = {
	"@code-yeongyu/senpi": { version: engine, dependencies: {
		"@earendil-works/pi-agent-core": alias("senpi-agent-core"), "@earendil-works/pi-ai": alias("senpi-ai"), "@earendil-works/pi-tui": alias("senpi-tui"),
		typebox: "1.4.11", "@earendil-works/chord": "0.99.1", "big-sdk": "2.0.0", ranged: "^1.0.0",
	} },
	"@code-yeongyu/senpi-agent-core": { version: engine }, "@code-yeongyu/senpi-ai": { version: engine, dependencies: { typebox: "1.4.11", "absent-sdk": "3.0.0" } },
	"@code-yeongyu/senpi-tui": { version: engine, dependencies: { leaf: "1.0.0" } },
	"@earendil-works/chord": { version: "0.99.1", dependencies: { esbuild: "0.28.2" } },
	esbuild: { version: "0.28.2", optionalDependencies: { [platform]: "0.28.2", "@esbuild/other-cpu": "0.28.2" } },
	[platform]: { version: "0.28.2" }, "@esbuild/other-cpu": { version: "0.28.2" },
	typebox: { version: "1.4.11" }, leaf: { version: "1.0.0" }, "big-sdk": { version: "2.0.0", dependencies: { other: "1.0.0" } },
};
type Cacache = { put(cache: string, key: string, data: Buffer): Promise<unknown> };

async function setup(change: (packed: typeof packages) => void = () => {}) {
	const home = temp();
	const cache = join(home, "npm");
	const npm = commandOnPath("npm");
	if (!npm) throw new Error("npm is needed for its cache reader");
	const cacache = createRequire(realpathSync(npm))("cacache") as Cacache;
	const packed = structuredClone(packages);
	change(packed);
	for (const [name, manifest] of Object.entries(packed)) {
		const dir = join(home, "pack", name);
		mkdirSync(join(dir, "package"), { recursive: true });
		writeFileSync(join(dir, "package/package.json"), JSON.stringify({ name, ...manifest, scripts: { postinstall: "exit 1" } }));
		if (name === "@code-yeongyu/senpi") {
			mkdirSync(join(dir, "package/dist"));
			writeFileSync(join(dir, "package/dist/index.d.ts"), "export {};");
		}
		if (name === platform) {
			mkdirSync(join(dir, "package/bin"));
			writeFileSync(join(dir, "package/bin/esbuild"), "#!/bin/sh\n", { mode: 0o755 });
		}
		const requested = packages[name]?.version ?? manifest.version;
		const url = `https://registry.npmjs.org/${name}/-/${name.split("/").at(-1)}-${requested}.tgz`;
		await cacache.put(join(cache, "_cacache"), `make-fetch-happen:request-cache:${url}`, execFileSync("tar", ["-czf", "-", "-C", dir, "package"]));
	}
	mkdirSync(join(home, "runtime/plugin"), { recursive: true });
	writeFileSync(join(home, "runtime/plugin/marker"), "plugin");
	const host = join(home, ".host");
	const unreachable = "http://127.0.0.1:9";
	const env = { ...process.env, npm_config_cache: cache, npm_config_registry: unreachable };
	const run = (variables: NodeJS.ProcessEnv = env) => offlineStandaloneRoot({ version: "5.1.184", engine, files: join(home, "runtime") }, host, variables);
	return { cache, host, run };
}

posixTest("the engine family comes from the npm cache alone and links like an installed one", async () => {
	const { host, run } = await setup();
	const { root, omitted } = await run();
	const senpi = join(root, "node_modules/@code-yeongyu/senpi");
	expect(engineVersions(senpi)).toEqual({ senpi: engine, omo: "5.1.184" });
	expect(readFileSync(join(root, "plugin/marker"), "utf8")).toBe("plugin");
	expect(linkHostDeps(realpathSync(senpi), host)).toEqual([]);
	expect(existsSync(join(root, "node_modules/leaf/package.json"))).toBe(true);
	expect([...omitted].sort()).toEqual(["absent-sdk@3.0.0", "big-sdk@2.0.0", "ranged@^1.0.0"]);
	expect(existsSync(join(root, "node_modules/big-sdk"))).toBe(false);
	expect(await run()).toEqual({ root, omitted: [] });
});

posixTest("a missing, mislabelled or damaged package stops the setup and leaves nothing behind", async () => {
	const missing = await setup((packed) => { delete packed["@code-yeongyu/senpi-ai"]; delete packed.typebox; });
	await expect(missing.run()).rejects.toThrow(/not in the npm cache: .*senpi-ai@2026\.12\.22-7.*typebox@1\.4\.11|not in the npm cache: .*typebox@1\.4\.11.*senpi-ai/);
	const other = await setup((packed) => { packed.typebox = { version: "1.4.10" }; });
	await expect(other.run()).rejects.toThrow("the cache holds typebox@1.4.10 as typebox@1.4.11");
	const damaged = await setup();
	const files = (dir: string): string[] => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
	for (const file of files(join(damaged.cache, "_cacache/content-v2"))) writeFileSync(file, "damaged");
	await expect(damaged.run()).rejects.toThrow("is damaged");
	for (const { host } of [missing, other, damaged]) {
		expect(readdirSync(host)).toEqual(["standalone"]);
		expect(readdirSync(join(host, "standalone"))).toEqual([]);
	}
});

posixTest("other engines and another run's unfinished one survive a success, a failure and a race", async () => {
	const keep = (host: string) => ["5.1.180/engine", "5.1.184.partial/half", "5.1.190.partial/half"].map((file) => {
		mkdirSync(join(host, "standalone", file, ".."), { recursive: true });
		writeFileSync(join(host, "standalone", file), file);
		return join(host, "standalone", file);
	});
	const failing = await setup((packed) => { delete packed.typebox; });
	const kept = keep(failing.host);
	await expect(failing.run()).rejects.toThrow("typebox@1.4.11");
	for (const file of kept) expect(existsSync(file), file).toBe(true);
	const working = await setup();
	const others = keep(working.host);
	const [first, second] = await Promise.all([working.run(), working.run()]);
	expect(first.root).toBe(second.root);
	expect(existsSync(join(first.root, "node_modules/typebox/package.json"))).toBe(true);
	for (const file of others) expect(existsSync(file), file).toBe(true);
	expect(readdirSync(working.host)).toEqual(["standalone"]);
});

posixTest("an engine without what .host links to is refused before anything is linked", async () => {
	const incomplete = await setup((packed) => { delete packed["@code-yeongyu/senpi"]?.dependencies?.["@earendil-works/pi-tui"]; });
	await expect(incomplete.run()).rejects.toThrow("the cached engine is incomplete: @earendil-works/pi-tui/package.json");
	expect(readdirSync(join(incomplete.host, "standalone"))).toEqual([]);
});

const modules = (root: string, ...names: string[]) => names.map((name) => join(root, "node_modules", name));
const contents = (dir: string) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
	.map((entry) => join(entry.parentPath, entry.name)).sort().map((file) => [file, statSync(file).ino, readFileSync(file, "utf8")]);

posixTest("what the engine loads at run time is required down to this platform's binary", async () => {
	const { run } = await setup();
	const { root, omitted } = await run();
	for (const path of modules(root, "@earendil-works/chord", "esbuild", platform)) expect(existsSync(join(path, "package.json")), path).toBe(true);
	expect(statSync(join(root, "node_modules", platform, "bin/esbuild")).mode & 0o111).not.toBe(0);
	expect(existsSync(join(root, "node_modules/@esbuild/other-cpu"))).toBe(false);
	expect(omitted.some((name) => /chord|esbuild/.test(name))).toBe(false);
	for (const name of ["@earendil-works/chord", "esbuild", platform]) {
		const without = await setup((packed) => { delete packed[name]; });
		await expect(without.run(), name).rejects.toThrow(`not in the npm cache: ${name}@`);
		expect(readdirSync(join(without.host, "standalone"))).toEqual([]);
	}
});

posixTest("an incomplete kept engine is completed in place, and a complete one needs no cache at all", async () => {
	const { host, run } = await setup();
	const { root } = await run();
	for (const path of modules(root, "@earendil-works/chord", "esbuild", platform)) rmSync(path, { recursive: true });
	const [typebox = "", engineDir = "", tui = ""] = modules(root, "typebox", "@code-yeongyu/senpi", "@earendil-works/pi-tui");
	writeFileSync(join(engineDir, "local-note"), "kept");
	const kept = contents(engineDir);
	writeFileSync(join(typebox, "package.json"), "{");
	writeFileSync(join(tui, "package.json"), JSON.stringify({ name: "@code-yeongyu/senpi-tui", version: "2026.1.1-1" }));
	expect((await run()).root).toBe(root);
	for (const path of modules(root, "@earendil-works/chord", "esbuild", platform)) expect(existsSync(join(path, "package.json")), path).toBe(true);
	expect(JSON.parse(readFileSync(join(typebox, "package.json"), "utf8")).version).toBe("1.4.11");
	expect(JSON.parse(readFileSync(join(tui, "package.json"), "utf8")).version).toBe(engine);
	expect(contents(engineDir)).toEqual(kept);
	expect(readdirSync(host)).toEqual(["standalone"]);
	const whole = contents(root);
	expect((await run({ ...process.env, PATH: "/nonexistent" })).root).toBe(root);
	expect(contents(root)).toEqual(whole);
});

posixTest("a repair that the cache cannot finish changes nothing in the kept engine", async () => {
	const { cache, host, run } = await setup();
	const { root } = await run();
	rmSync(join(root, "node_modules/@earendil-works/chord"), { recursive: true });
	writeFileSync(join(root, "node_modules/typebox/package.json"), "{");
	const before = contents(root);
	const cacache = createRequire(realpathSync(commandOnPath("npm") ?? ""))("cacache") as { rm: { entry(cache: string, key: string): Promise<unknown> } };
	await cacache.rm.entry(join(cache, "_cacache"), "make-fetch-happen:request-cache:https://registry.npmjs.org/esbuild/-/esbuild-0.28.2.tgz");
	await expect(run()).rejects.toThrow("not in the npm cache: esbuild@0.28.2");
	expect(contents(root)).toEqual(before);
	expect(readdirSync(host)).toEqual(["standalone"]);
});

posixTest("two repairs at once both end with the complete engine", async () => {
	const { host, run } = await setup();
	const { root } = await run();
	for (const path of modules(root, "@earendil-works/chord", "esbuild", platform, "typebox")) rmSync(path, { recursive: true });
	expect((await Promise.all([run(), run()])).map((result) => result.root)).toEqual([root, root]);
	for (const path of modules(root, "@earendil-works/chord", "esbuild", platform, "typebox")) expect(existsSync(join(path, "package.json")), path).toBe(true);
	expect(readdirSync(host)).toEqual(["standalone"]);
});

posixTest("a repair that stops halfway puts back every part it had replaced", async () => {
	const { host, run } = await setup();
	const { root } = await run();
	rmSync(join(root, "node_modules/@earendil-works/chord"), { recursive: true });
	rmSync(join(root, "node_modules/@esbuild"), { recursive: true });
	writeFileSync(join(root, "node_modules/@esbuild"), "in the way");
	const typebox = join(root, "node_modules/typebox");
	writeFileSync(join(typebox, "package.json"), "{");
	writeFileSync(join(typebox, "local-note"), "kept");
	const before = contents(typebox);
	await expect(run()).rejects.toThrow("@esbuild");
	expect(contents(typebox)).toEqual(before);
	expect(readdirSync(host)).toEqual(["standalone"]);
	rmSync(join(root, "node_modules/@esbuild"));
	expect((await run()).root).toBe(root);
	expect(JSON.parse(readFileSync(join(typebox, "package.json"), "utf8")).version).toBe("1.4.11");
});
