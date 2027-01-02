#!/usr/bin/env node
// Produce a runtime tree from one committed source snapshot, not the developer's build directory.
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(import.meta.dirname, "..");
const runtime = ["package.json", "bun.lock", "agent-mods", "agent-mods.mjs", "agent-mods.cmd", "install.sh", "install.ps1", "LICENSE", "THIRD-PARTY-NOTICES.md", "README.md", "CHANGELOG.md", "bin", "src", "skills", "herdr-app"];
const plugin = [".claude-plugin", "agents", "bin", "hooks", "skills", "src", "install.sh", "uninstall.sh", "package.json", "LICENSE", "README.md"].map(name => `claude/${name}`);
const buildOnly = ["tsconfig.json", "tsconfig.build.json", "scripts"];
const productCli = "scripts/formal-products.ts";
const relativeImport = /(?:^(?:import|export)\b(?:[^"'`;=(]*\bfrom)?\s*|\bimport\s*\(\s*)["'](\.\.?\/[^"']+)["']/gm;

/**
 * What the installed product checks need besides src/: the command their notices name, each listed product that has a
 * contract, and the modules those import. Tests and unfinished products stay out.
 */
export async function productRuntime(source) {
	const list = join(source, "src/modules/intelligence/formal-product-list.ts");
	if (!existsSync(list)) return [];
	const { products } = await import(pathToFileURL(list).href);
	const contracts = Object.keys(products).map((id) => join(source, "formal/products", id)).filter((dir) => existsSync(join(dir, "contract.json")));
	if (!contracts.length) throw new Error("the snapshot lists products but has none of their contracts");
	const files = new Set([join(source, productCli)]);
	for (const dir of contracts) {
		for (const name of ["contract.tla.ts", "probe.ts"]) if (!existsSync(join(dir, name))) throw new Error(`incomplete product contract: ${relative(source, join(dir, name))}`);
		for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
			if (entry.isSymbolicLink()) throw new Error(`unexpected product link: ${entry.name}`);
			if (entry.isFile() && !/\.test\.\w+$/.test(entry.name)) files.add(join(entry.parentPath, entry.name));
		}
	}
	for (const file of files) {
		const path = relative(source, file).split(sep).join("/");
		if (path !== productCli && !/^(?:formal|src)\//.test(path)) throw new Error(`a product check imports a file that is not released: ${path}`);
		if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) throw new Error(`missing from the snapshot: ${path}`);
		if (!/\.[cm]?[jt]s$/.test(path)) continue;
		for (const [, target] of readFileSync(file, "utf8").matchAll(relativeImport)) files.add(resolve(dirname(file), target));
	}
	return [...files].map((file) => relative(source, file)).filter((path) => !path.startsWith(`src${sep}`)).sort();
}

function destination(args) {
	if (args.length !== 1 || !args[0] || args[0].startsWith("-")) throw new TypeError("usage: npm run release:tree -- NEW_DIRECTORY");
	const requested = resolve(args[0]);
	const parent = realpathSync(dirname(requested));
	const output = join(parent, basename(requested));
	if (lstatSync(output, { throwIfNoEntry: false })) throw new Error(`destination already exists: ${output}`);
	if (output.startsWith(root + sep) && !output.startsWith(join(root, ".qa") + sep)) {
		throw new Error("choose a directory outside the checkout or under .qa/");
	}
	return output;
}

function verify(tree) {
	const pkg = JSON.parse(readFileSync(join(tree, "package.json"), "utf8"));
	for (const entry of readdirSync(tree, { recursive: true, withFileTypes: true })) {
		if (entry.isSymbolicLink()) throw new Error(`unexpected release link: ${entry.name}`);
	}
	for (const entry of pkg.pi.extensions) {
		if (!lstatSync(join(tree, entry)).isFile()) throw new Error(`invalid extension: ${entry}`);
	}
	const cli = join(tree, "agent-mods.mjs");
	if (join(tree, pkg.bin["agent-mods"]) !== cli) throw new Error("CLI entry does not match install.sh");
	chmodSync(cli, 0o755);
	chmodSync(join(tree, "agent-mods"), 0o755);
	for (const path of ["claude/bin/adapter", "claude/install.sh", "claude/uninstall.sh"]) chmodSync(join(tree, path), 0o755);
	for (const path of ["claude/.claude-plugin/plugin.json", "claude/hooks/hooks.json", "claude/src/cli.ts"]) {
		if (!lstatSync(join(tree, path)).isFile()) throw new Error(`Missing Claude adapter component: ${path}`);
	}
	const version = execFileSync(process.execPath, [cli, "--version"], { cwd: tree, encoding: "utf8", timeout: 15_000 });
	if (version.trim() !== `agent-mods ${pkg.version}`) throw new Error(`CLI version does not match ${pkg.version}`);
}

async function build(output) {
	const git = (...args) => execFileSync("git", ["--git-dir=.git", "--work-tree=.", ...args], { cwd: root, encoding: "utf8" });
	const revision = git("rev-parse", "--verify", "HEAD^{commit}").trim();
	const scratch = mkdtempSync(join(dirname(output), ".agent-mods-build-"));
	try {
		const source = join(scratch, "source");
		const tree = join(scratch, "tree");
		mkdirSync(source);
		const contracts = git("ls-tree", "--name-only", revision, "formal").trim() ? ["formal"] : [];
		git("archive", "--format=tar", `--output=${join(scratch, "source.tar")}`, revision, "--", ...runtime, ...plugin, ...buildOnly, ...contracts);
		execFileSync("tar", ["-xf", "../source.tar"], { cwd: source });
		const checks = await productRuntime(source);

		// Only the compiler needs these links. They stay outside the deliverable, even on failure.
		for (const name of ["node_modules", ".host"]) symlinkSync(realpathSync(join(root, name)), join(source, name), "junction");
		const [npm, ...args] = process.platform === "win32" ? ["cmd.exe", "/d", "/c", "npm"] : ["npm"];
		execFileSync(npm, [...args, "--offline", "--no-update-notifier", "run", "build"], { cwd: source, stdio: "inherit" });

		mkdirSync(tree);
		for (const name of [...runtime, "claude", "dist"]) renameSync(join(source, name), join(tree, name));
		for (const path of checks) cpSync(join(source, path), join(tree, path));
		verify(tree);
		renameSync(tree, output);
		process.stdout.write(`agent-mods ${revision} -> ${output}\n`);
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}

if (import.meta.main) await build(destination(process.argv.slice(2)));
