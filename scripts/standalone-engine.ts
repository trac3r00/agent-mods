import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
import { readJson } from "../src/shared/data.ts";
import { commandOnPath, resolveOmoHome, standaloneInstall } from "../src/shared/paths.ts";
import { npmCommand } from "../src/shared/shell.ts";
import { HOST_DEPS } from "./host-deps.mjs";
import { compareVersions, newestVersion } from "./omo-versions.mjs";

const ENGINE = "@code-yeongyu/senpi";

export interface StandaloneRelease { readonly version: string; readonly engine: string; readonly files: string }

export function parseOmoVersion(text: string): { version: string; engine: string } | undefined {
	const match = /^omo (\S+) \(engine: senpi ([^;)\s]+)/m.exec(text);
	return match?.[1] && match[2] ? { version: match[1], engine: match[2] } : undefined;
}

/** The standalone OmO this computer runs; undefined when `omo` is an npm or Bun package. */
export function standaloneRelease(): StandaloneRelease | undefined {
	const install = standaloneInstall();
	if (!install) return undefined;
	const text = execFileSync(install.command, ["--version"], { encoding: "utf8", timeout: 30_000 });
	const found = parseOmoVersion(text);
	if (!found) throw new Error(`${install.command} --version did not name its engine: ${text.trim()}`);
	return { ...found, files: join(resolveOmoHome(), "binary-runtime", found.version) };
}

/** Says so when the tests ran on another engine than the one `omo` starts. */
export function linkedEngineNote(linked: string, running: () => StandaloneRelease | undefined = standaloneRelease): string | undefined {
	try {
		const { version } = JSON.parse(readFileSync(join(linked, "package.json"), "utf8")) as { version?: string };
		const release = running();
		return release && release.engine !== version ? `tested on engine ${version}, but omo ${release.version} runs ${release.engine}; run npm run link-host` : undefined;
	} catch (error) {
		return `could not compare the tested engine with the one omo runs: ${error instanceof Error ? error.message : String(error)}`;
	}
}

/** Which build a compat run checks: the standalone one when it is asked for, or when npm has nothing newer. */
export function chooseCandidate(target: string, distTags: Readonly<Record<string, string>>, standalone?: StandaloneRelease): { version: string; standalone?: StandaloneRelease } {
	const newest = newestVersion(distTags);
	const version = target !== "latest" ? target : standalone && (!newest || compareVersions(standalone.version, newest) >= 0) ? standalone.version : newest;
	if (!version) throw new Error("omo-ai has no dist-tags");
	return standalone?.version === version ? { version, standalone } : { version };
}

/**
 * A standalone OmO has no engine package on disk and may never reach npm as omo-ai, but its engine does. This fills
 * `folder` like an omo-ai package of that release and returns the engine folder. No package scripts run.
 */
