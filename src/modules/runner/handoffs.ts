import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { readJson } from "../../shared/data.ts";
import { configPath, readRunnerConfig } from "./config.ts";
import { jobDirectory } from "./jobs.ts";
import { listPanes, readSpaces, type HerdrPane, type SpaceRecord, spacesPath } from "./launch.ts";
import { expandSessionPath, probeAll, type RemoteSession, type RunnerStatus, type TodoCount } from "./remote.ts";
import { cachedStatus, readStatusCache, writeStatusCache } from "./status-cache.ts";
export { readStatusCache, statusCachePath, writeStatusCache } from "./status-cache.ts";

/** Work handed off to an omo-runner from this machine (`agent-mods runner run|resume`), as the Agents pane lists it. */
export interface RunnerHandoff {
	runner: string;
	repo: string;
	title: string;
	/** The runner answered the last probe. */
	up: boolean;
	/** An omo process still runs the session on the runner. */
	live: boolean;
	workflow?: string;
	todo?: TodoCount;
	lastAt: number;
	sessionId?: string;
	cwd?: string;
	terminal?: string;
	canResume?: boolean;
	state?: "failed" | "stalled";
	failed?: boolean;
	error?: string;
	logTail?: string;
	lastHeartbeatAt?: number;
}

const HANDOFF_WINDOW_MS = 48 * 3_600_000;
const MAX_HANDOFFS = 6;
const PROBE_EVERY_MS = 30_000;
export const RUNNER_STALE_MS = 3 * 60_000;
const HOST_STALE_MS = 5 * 60_000;

export interface RunnerHost {
	host: string;
	reachable: boolean | null;
	sessions: number | null;
	liveSessions?: number;
	detail?: string;
	computeVia?: string;
}

/** A process's parent: /proc on Linux runners, else ps. 0 when it is gone. */
export function parentPid(pid: number): number {
	try {
		const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
		return Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]) || 0;
	} catch {
		return Number(spawnSync("ps", ["-o", "ppid=", "-p", String(pid)], { encoding: "utf8" }).stdout?.trim()) || 0;
	}
}

/**
 * On a runner, the handoff this OmO runs under: the launcher's shell records its pid in
 * ~/.omo/agent/runner-handoffs/<id>.json (see trackedRemoteCommand), and OmO is a descendant of that shell.
 */
export function ownHandoff(dir = join(homedir(), ".omo", "agent", "runner-handoffs"), pid = process.pid, parentOf = parentPid): string | undefined {
	if (!existsSync(dir)) return undefined;
	const byPid = new Map<number, string>();
	for (const name of readdirSync(dir)) {
		if (!name.endsWith(".json")) continue;
		const record = readJson<Record<string, unknown>>(join(dir, name), {});
		if (record.state === "running" && typeof record.pid === "number" && typeof record.id === "string") byPid.set(record.pid, record.id);
	}
	for (let p = pid, hops = 0; byPid.size && p > 1 && hops < 32; p = parentOf(p), hops++) {
		const id = byPid.get(p);
		if (id) return id;
	}
	return undefined;
}

export function readRunnerFrame(dataDir: string) {
	return { runners: readRunnerConfig(configPath(dataDir)).runners, cache: readStatusCache(dataDir) };
}

export type RunnerFrame = ReturnType<typeof readRunnerFrame>;

/** The newest handoffs of the last two days, each matched to its runner session by id, else by its repository folder. */
export function handoffRows(spaces: readonly SpaceRecord[], statuses: readonly RunnerStatus[], now: number, panes: readonly HerdrPane[] = [], dataDir?: string): RunnerHandoff[] {
	const rows: RunnerHandoff[] = [];
	const seen = new Set<string>();
	for (const space of [...spaces].sort((a, b) => b.openedAt - a.openedAt)) {
		if (now - space.openedAt > HANDOFF_WINDOW_MS || rows.length >= MAX_HANDOFFS) break;
		const status = statuses.find((s) => s.runner.name === space.runner);
		const sessions = status?.sessions ?? [];
		const session: RemoteSession | undefined = space.sessionId
			? sessions.find((s) => s.id === space.sessionId)
			: sessions.filter((s) => s.cwd === expandSessionPath(space.remoteDir, s)).sort((a, b) => b.lastAt - a.lastAt)[0];
		const key = session ? `${space.runner}:${session.id}` : `${space.runner}:${space.remoteDir}`;
		if (seen.has(key)) continue;
		seen.add(key);
		const heartbeat = session?.lastHeartbeatAt ?? status?.checkedAt;
		const receipt = space.jobId && dataDir ? readJson<{ exitCode: number } | undefined>(join(jobDirectory(dataDir, space.jobId), "result", "handoff.json"), undefined) : undefined;
		const handoff = receipt ? { ...receipt, state: "ended", alive: false } : space.handoffId ? status?.handoffs?.find((handoff) => handoff.id === space.handoffId) : undefined;
		const up = status?.up === true && !status.error;
		const ended = handoff?.state === "ended";
		const error = (handoff?.exitCode !== undefined && handoff.exitCode !== 0 ? `Runner exited with code ${handoff.exitCode}` : undefined)
			|| (handoff?.state === "running" && !handoff.alive ? "Runner process disappeared without an exit status" : undefined)
			|| (!ended ? session?.error || (session?.exitCode !== undefined && session.exitCode !== 0 ? `Runner exited with code ${session.exitCode}` : undefined) : undefined);
		// Transcript activity is not a heartbeat: an idle, reachable session is healthy.
		const stalled = up && !ended && !error && heartbeat !== undefined && now - heartbeat > RUNNER_STALE_MS;
		rows.push({
			runner: space.runner,
			repo: basename(space.remoteDir),
			title: session?.title ?? "",
			up,
			live: up && (handoff ? handoff.state === "running" && handoff.alive : session?.live ?? false),
			...(session?.workflow ? { workflow: session.workflow } : {}),
			...(session?.todo ? { todo: session.todo } : {}),
			lastAt: session?.lastAt ?? space.openedAt,
			...(space.jobId || session?.id || space.sessionId ? { sessionId: space.jobId ?? session?.id ?? space.sessionId } : {}),
			cwd: session?.cwd ?? space.remoteDir,
			canResume: !space.jobId && !!session && up && !session.live,
			...(error || stalled ? { state: stalled ? "stalled" : "failed", failed: true, error: error ?? "Runner heartbeat is stale; refresh the log and check the host" }
				: !ended && status?.error ? { error: status.error } : {}),
			...(heartbeat !== undefined ? { lastHeartbeatAt: heartbeat } : {}),
			...(session?.logTail ? { logTail: session.logTail } : {}),
			...(panes.some((pane) => pane.pane_id === space.paneId) ? { terminal: space.paneId } : {}),
		});
	}
	return rows;
}

