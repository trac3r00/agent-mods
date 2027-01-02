import { expect, onTestFinished, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");

function fixture(mode: "stale" | "source-only" | "mismatch") {
	const home = mkdtempSync(join(tmpdir(), "release-tree-"));
	onTestFinished(() => rmSync(home, { recursive: true, force: true }));
	const repo = join(home, "source");
	const output = join(home, "release tree");
	const env = { HOME: home, PATH: process.env.PATH, GIT_MASTER: "1", GIT_CONFIG_NOSYSTEM: "1", npm_config_offline: "true", GOMAXPROCS: "2" };
	const git = (...args: string[]) => execFileSync("git", ["--git-dir=.git", "--work-tree=.", ...args], { cwd: repo, env });
	mkdirSync(repo);
	git("init", "-q");
	const put = (path: string, contents: string) => {
		mkdirSync(dirname(join(repo, path)), { recursive: true });
		writeFileSync(join(repo, path), contents);
	};
	// Compile a tiny package with the real build config, not the entire application a second time in CI.
	put("package.json", JSON.stringify({
		name: "agent-mods", version: "1.2.3", type: "module", scripts: { build: "tsc -p tsconfig.build.json" },
		bin: { "agent-mods": "./agent-mods.mjs" }, pi: { extensions: ["./src/index.ts"] },
	}));
	put("tsconfig.json", JSON.stringify({ compilerOptions: { module: "NodeNext", types: [] } }));
	put("bin/agent-mods.ts", 'import { version } from "../src/index.ts"; console.log("agent-mods", version);');
	put("src/index.ts", `export const version: string = "${mode === "mismatch" ? "0.0.0" : "1.2.3"}";`);
	put("skills/example/SKILL.md", "fixture skill");
	put("herdr-app/layouts/example.json", "{}");
	for (const file of [".claude-plugin/plugin.json", "agents/reviewer.md", "bin/adapter", "hooks/hooks.json", "src/cli.ts", "skills/sample/SKILL.md", "install.sh", "uninstall.sh", "package.json", "LICENSE", "README.md"]) {
		put(`claude/${file}`, file.endsWith(".json") ? "{}" : file);
	}
	put("claude/test/private.ts", "not for release");
	for (const name of ["tsconfig.build.json", "bun.lock", "install.sh", "install.ps1", "agent-mods", "agent-mods.mjs", "agent-mods.cmd"]) copyFileSync(join(root, name), join(repo, name));
	for (const name of ["LICENSE", "THIRD-PARTY-NOTICES.md", "README.md", "CHANGELOG.md"]) put(name, name);
	mkdirSync(join(repo, "scripts"));
	copyFileSync(join(root, "scripts/release-tree.mjs"), join(repo, "scripts/release-tree.mjs"));
	if (mode === "stale") {
		put("dist/bin/agent-mods.js", "throw new Error('stale');");
		put("dist/obsolete", "obsolete");
	}
	git("add", "--", ...readdirSync(repo).filter((name) => name !== ".git"));
	git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "snapshot");
	symlinkSync(join(root, "node_modules"), join(repo, "node_modules"), "junction");
	mkdirSync(join(repo, ".host"));
	const build = () => spawnSync("node", ["scripts/release-tree.mjs", output], { cwd: repo, env, encoding: "utf8", timeout: 25_000 });
	return { home, repo, output, env, git, put, build };
}

test.each(["source-only", "stale"] as const)("the %s snapshot produces a working CLI without local changes or old output", (mode) => {
	const { repo, output, env, git, put, build } = fixture(mode);
	put("src/local.json", "private");
	put("skills/example/.env", "private");
	put("bin/agent-mods.ts", "throw new Error('staged');");
	git("add", "bin/agent-mods.ts");
	put("package.json", "{}");

	const result = build();
	expect(result.status, result.stdout + result.stderr).toBe(0);
	const cli = join(output, "dist/bin/agent-mods.js");
	expect(execFileSync("node", [cli, "--version"], { env, encoding: "utf8" })).toBe("agent-mods 1.2.3\n");
	for (const path of ["src/index.ts", "skills/example/SKILL.md", "herdr-app/layouts/example.json", "install.sh", "install.ps1", "bun.lock", "claude/bin/adapter", "claude/skills/sample/SKILL.md", "claude/hooks/hooks.json"]) {
		expect(readFileSync(join(output, path))).toEqual(readFileSync(join(repo, path)));
	}
	for (const path of [".git", ".host", "node_modules", "scripts", "dist/obsolete", "src/local.json", "dist/src/local.json", "skills/example/.env", "claude/test"]) {
		expect(existsSync(join(output, path)), path).toBe(false);
	}
	if (mode === "stale") expect(readFileSync(join(repo, "dist/bin/agent-mods.js"), "utf8")).toBe("throw new Error('stale');");
	else expect(existsSync(join(repo, "dist"))).toBe(false);
}, 30_000);

