import { mkdirSync, watch, writeFileSync } from "node:fs";
import { availableParallelism, loadavg } from "node:os";
import { isAbsolute, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { safeInterval } from "../../shared/timers.js";
import { bestEffort } from "./formal-process.js";
import { tools } from "./formal-tools.js";
/** Shared by every checkout and session on this host. Holds a lock file and bounded verdicts, never sources. */
export function formalStateDir(env = process.env) {
    const dir = env.OMO_TLA_STATE_DIR;
    if (dir && !isAbsolute(dir))
        throw new Error("OMO_TLA_STATE_DIR must be an absolute path");
    return dir || join(tools, "unified-tla", "state");
}
/** A collected connection would close and free the lock while its check still runs. */
const open = new Set();
const loadPerCore = () => (loadavg()[0] ?? 0) / availableParallelism();
/**
 * One costly check per host. The lock is an open SQLite transaction, so the system releases it
 * when its holder dies: there is no daemon, heartbeat, pid file or stale lock to clean.
 */
export class HostSlot {
    held;
    options;
    dir;
    constructor(options = {}) {
        this.options = options;
        this.dir = options.dir ?? formalStateDir();
    }
    /** Resolves to the reason for deferring, or undefined once held. Repeated calls keep the same slot. */
    async acquire() {
        const { waitMs = 0, maxLoad, signal, load = loadPerCore } = this.options;
        if (this.held)
            return undefined;
        if (maxLoad !== undefined && load() > maxLoad)
            return "this host is busy";
        mkdirSync(this.dir, { recursive: true, mode: 0o700 });
        if (this.attempt())
            return undefined;
        if (waitMs > 0 && await this.wait(waitMs, signal))
            return undefined;
        return signal?.aborted ? "cancelled while waiting" : "another check is running on this host";
    }
    release() {
        if (!this.held)
            return;
        this.held.close();
        open.delete(this.held);
        this.held = undefined;
        bestEffort(() => writeFileSync(join(this.dir, "released"), ""));
    }
    attempt() {
        const db = new DatabaseSync(join(this.dir, "slot.sqlite"), { timeout: 0 });
        try {
            db.exec("BEGIN IMMEDIATE");
            this.held = db;
            open.add(db);
            return true;
        }
        catch (error) {
            db.close();
            if (error.errcode === 5)
                return false;
            throw error;
        }
    }
    /**
     * Wakes on the holder's release. A watcher reports nothing until the system has started it, so this touches a file
     * until the first event arrives and tries again then: a release before that moment is not lost.
     */
    wait(waitMs, signal) {
        return new Promise((done, fail) => {
            let settled = false;
            let watching = false;
            const settle = (finish) => {
                settled = true;
                clearTimeout(timer);
                clearInterval(starting);
                watcher.close();
                signal?.removeEventListener("abort", stop);
                finish();
            };
            const retry = (last) => {
                if (settled)
                    return;
                try {
                    const won = !signal?.aborted && this.attempt();
                    if (won || last)
                        settle(() => done(won));
                }
                catch (error) {
                    settle(() => fail(error));
                }
            };
            const stop = () => settle(() => done(false));
            const watcher = watch(this.dir, (_event, file) => {
                const first = !watching;
                watching = true;
                clearInterval(starting);
                if (first || file === "released")
                    retry(false);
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
