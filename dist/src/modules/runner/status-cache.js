import { mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { isRecord, readJson, writeJsonAtomic } from "../../shared/data.js";
import { configPath, readRunnerConfig, remoteHome, remoteOmo, sshTarget } from "./config.js";
import { readSpaces, spacesPath } from "./launch.js";
export function statusCachePath(dataDir) {
    return join(dataDir, "runner", "status.json");
}
export function readStatusCache(dataDir) {
    const raw = readJson(statusCachePath(dataDir), {});
    return typeof raw.at === "number" && Array.isArray(raw.statuses) ? { at: raw.at, statuses: raw.statuses } : undefined;
}
function sameRoute(r, runner) {
    return r.name === runner.name && r.hcVia === runner.hcVia && r.computeVia === runner.computeVia
        && sshTarget(r) === sshTarget(runner) && remoteHome(r) === remoteHome(runner) && remoteOmo(r) === remoteOmo(runner);
}
export function cachedStatus(statuses, runner) {
    return statuses.find(status => sameRoute(status.runner, runner));
}
function reapPublisher(lock) {
    try {
        const [owner] = readdirSync(lock);
        const match = owner && /^(\d+)\.status\.json\.lock-.+$/.exec(owner);
        if (match) {
            try {
                process.kill(Number(match[1]), 0);
                return;
            }
            catch (error) {
                if (!isRecord(error) || error.code !== "ESRCH")
                    return;
            }
            rmSync(join(lock, owner));
        }
        if (!owner || match)
            rmdirSync(lock);
    }
    catch (error) {
        if (!isRecord(error) || !["ENOENT", "ENOTEMPTY", "EEXIST"].includes(String(error.code)))
            throw error;
    }
}
function withPublisherLock(path, commit) {
    mkdirSync(dirname(path), { recursive: true });
    const lock = `${path}.lock`;
    const ticket = mkdtempSync(`${lock}-`);
    try {
        writeFileSync(join(ticket, `${process.pid}.${basename(ticket)}`), "");
        const until = performance.now() + 250;
        for (;;) {
            try {
                renameSync(ticket, lock);
                break;
            }
            catch (error) {
                if (!isRecord(error) || !["EEXIST", "ENOTEMPTY", "EPERM"].includes(String(error.code)) || performance.now() >= until)
                    throw error;
                reapPublisher(lock);
                Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2);
            }
        }
        try {
            return commit();
        }
        finally {
            renameSync(lock, ticket);
        }
    }
    finally {
        rmSync(ticket, { recursive: true, force: true });
    }
}
export function writeStatusCache(dataDir, observations, at = Date.now()) {
    const path = statusCachePath(dataDir);
    return withPublisherLock(path, () => {
        const cache = readStatusCache(dataDir);
        const previous = cache?.statuses ?? [];
        const configured = readRunnerConfig(configPath(dataDir)).runners;
        const active = (status) => configured.some(runner => sameRoute(status.runner, runner));
        let refreshed = false;
        const accepted = observations.filter(status => !configured.length || active(status)).map(status => {
            const prior = cachedStatus(previous, status.runner);
            if (prior && prior.checkedAt > status.checkedAt)
                return prior;
            refreshed = true;
            if (!prior || (status.up && !status.error))
                return status;
            return { ...status, sessions: prior.sessions.map(session => ({ ...session, live: false })) };
        });
        const names = new Set(accepted.map(status => status.runner.name));
        const statuses = [...accepted, ...previous.filter(status => !names.has(status.runner.name) && active(status))];
        const stamp = cache && !refreshed ? cache.at : Math.max(cache?.at ?? at, at);
        writeJsonAtomic(path, { at: stamp, statuses });
        writePanel(dataDir, statuses);
        return accepted;
    });
}
function writePanel(dataDir, statuses) {
    const jobs = readSpaces(spacesPath(dataDir)).flatMap(({ runner, jobId, remoteDir }) => {
        if (!jobId)
            return [];
        const host = statuses.find(s => s.runner.name === runner);
        if (!host)
            return [];
        const session = host.sessions.find(s => s.id === jobId && s.cwd === remoteDir);
        const handoff = host.handoffs?.find(h => h.id === jobId && h.cwd === remoteDir);
        const exitCode = handoff?.exitCode ?? session?.exitCode;
        const state = !host.up ? "offline" : host.error ? "unknown" : handoff?.state === "ended" ? (!Number.isInteger(handoff.exitCode) ? "unknown" : handoff.exitCode === 0 ? "executed" : "failed")
            : handoff ? (handoff.alive ? "running" : "interrupted") : session?.live ? "running" : "unknown";
        return [{ runner, jobId, state, exitCode, checkedAt: host.checkedAt, title: session?.title.slice(0, 160),
                last: session?.last.slice(0, 320), lastAt: session?.lastAt, todo: session?.todo }];
    });
    if (jobs.length)
        writeJsonAtomic(join(dataDir, "runner", "panel.json"), jobs);
}
