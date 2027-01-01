import { mkdirSync, watch, writeFileSync } from "node:fs";
import { availableParallelism, loadavg } from "node:os";
import { isAbsolute, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { safeInterval } from "../../shared/timers.ts";
import { bestEffort } from "./formal-process.ts";
import { tools } from "./formal-tools.ts";

/** Shared by every checkout and session on this host. Holds a lock file and bounded verdicts, never sources. */
export function formalStateDir(env: NodeJS.ProcessEnv = process.env): string {
	const dir = env.OMO_TLA_STATE_DIR;
	if (dir && !isAbsolute(dir)) throw new Error("OMO_TLA_STATE_DIR must be an absolute path");
	return dir || join(tools, "unified-tla", "state");
}

export interface SlotOptions {
	readonly dir?: string;
	/** How long to wait for another holder; 0 defers at once. */
	readonly waitMs?: number;
	/** Defer when the one-minute load per core is above this. */
	readonly maxLoad?: number;
	readonly signal?: AbortSignal;
	readonly load?: () => number;
}

/** A collected connection would close and free the lock while its check still runs. */
const open = new Set<DatabaseSync>();

const loadPerCore = () => (loadavg()[0] ?? 0) / availableParallelism();

/**
 * One costly check per host. The lock is an open SQLite transaction, so the system releases it
 * when its holder dies: there is no daemon, heartbeat, pid file or stale lock to clean.
 */
export class HostSlot {
	private held: DatabaseSync | undefined;
	private readonly options: SlotOptions;
	private readonly dir: string;

	constructor(options: SlotOptions = {}) {
		this.options = options;
		this.dir = options.dir ?? formalStateDir();
	}

	/** Resolves to the reason for deferring, or undefined once held. Repeated calls keep the same slot. */
	async acquire(): Promise<string | undefined> {
		const { waitMs = 0, maxLoad, signal, load = loadPerCore } = this.options;
		if (this.held) return undefined;
		if (maxLoad !== undefined && load() > maxLoad) return "this host is busy";
		mkdirSync(this.dir, { recursive: true, mode: 0o700 });
		if (this.attempt()) return undefined;
		if (waitMs > 0 && await this.wait(waitMs, signal)) return undefined;
		return signal?.aborted ? "cancelled while waiting" : "another check is running on this host";
	}

	release(): void {
		if (!this.held) return;
		this.held.close();
		open.delete(this.held);
		this.held = undefined;
		bestEffort(() => writeFileSync(join(this.dir, "released"), ""));
	}

	private attempt(): boolean {
		const db = new DatabaseSync(join(this.dir, "slot.sqlite"), { timeout: 0 });
		try {
			db.exec("BEGIN IMMEDIATE");
			this.held = db;
			open.add(db);
			return true;
		} catch (error) {
			db.close();
			if ((error as { errcode?: number }).errcode === 5) return false;
			throw error;
		}
	}

	/**
	 * Wakes on the holder's release. A watcher reports nothing until the system has started it, so this touches a file
	 * until the first event arrives and tries again then: a release before that moment is not lost.
	 */
	private wait(waitMs: number, signal?: AbortSignal): Promise<boolean> {
		return new Promise((done, fail) => {
			let settled = false;
			let watching = false;
			const settle = (finish: () => void) => {
				settled = true;
				clearTimeout(timer);
				clearInterval(starting);
				watcher.close();
				signal?.removeEventListener("abort", stop);
				finish();
			};
			const retry = (last: boolean) => {
				if (settled) return;
				try {
					const won = !signal?.aborted && this.attempt();
					if (won || last) settle(() => done(won));
				} catch (error) {
					settle(() => fail(error));
				}
			};
			const stop = () => settle(() => done(false));
			const watcher = watch(this.dir, (_event, file) => {
				const first = !watching;
				watching = true;
				clearInterval(starting);
				if (first || file === "released") retry(false);
			});
			const timer = setTimeout(() => retry(true), waitMs);
			const touch = () => bestEffort(() => writeFileSync(join(this.dir, "waiting"), ""));
			const starting = safeInterval("formal-slot", touch, 50);
			watcher.on("error", (error) => settle(() => fail(error)));
			signal?.addEventListener("abort", stop, { once: true });
			retry(Boolean(signal?.aborted));
		});
	}
}