/**
 * Keeps the handoff rows current for a pane: the probe runs over hc in the background, at most every
 * PROBE_EVERY_MS using the shared status cache, and only while there are handoffs.
 * Dashboard mode includes every configured host, even without handoffs, with a 60-second cache.
 */
export class HandoffWatch {
	private refreshing: Promise<void> | undefined;
	private readonly dataDir: string;
	private readonly probe: (names: readonly string[]) => Promise<RunnerStatus[]>;
	private panes: HerdrPane[] = [];
	private readonly dashboard: boolean;
	private readonly paneList: typeof listPanes;

	constructor(dataDir: string, probe?: (names: readonly string[]) => Promise<RunnerStatus[]>, dashboard = false, paneList = listPanes) {
		this.dataDir = dataDir;
		this.dashboard = dashboard;
		this.paneList = paneList;
		this.probe = probe ?? ((names) => probeAll(readRunnerConfig(configPath(dataDir)).runners.filter((runner) => names.includes(runner.name)), undefined, undefined, configPath(dataDir)));
	}

	rows(now: number, frame?: RunnerFrame): RunnerHandoff[] {
		const spaces = readSpaces(spacesPath(this.dataDir)).filter((space) => now - space.openedAt <= HANDOFF_WINDOW_MS);
		if (spaces.length === 0 && !this.dashboard) return [];
		const cache = frame ? frame.cache : readStatusCache(this.dataDir);
		if (!this.refreshing && (!cache || now - cache.at >= (this.dashboard ? 60_000 : PROBE_EVERY_MS))) {
			const names = this.dashboard ? (frame?.runners ?? readRunnerConfig(configPath(this.dataDir)).runners).map((runner) => runner.name) : [...new Set(spaces.map((space) => space.runner))];
			this.refreshing = this.probe(names)
				.then((statuses) => writeStatusCache(this.dataDir, statuses, now), (error: unknown) => {
					const config = readRunnerConfig(configPath(this.dataDir));
					writeStatusCache(this.dataDir, config.runners.filter((runner) => names.includes(runner.name)).map((runner) => ({
						runner, up: false, error: error instanceof Error ? error.message : String(error),
						sessions: [], checkedAt: now,
					})), now);
				})
				.then(async () => {
					if (this.dashboard && spaces.length > 0) this.panes = await this.paneList();
				})
				.catch(() => { this.panes = []; })
				.finally(() => {
					this.refreshing = undefined;
				});
		}
		return handoffRows(spaces, cache?.statuses ?? [], now, this.panes, this.dataDir);
	}

	hosts(now = Date.now(), frame = readRunnerFrame(this.dataDir)): RunnerHost[] {
		const statuses = frame.cache?.statuses ?? [];
		return frame.runners.map((runner) => {
			const status = cachedStatus(statuses, runner);
			const host = { host: runner.name, ...(runner.computeVia ? { computeVia: runner.computeVia } : {}) };
			if (!status || !Number.isFinite(status.checkedAt) || now - status.checkedAt > HOST_STALE_MS) {
				return { ...host, reachable: null, sessions: null, detail: status ? "Check expired" : "Not checked yet" };
			}
			if (!status.up || status.error || runner.computeVia || !Array.isArray(status.sessions)) {
				return { ...host, reachable: status.up, sessions: null, ...(status.error ? { detail: status.error } : {}) };
			}
			return { ...host, reachable: true, sessions: status.sessions.length, liveSessions: status.sessions.filter(s => s.live).length };
		});
	}

	settled(): Promise<void> {
		return this.refreshing ?? Promise.resolve();
	}
}