export function installStandaloneEngine(release: StandaloneRelease, folder: string, env: NodeJS.ProcessEnv = process.env): string {
	mkdirSync(folder, { recursive: true });
	const omoRoot = realpathSync(folder);
	writeFileSync(join(omoRoot, "package.json"), `${JSON.stringify({ name: "omo-ai", version: release.version, private: true })}\n`);
	const [npm, ...args] = npmCommand(["i", "--prefix", omoRoot, `${ENGINE}@${release.engine}`, "--save-exact", "--ignore-scripts", "--omit=optional", "--no-audit", "--no-fund"]);
	execFileSync(npm, args, { cwd: omoRoot, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
	cpSync(join(release.files, "plugin"), join(omoRoot, "plugin"), { recursive: true });
	return join(omoRoot, "node_modules", ...ENGINE.split("/"));
}

/** The engine kept under .host/standalone, a folder only this function writes; downloads of other releases are removed. */
export function cachedStandaloneRoot(release: StandaloneRelease, hostDir: string, install: typeof installStandaloneEngine = installStandaloneEngine): string {
	const cache = join(hostDir, "standalone");
	const folder = join(cache, release.version);
	const omoRoot = join("node_modules", "omo-ai");
	if (!existsSync(folder)) {
		const partial = `${folder}.partial`;
		rmSync(partial, { recursive: true, force: true });
		install(release, join(partial, omoRoot));
		renameSync(partial, folder);
	}
	for (const name of readdirSync(cache)) if (name !== release.version) rmSync(join(cache, name), { recursive: true, force: true });
	return join(folder, omoRoot);
}

type Manifest = { name?: string; version?: string; dependencies?: Record<string, string>; optionalDependencies?: Record<string, string> };
interface NpmModules {
	readonly cacache: { get(cache: string, key: string): Promise<{ data: Buffer }> };
	readonly tar: {
		t(options: { file: string; sync: true; onReadEntry: (entry: { path: string; on(event: "data", listener: (chunk: Buffer) => void): void }) => void }): void;
		x(options: { file: string; cwd: string; strip: number; sync: true; preservePaths: false }): void;
	};
}

/** npm's own cache reader and unpacker, so nothing has to be installed to read what npm already downloaded. */
function npmModules(env: NodeJS.ProcessEnv): NpmModules {
	const npm = commandOnPath("npm", env);
	if (!npm) throw new Error("npm is not on PATH; its bundled cache reader is needed");
	const shipped = join(dirname(npm), "node_modules", "npm", "bin", "npm-cli.js");
	const require = createRequire(existsSync(shipped) ? shipped : realpathSync(npm));
	return { cacache: require("cacache") as NpmModules["cacache"], tar: require("tar") as NpmModules["tar"] };
}

function cacheDirectory(env: NodeJS.ProcessEnv): string {
	const [npm, ...args] = npmCommand(["config", "get", "cache"], process.platform, env);
	return join(execFileSync(npm, args, { env, encoding: "utf8", timeout: 30_000 }).trim(), "_cacache");
}

/** The registry package behind a dependency: aliases such as `npm:@code-yeongyu/senpi-ai@1.2.3` name another one. Exact versions only. */
function exactPackage(name: string, spec: string): { name: string; version: string } | undefined {
	const alias = /^npm:(@?[^@]+)@(.+)$/.exec(spec);
	const found = { name: alias?.[1] ?? name, version: alias?.[2] ?? spec };
	return /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(found.version) ? found : undefined;
}

interface Need { readonly name: string; readonly spec: string; readonly required: boolean }

/**
 * What a package asks for. The engine loads its own family, typebox and chord when it starts, and those outside packages
 * bring everything below them, including the build for this platform. The engine's other dependencies are optional here.
 */
function needsOf(source: { name: string }, manifest: Manifest): Need[] {
	const family = source.name.startsWith("@code-yeongyu/");
	const build = `${process.platform}-${process.arch}`;
	const native = family ? [] : Object.entries(manifest.optionalDependencies ?? {}).filter(([name]) => name.endsWith(build));
	return [...Object.entries(manifest.dependencies ?? {}), ...native].map(([name, spec]) => ({
		name, spec, required: !family || name === "typebox" || name.startsWith("@earendil-works/") || Boolean(exactPackage(name, spec)?.name.startsWith("@code-yeongyu/")),
	}));
}

/** The copy of `name` that code in `from` loads, no higher than `top`. */
function installedCopy(from: string, name: string, top: string): string | undefined {
	for (let dir = from; ; dir = dirname(dir)) {
		const copy = join(dir, "node_modules", name);
		if (existsSync(copy)) return copy;
		if (dir === top || dirname(dir) === dir) return undefined;
	}
}

/** Parts of a kept engine that are absent, unreadable or another version, relative to its root. */
function brokenParts(root: string, release: StandaloneRelease): string[] {
	const broken = ["package.json", "plugin"].filter((part) => !existsSync(join(root, part)));
	const seen = new Set<string>();
	const visit = (from: string, { name, spec }: Need) => {
		const source = exactPackage(name, spec);
		const copy = installedCopy(from, name, root);
		if (copy && seen.has(copy)) return;
		if (copy) seen.add(copy);
		const manifest = copy ? readJson<Manifest | undefined>(join(copy, "package.json"), undefined) : undefined;
		if (!copy || !source || manifest?.name !== source.name || manifest.version !== source.version
			|| (name === ENGINE && !existsSync(join(copy, "dist/index.d.ts")))) {
			broken.push(relative(root, copy ?? join(root, "node_modules", name)));
			return;
		}
		for (const need of needsOf(source, manifest)) if (need.required) visit(copy, need);
	};
	visit(root, { name: ENGINE, spec: release.engine, required: true });
	return [...new Set(broken)];
}

/** Moves the parts that `root` lacks over from `fresh`. A part that is replaced waits in `aside` and returns if anything fails. */
function repairFrom(fresh: string, root: string, release: StandaloneRelease, aside: string): void {
	const replaced: Array<{ target: string; old: string }> = [];
	mkdirSync(aside);
	try {
		for (let parts = brokenParts(root, release); parts.length; parts = brokenParts(root, release)) {
			for (const part of parts) {
				const target = join(root, part);
				if (!existsSync(join(fresh, part))) throw new Error(`the kept engine cannot be completed: ${part}`);
				mkdirSync(dirname(target), { recursive: true });
				if (existsSync(target)) {
					const old = join(aside, String(replaced.length));
					renameSync(target, old);
					replaced.push({ target, old });
				}
				renameSync(join(fresh, part), target);
			}
		}
	} catch (error) {
		if (!brokenParts(root, release).length) return;
		for (const { target, old } of replaced.reverse()) {
			rmSync(target, { recursive: true, force: true });
			renameSync(old, target);
		}
		throw error;
	}
}

/**
 * Fills `folder` like installStandaloneEngine, but only from tarballs npm has already cached: no registry, no install,
 * no package scripts. A required package that is not cached stops it. Of the rest, only cached packages without
 * dependencies are added, so every package present is complete; the returned names are the ones left out.
 */
async function unpackCachedEngine(release: StandaloneRelease, folder: string, env: NodeJS.ProcessEnv): Promise<string[]> {
	const { cacache, tar } = npmModules(env);
	const cache = cacheDirectory(env);
	mkdirSync(folder, { recursive: true });
	const omoRoot = realpathSync(folder);
	const modules = join(omoRoot, "node_modules");
	const tarball = join(omoRoot, "package.tgz");
	const omitted = new Map<string, string>();
	const missing: string[] = [];
	const placed = new Map<string, string>();
	const queue: Need[] = [{ name: ENGINE, spec: release.engine, required: true }];
	for (let next = queue.shift(); next; next = queue.shift()) {
		const { name, spec, required } = next;
		const source = exactPackage(name, spec);
		const known = placed.get(name);
		if (known !== undefined && known !== spec) throw new Error(`${name} is needed as ${known} and ${spec}`);
		if (known !== undefined && !(required && omitted.has(name))) continue;
		placed.set(name, spec);
		omitted.delete(name);
		const leaveOut = (label: string) => {
			if (required) missing.push(label);
			else omitted.set(name, label);
		};
		if (!source) {
			leaveOut(`${name}@${spec}`);
			continue;
		}
		const url = `https://registry.npmjs.org/${source.name}/-/${source.name.split("/").at(-1)}-${source.version}.tgz`;
		let data: Buffer;
		try {
			({ data } = await cacache.get(cache, `make-fetch-happen:request-cache:${url}`));
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`the cached ${source.name}@${source.version} is damaged`, { cause: error });
			leaveOut(`${source.name}@${source.version}`);
			continue;
		}
		writeFileSync(tarball, data);
		const chunks: Buffer[] = [];
		tar.t({ file: tarball, sync: true, onReadEntry: (entry) => { if (/^[^/]+\/package\.json$/.test(entry.path)) entry.on("data", (chunk) => chunks.push(chunk)); } });
		const manifest = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Manifest;
		if (manifest.name !== source.name || manifest.version !== source.version) throw new Error(`the cache holds ${manifest.name}@${manifest.version} as ${source.name}@${source.version}`);
		if (!required && Object.keys(manifest.dependencies ?? {}).length) {
			leaveOut(`${source.name}@${source.version}`);
			continue;
		}
		const target = join(modules, ...name.split("/"));
		mkdirSync(target, { recursive: true });
		tar.x({ file: tarball, cwd: target, strip: 1, sync: true, preservePaths: false });
		if (required) queue.push(...needsOf(source, manifest));
	}
	rmSync(tarball, { force: true });
	if (missing.length) throw new Error(`not in the npm cache: ${missing.join(", ")}`);
	const needed = [`${ENGINE}/dist/index.d.ts`, ...HOST_DEPS.map((name) => `${name}/package.json`)];
	const absent = needed.filter((file) => !existsSync(join(modules, file)));
	if (absent.length) throw new Error(`the cached engine is incomplete: ${absent.join(", ")}`);
	writeFileSync(join(omoRoot, "package.json"), `${JSON.stringify({ name: "omo-ai", version: release.version, private: true })}\n`);
	cpSync(join(release.files, "plugin"), join(omoRoot, "plugin"), { recursive: true });
	return [...omitted.values()];
}

/**
 * cachedStandaloneRoot without a network: an engine that is not kept yet comes from the npm cache or not at all. It is
 * prepared in a folder of its own beside the kept ones, so a failure or another run leaves every existing engine alone.
 * A kept engine that lacks something it needs is completed in place, and only once all of it could be prepared.
 */
export async function offlineStandaloneRoot(release: StandaloneRelease, hostDir: string, env: NodeJS.ProcessEnv = process.env): Promise<{ root: string; omitted: readonly string[] }> {
	const folder = join(hostDir, "standalone", release.version);
	const root = join(folder, "node_modules", "omo-ai");
	if (existsSync(root) && !brokenParts(root, release).length) return { root, omitted: [] };
	mkdirSync(dirname(folder), { recursive: true });
	const partial = mkdtempSync(join(hostDir, "offline-"));
	try {
		const fresh = join(partial, "node_modules", "omo-ai");
		const omitted = await unpackCachedEngine(release, fresh, env);
		if (!existsSync(folder)) {
			try {
				renameSync(partial, folder);
				return { root, omitted };
			} catch (error) {
				if (!existsSync(root)) throw error;
			}
		}
		repairFrom(fresh, root, release, join(partial, "replaced"));
		return { root, omitted };
	} finally {
		rmSync(partial, { recursive: true, force: true });
	}
}
