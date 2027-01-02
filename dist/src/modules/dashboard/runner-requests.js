import { existsSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { runnerCommand } from "../runner/cli.js";
import { configPath, readRunnerConfig, remoteSrcDir } from "../runner/config.js";
import { readRunnerFrame } from "../runner/handoffs.js";
import { jobDirectory, readJob } from "../runner/jobs.js";
import { jumpToSession, listPanes, openSpace, readSpaces, runOnRunner, sendPrompt, spaceForSession, spacesPath } from "../runner/launch.js";
import { expandSessionPath, probeRunner } from "../runner/remote.js";
import { cachedStatus, writeStatusCache } from "../runner/status-cache.js";
import { runnerHerdr } from "../runner/terminal.js";
import { isPanelMessage, MAX_PANEL_TEXT } from "./panel-input.js";
import { rosterRunners } from "./roster.js";
const sessionOps = ["open", "stop", "pull", "resume", "retry", "log"];
export function parseRunnerRequest(raw) {
    // id alone addresses a runner and doubles as the receipt id. runnerId permits unique receipts.
    const runnerId = raw.runnerId ?? raw.id;
    if (typeof runnerId !== "string" || !/^[\w.-]+:[\w.-]+$/.test(runnerId) || runnerId.length > 200)
        throw new Error("Invalid runner id");
    if (raw.op === "message") {
        if (!isPanelMessage(raw.text))
            throw new Error(`Runner message needs 1 to ${MAX_PANEL_TEXT} characters`);
        return { action: "runner", op: raw.op, runnerId, text: raw.text };
    }
    const op = sessionOps.find(value => value === raw.op);
    if (!op)
        throw new Error("Unsupported runner operation");
    return { action: "runner", op, runnerId };
}
function runnerFor(frame, id) {
    return frame.runners.find(runner => id.startsWith(`${runner.name}:`));
}
function target(frame, id, runner = runnerFor(frame, id)) {
    if (!runner)
        return;
    const status = cachedStatus(frame.cache?.statuses ?? [], runner);
    const session = status?.sessions.find(session => `${runner.name}:${session.id}` === id);
    if (status && session)
        return { runner, status, session };
}
/** Pull needs a known local counterpart, not a guess based only on the repository's basename. */
export function canPullRunner(dataDir, id, localCwd, frame = readRunnerFrame(dataDir)) {
    const found = target(frame, id);
    if (!found || !found.status.up || found.status.error)
        return false;
    if (found.session.cwd.includes("/.omo-jobs/")) {
        if (found.session.live)
            return false;
        try {
            const job = readJob(dataDir, found.session.id);
            return job.cwd === resolve(localCwd) && job.host === found.runner.name && job.remoteDir === found.session.cwd &&
                !existsSync(join(jobDirectory(dataDir, job.jobId), "released"));
        }
        catch {
            return false;
        }
    }
    return found.session.cwd === expandSessionPath(`${remoteSrcDir(found.runner)}/${basename(localCwd)}`, found.session);
}
export function runnerRoster(watch, dataDir, cwd, now) {
    const frame = readRunnerFrame(dataDir);
    return {
        runners: rosterRunners(watch.rows(now, frame)).map((row) => ({ ...row, canPull: canPullRunner(dataDir, row.id, cwd, frame) })),
        runnerHosts: watch.hosts(now, frame),
    };
}
async function refreshRunner(runner, deps) {
    const observed = await probeRunner(runner, deps.exec, deps.now);
    const [status] = writeStatusCache(deps.dataDir, [observed], (deps.now ?? Date.now)());
    if (!status)
        throw new Error("Runner host is unavailable");
    if (!status.up || status.error)
        throw new Error(status.error || "Runner host is unreachable");
    return status;
}
export async function applyRunnerRequest(request, deps) {
    if (request.op === "stop")
        throw new Error("Runner stop is unsupported: the runner module exposes no stop operation");
    const frame = readRunnerFrame(deps.dataDir);
    const configured = runnerFor(frame, request.runnerId);
    const found = target(frame, request.runnerId, configured);
    const spaces = spacesPath(deps.dataDir);
    const records = readSpaces(spaces);
    const jobSpace = records.findLast(s => s.jobId && `${s.runner}:${s.jobId}` === request.runnerId);
    if (jobSpace?.jobId) {
        const id = jobSpace.jobId;
        const released = existsSync(join(jobDirectory(deps.dataDir, id), "released"));
        if (request.op === "retry") {
            if (!released)
                throw new Error("Collect and release the previous job before retry");
            if (!jobSpace.prompt)
                throw new Error("Use runner resume with the collected transcript");
            const job = readJob(deps.dataDir, id);
            const runner = readRunnerConfig(configPath(deps.dataDir)).runners.find(r => r.name === job.host);
            if (!runner || job.cwd !== resolve(deps.cwd))
                throw new Error("Retry needs the original runner and repository");
            await runOnRunner({ runner, repo: job.cwd, prompt: jobSpace.prompt, retryOf: job.jobId, exec: deps.exec, run: deps.run, spaces });
            return;
        }
        if (request.op === "log" && released)
            return;
        if (request.op === "resume" || (request.op === "message" && jobSpace.prompt))
            throw new Error("A one-shot job cannot accept input or resume in place");
    }
    const refresh = request.op === "log" || request.op === "retry";
    if (!found && refresh) {
        const runner = configured;
        const space = runner && records.findLast(space => space.runner === runner.name && `${runner.name}:${space.jobId ?? space.sessionId ?? basename(space.remoteDir)}` === request.runnerId);
        if (!runner || !space)
            throw new Error("Runner handoff is not available");
        const status = await refreshRunner(runner, deps);
        if (request.op === "log")
            return;
        const handoff = status.handoffs?.find((item) => item.id === space.handoffId);
        if (handoff?.state === "running" && handoff.alive)
            throw new Error("Runner handoff is still running");
        if (!space.remote)
            throw new Error("This older handoff has no saved launch command; resume its session from the runner switcher");
        const launched = await openSpace({ runner, cwd: deps.cwd, label: `${runner.name}: ${basename(space.remoteDir)} (retry)`, remote: space.remote,
            remoteDir: space.remoteDir, spaces, ...(space.sessionId ? { sessionId: space.sessionId } : {}),
            ...(space.prompt ? { prompt: space.prompt } : {}), ...(deps.run ? { run: deps.run } : {}) });
        if (space.prompt)
            await sendPrompt(launched.paneId, space.prompt, deps.run);
        return;
    }
    if (!found)
        throw new Error("Runner session is not available in the status cache");
    const { runner, status } = found;
    let { session } = found;
    if (refresh) {
        const updated = await refreshRunner(runner, deps);
        const current = updated.sessions.find(item => item.id === session.id);
        if (!current)
            throw new Error("Runner session is no longer available");
        session = current;
    }
    else if (!status.up || status.error)
        throw new Error(status.error || "Runner host is unreachable");
    switch (request.op) {
        case "log": return;
        case "open":
        case "resume":
        case "retry":
            if (request.op === "resume" && session.live)
                throw new Error("Runner session is already running; use open");
            if (request.op === "retry" && session.live)
                throw new Error("Runner session is still running; retry after it exits");
            await jumpToSession({ runner, session, localCwd: deps.cwd, run: deps.run, spaces, restart: request.op === "retry" });
            return;
        case "message": {
            if (!session.live)
                throw new Error("Runner session is not running");
            const run = deps.run ?? runnerHerdr;
            const space = spaceForSession(records, await listPanes(run), runner, session);
            if (!space)
                throw new Error("Runner session has no attached Herdr view; open it first");
            await sendPrompt(space.paneId, request.text, run);
            return;
        }
        case "pull": {
            if (!canPullRunner(deps.dataDir, request.runnerId, deps.cwd))
                throw new Error("Runner pull needs this session's known local repository counterpart; use agent-mods runner pull <repo> --to <host>");
            let detail = "";
            const code = await runnerCommand(["pull", deps.cwd, "--to", runner.name, ...(session.cwd.includes("/.omo-jobs/") ? ["--job", session.id] : [])], {
                dataDir: deps.dataDir,
                ...(deps.exec ? { exec: deps.exec } : {}),
                out: (text) => { detail = text; },
            });
            if (code !== 0)
                throw new Error(detail || "Runner pull failed");
            return;
        }
    }
}
