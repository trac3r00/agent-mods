import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { claudeDir } from "./claude.ts";
import { errorText, isRecord, parseJson } from "./json.ts";
import { removeMemory } from "./memory.ts";
import { sessionsRoot } from "./omo.ts";
import { removeSettings } from "./settings.ts";
import { removeTransferred } from "./transfer.ts";

export const ROOT = realpathSync(resolve(dirname(fileURLToPath(import.meta.url)), ".."));
export const PLUGIN = "mods@skills-dir";

interface Run {
	ok: boolean;
	output: string;
}

function claude(args: string[], env: NodeJS.ProcessEnv): Run {
	const run = spawnSync("claude", args, { env, encoding: "utf8", shell: process.platform === "win32" });
	return { ok: run.status === 0, output: `${run.stdout ?? ""}${run.stderr ?? ""}${run.error ? errorText(run.error) : ""}`.trim() };
}

export interface Registration {
	loaded: boolean;
	enabled: boolean;
	errors: string[];
}

/** What Claude Code itself reports, not what the link suggests. */
export function registration(env = process.env): Registration {
	const run = claude(["plugin", "list", "--json"], env);
	if (!run.ok) throw new Error(`claude plugin list failed: ${run.output}`);
	const list: unknown = JSON.parse(run.output);
	const plugin = Array.isArray(list) ? list.filter(isRecord).find((entry) => entry.id === PLUGIN) : undefined;
	return { loaded: plugin !== undefined && linkedHere(env), enabled: plugin?.enabled === true, errors: Array.isArray(plugin?.errors) ? plugin.errors.map(String) : [] };
}

function pluginLink(env: NodeJS.ProcessEnv): string {
	return join(claudeDir(env), "skills", "mods");
}

function linkedHere(env: NodeJS.ProcessEnv): boolean {
	const path = pluginLink(env);
	return existsSync(path) && realpathSync(path) === ROOT;
}

/** A link we may replace or remove: one to this project, to another copy of it, or to one that is gone. */
function isOurLink(path: string): boolean {
	if (!lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) return false;
	return !existsSync(path) || isThisProject(path);
}

function isThisProject(folder: string): boolean {
	const manifest = join(folder, "package.json");
	return existsSync(manifest) && parseJson(readFileSync(manifest, "utf8"))?.name === "@agent-mods/claude";
}

function assertFree(path: string, ours: (path: string) => boolean, advice: string): void {
	if (lstatSync(path, { throwIfNoEntry: false }) && !ours(path)) throw new Error(`${path} already exists and is not agent-mods; ${advice}`);
}

export function install(env = process.env): void {
	const link = pluginLink(env);
	assertFree(link, isOurLink, "move it and run this again");
	registration(env);
	mkdirSync(dirname(link), { recursive: true });
	rmSync(link, { force: true });
	symlinkSync(ROOT, link, "junction");
	if (!registration(env).enabled) claude(["plugin", "enable", PLUGIN], env);
	const found = registration(env);
	if (!found.loaded || !found.enabled || found.errors.length) {
		rmSync(link, { force: true });
		throw new Error(`Claude Code did not load the plugin: ${found.errors.join("; ") || (found.loaded ? "it is disabled" : "it was not found; your organization may block plugins from ~/.claude/skills")}`);
	}
}

export interface Removed {
	plugin: boolean;
	purged: { sessions: number; keptSessions: number; memories: number; servers: string[]; ruleFile: boolean } | undefined;
}

function projectDirs(env: NodeJS.ProcessEnv): string[] {
	const root = join(claudeDir(env), "projects");
	return existsSync(root) ? readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => join(root, entry.name)) : [];
}

function purge(env: NodeJS.ProcessEnv): Removed["purged"] {
	let sessions = 0;
	let keptSessions = 0;
	let memories = 0;
	for (const project of projectDirs(env)) {
		for (const file of readdirSync(project).filter((name) => name.endsWith(".jsonl"))) {
			const path = join(project, file);
			if (removeTransferred(path, env)) sessions++;
			else if (isTransferred(path)) keptSessions++;
		}
		if (removeMemory(join(project, "memory"))) memories++;
	}
	return { sessions, keptSessions, memories, ...removeSettings(env) };
}

function isTransferred(path: string): boolean {
	return parseJson(readFileSync(path, "utf8").split("\n", 1)[0] ?? "")?.type === "omo-source";
}

export function uninstall(options: { purge: boolean }, env = process.env): Removed {
	const purged = options.purge ? purge(env) : undefined;
	const link = pluginLink(env);
	const plugin = isOurLink(link);
	if (plugin) rmSync(link);
	return { plugin, purged };
}

export interface Check {
	name: string;
	ok: boolean;
	detail: string;
}

export function status(env = process.env): Check[] {
	const checks: Check[] = [];
	const version = claude(["--version"], env);
	checks.push({ name: "Claude Code", ok: version.ok, detail: version.ok ? version.output : "not found on PATH; see https://code.claude.com/docs/en/setup" });
	if (version.ok) {
		const found = registration(env);
		const ok = found.loaded && found.enabled && found.errors.length === 0;
		const problem = !found.loaded ? "not installed from this folder" : !found.enabled ? "disabled" : found.errors.join("; ");
		checks.push({ name: "Plugin", ok, detail: ok ? `${PLUGIN}, running from ${ROOT}` : `${problem}; run ${join(ROOT, "install.sh")}` });
	}
	const sessions = sessionsRoot(env);
	checks.push({ name: "OMO sessions", ok: readable(sessions), detail: readable(sessions) ? sessions : `${sessions} not found; nothing to transfer on this machine` });
	return checks;
}

function readable(path: string): boolean {
	try {
		accessSync(path, constants.R_OK);
		return true;
	} catch (error) {
		if (isRecord(error) || error instanceof Error) return false;
		throw error;
	}
}
