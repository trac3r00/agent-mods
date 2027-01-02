import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const CONFIG_FILE = "config-omo-runner.json";

export type Provider = "pve" | "ssh";

export interface RunnerEntry {
	/** Registered hc machine name, also shown in panes and accepted by `--to`. */
	name: string;
	hcVia?: string;
	host?: string;
	ip?: string;
	user?: string;
	/** PVE container id when the runner is a Proxmox CT. */
	vmid?: number;
	cores?: number;
	memGb?: number;
	/** Absolute override for the standalone `~/.local/bin/omo`. */
	omo?: string;
	/** Where repositories are synced to; defaults to ~/src for `user`. */
	srcDir?: string;
	/** SSH alias that relays to a compute-only host; it takes heavy commands, never OmO sessions or repository sync. */
	computeVia?: string;
}

export interface RunnerConfig {
	version: 1;
	provider: Provider;
	/** SSH alias of the Proxmox host (provider pve), used by the setup skill for clone/restore. */
	pveHost?: string;
	/** Backup archive used as the clone template (provider pve). */
	template?: string;
	/** Script that pushes this machine's subscription tokens to every runner; the module never copies tokens itself. */
	tokenBroker?: string;
	runners: RunnerEntry[];
	/** Marks the kinds of work that belong on a runner; shown by `agent-mods runner status` and the skill. */
	heavy: { minMinutes: number; maxParallelLocal: number; workflows: string[] };
}

export const DEFAULT_CONFIG: RunnerConfig = {
	version: 1,
	provider: "pve",
	runners: [],
	heavy: { minMinutes: 20, maxParallelLocal: 3, workflows: ["mass-ulw", "ulw-research", "ulw-loop", "hyperplan"] },
};

export function configPath(dataDir: string, env: NodeJS.ProcessEnv = process.env): string {
	return env.OMO_RUNNER_CONFIG || join(dataDir, CONFIG_FILE);
}

export function readRunnerConfig(path: string): RunnerConfig {
	if (!existsSync(path)) return structuredClone(DEFAULT_CONFIG);
	const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
	return normalize(parsed, path);
}

export const RUNNER_DISABLED = "Runners disabled: no hosts configured. Run `agent-mods runner setup wizard` or use `/skill:orchestrations setup`.";

export function runnerUnavailable(dataDir: string): string | undefined {
	const path = configPath(dataDir);
	try {
		return readRunnerConfig(path).runners.length ? undefined : RUNNER_DISABLED;
	} catch (error) {
		if (!(error instanceof Error)) throw error;
		return `Runners disabled: cannot load ${path}. Check the file with agent-mods runner setup show.`;
	}
}

export function writeRunnerConfig(path: string, config: RunnerConfig): void {
	mkdirSync(dirname(path), { recursive: true });
	const tmp = `${path}.tmp`;
	writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
	renameSync(tmp, path);
}

export function createRunnerConfig(path: string, config: RunnerConfig): boolean {
	const dir = dirname(path);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const scratch = mkdtempSync(join(dir, ".runner-"));
	try {
		const staged = join(scratch, CONFIG_FILE);
		writeRunnerConfig(staged, config);
		linkSync(staged, path);
		return true;
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "EEXIST") return false;
		throw error;
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}

export function normalize(parsed: unknown, source = "config"): RunnerConfig {
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error(`${source}: expected an object`);
	const raw = parsed as Record<string, unknown>;
	const provider = raw.provider === "ssh" ? "ssh" : raw.provider === "pve" || raw.provider === undefined ? "pve" : undefined;
	if (!provider) throw new Error(`${source}: provider must be "pve" or "ssh"`);
	const runners = Array.isArray(raw.runners) ? raw.runners : [];
	const seen = new Set<string>();
	const entries = runners.map((entry, index) => {
		if (typeof entry !== "object" || entry === null) throw new Error(`${source}: runners[${index}] must be an object`);
		const r = entry as Record<string, unknown>;
		if (typeof r.name !== "string" || !/^[A-Za-z0-9._-]+$/.test(r.name)) throw new Error(`${source}: runners[${index}].name must be a short hostname-like string`);
		if (seen.has(r.name)) throw new Error(`${source}: duplicate runner name ${r.name}`);
		seen.add(r.name);
		const out: RunnerEntry = { name: r.name };
		if (r.hcVia !== undefined) {
			if (typeof r.hcVia !== "string" || !/^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(r.hcVia) || r.hcVia === r.name || r.computeVia) {
				throw new Error(`${source}: runners[${index}].hcVia must name a separate hc gateway for an OmO worker`);
			}
			out.hcVia = r.hcVia;
		}
		for (const key of ["host", "ip", "user", "omo", "srcDir", "computeVia"] as const) if (typeof r[key] === "string") out[key] = r[key] as string;
		for (const key of ["vmid", "cores", "memGb"] as const) if (typeof r[key] === "number") out[key] = r[key] as number;
		return out;
	});
	const heavyRaw = typeof raw.heavy === "object" && raw.heavy !== null ? (raw.heavy as Record<string, unknown>) : {};
	const heavy = {
		minMinutes: typeof heavyRaw.minMinutes === "number" ? heavyRaw.minMinutes : DEFAULT_CONFIG.heavy.minMinutes,
		maxParallelLocal: typeof heavyRaw.maxParallelLocal === "number" ? heavyRaw.maxParallelLocal : DEFAULT_CONFIG.heavy.maxParallelLocal,
		workflows: Array.isArray(heavyRaw.workflows) ? heavyRaw.workflows.filter((w): w is string => typeof w === "string") : [...DEFAULT_CONFIG.heavy.workflows],
	};
	return {
		version: 1,
		provider,
		...(typeof raw.pveHost === "string" ? { pveHost: raw.pveHost } : {}),
		...(typeof raw.template === "string" ? { template: raw.template } : {}),
		...(typeof raw.tokenBroker === "string" ? { tokenBroker: raw.tokenBroker } : {}),
		runners: entries,
		heavy,
	};
}

export function assertDispatchable(runner: RunnerEntry): void {
	if (runner.computeVia) throw new Error(`${runner.name} is a compute-only host (via ${runner.computeVia}): OmO sessions and repository sync cannot run there`);
}

export function sshTarget(runner: RunnerEntry): string {
	const host = runner.host ?? runner.ip ?? runner.name;
	return runner.user && !runner.host ? `${runner.user}@${host}` : host;
}

export function remoteHome(runner: RunnerEntry): string {
	return runner.user ? `/home/${runner.user}` : "~";
}

export function remoteOmo(runner: RunnerEntry): string {
	return runner.omo ?? `${remoteHome(runner)}/.local/bin/omo`;
}

export function remoteSrcDir(runner: RunnerEntry): string {
	return runner.srcDir ?? `${remoteHome(runner)}/src`;
}

export function findRunner(config: RunnerConfig, name: string): RunnerEntry {
	const runner = config.runners.find((r) => r.name === name || r.host === name || r.ip === name);
	if (!runner) throw new Error(`no runner named ${name} in ${CONFIG_FILE} (have: ${config.runners.map((r) => r.name).join(", ") || "none"})`);
	return runner;
}

export function userHome(): string {
	return homedir();
}