test("a mismatched CLI leaves no partial release or scratch tree", () => {
	const { home, output, build } = fixture("mismatch");
	const result = build();
	expect(result.status).toBe(1);
	expect(result.stderr).toContain("CLI version does not match");
	expect(existsSync(output)).toBe(false);
	expect(readdirSync(home).filter((name) => name.startsWith(".agent-mods-build-"))).toEqual([]);
}, 30_000);

test("the builder refuses an output link to the developer checkout", () => {
	const { repo, output, build } = fixture("source-only");
	symlinkSync(repo, output, "junction");
	expect(build().stderr).toContain("destination already exists");
	expect(existsSync(join(output, ".git"))).toBe(true);
}, 30_000);

const list = "src/modules/intelligence/formal-product-list.ts";
function snapshot(files: Record<string, string>) {
	const source = mkdtempSync(join(tmpdir(), "release-products-"));
	onTestFinished(() => rmSync(source, { recursive: true, force: true }));
	const base = {
		"scripts/formal-products.ts": 'import "../src/shared/data.ts";', "scripts/formal.ts": "", "src/shared/data.ts": "",
		"formal/models.json": "{}", "formal/wave2/explore.ts": 'export * from "./load.ts";', "formal/wave2/load.ts": "", "formal/wave2/unused.ts": "",
		"formal/products/vw/contract.json": "{}", "formal/products/vw/contract.tla.ts": "", "formal/products/vw/driver.rs": "", "formal/products/vw/probe.test.ts": "",
		"formal/products/vw/probe.ts": 'import type { A } from "../../wave2/explore.ts";\nconst b = await import("../bop/helper.ts");\nconst stub = [\n\t\'export { a } from "./only-text";\',\n];',
		"formal/products/bop/helper.ts": "", "formal/products/bop/contract.tla.ts": "", "formal/products/unlisted/contract.json": "{}",
	};
	for (const [path, text] of Object.entries({ ...base, ...files })) {
		mkdirSync(dirname(join(source, path)), { recursive: true });
		writeFileSync(join(source, path), text);
	}
	mkdirSync(dirname(join(source, list)), { recursive: true });
	copyFileSync(join(root, list), join(source, list));
	return source;
}
const { productRuntime } = await import(join(root, "scripts/release-tree.mjs")) as { productRuntime: (source: string) => Promise<string[]> };

test("a release carries the product command, finished contracts and what they import, nothing else", async () => {
	expect(await productRuntime(snapshot({}))).toEqual([
		"formal/products/bop/helper.ts", "formal/products/vw/contract.json", "formal/products/vw/contract.tla.ts", "formal/products/vw/driver.rs",
		"formal/products/vw/probe.ts", "formal/wave2/explore.ts", "formal/wave2/load.ts", "scripts/formal-products.ts",
	]);
	for (const [files, reason] of [
		[{ "formal/products/vw/probe.ts": 'import "../../../test/x.ts";', "test/x.ts": "" }, "not released: test/x.ts"],
		[{ "formal/products/vw/probe.ts": 'import "./gone.ts";' }, "missing from the snapshot"],
		[{ "formal/products/bop/contract.json": "{}" }, "incomplete product contract"],
	] as const) await expect(productRuntime(snapshot(files))).rejects.toThrow(reason);
});

test("the released product files run from a tree without the rest of the checkout", async () => {
	const tree = mkdtempSync(join(tmpdir(), "release-run-"));
	onTestFinished(() => rmSync(tree, { recursive: true, force: true }));
	const put = (path: string) => { mkdirSync(dirname(join(tree, path)), { recursive: true }); copyFileSync(join(root, path), join(tree, path)); };
	const shipped = await productRuntime(root);
	for (const path of shipped) put(path);
	put("package.json");
	for (const dir of ["src/modules/intelligence", "src/shared"]) for (const name of readdirSync(join(root, dir))) if (name.endsWith(".ts")) put(join(dir, name));
	const run = (...args: string[]) => spawnSync(process.execPath, ["--no-install", "scripts/formal-products.ts", ...args], { cwd: tree, encoding: "utf8", env: { ...process.env, OMO_TLA_STATE_DIR: join(tree, "state") } });
	const absent = run("--product", "bop", "--root", join(tree, "absent"));
	expect(absent.stdout).toContain("unified-TLA [inconclusive] product=bop\nthe product is not on this host");
	expect(absent.status).toBe(1);
	expect(run("--product", "unknown").status).toBe(2);
	for (const path of shipped.filter((file) => file.endsWith("probe.ts"))) {
		const probe = spawnSync(process.execPath, ["--no-install", path], { cwd: tree, encoding: "utf8" });
		expect(probe.stdout + probe.stderr, path).not.toMatch(/Cannot find module|ENOENT/);
		expect(probe.status, path).not.toBe(0);
	}
});
