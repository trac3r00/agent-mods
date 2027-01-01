import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isRecord, readJson, writeJsonAtomic } from "../../shared/data.js";
import { DeliveryError, frozenCheck, localTree } from "./identity.js";
import { jobDirectory, readJob } from "./jobs.js";
function runScenario(cwd, file) {
    return new Promise(resolveRun => {
        const child = execFile(process.execPath, [file], { cwd, timeout: 120_000, maxBuffer: 64 * 1024 }, (error, stdout, stderr) => {
            const checkExit = !error ? 0 : typeof error.code === "number" ? error.code : null;
            const evidence = createHash("sha256").update(stdout).update("\0").update(stderr).digest("hex");
            try {
                const row = JSON.parse(stdout);
                if (isRecord(row) && typeof row.scenario === "string" && /^[a-z0-9][a-z0-9.-]{0,63}$/.test(row.scenario)) {
                    resolveRun({ checkExit, evidence, scenario: row.scenario, passed: !error && row.passed === true });
                    return;
                }
            }
            catch (e) {
                if (!(e instanceof SyntaxError))
                    throw e;
            }
            resolveRun({ checkExit, evidence, passed: false });
        });
        child.stdin?.end();
    });
}
async function collectedTree(dir, job) {
    const folder = join(dir, "result");
    const record = readJson(join(folder, "handoff.json"), null);
    if (!existsSync(join(dir, "released")) || !isRecord(record) || record.id !== job.jobId ||
        record.cwd !== job.remoteDir || record.state !== "ended" || record.exitCode !== 0) {
        throw new DeliveryError("A successful, collected job is required");
    }
    const hashes = readFileSync(join(folder, "SHA256SUMS"), "utf8").split("\n");
    for (const file of ["changes.patch", "untracked.tgz", "tree.sha256"]) {
        const digest = createHash("sha256");
        for await (const chunk of createReadStream(join(folder, file)))
            digest.update(chunk);
        if (!hashes.includes(`${digest.digest("hex")}  ${file}`))
            throw new DeliveryError(`Collected artifact changed: ${file}`);
    }
    const tree = readFileSync(join(folder, "tree.sha256"), "utf8").trim();
    if (tree !== record.result || !/^[a-f0-9]{64}$/.test(tree) || tree === job.input) {
        throw new DeliveryError("Missing or unchanged result tree; no change to accept");
    }
    return tree;
}
export async function decideDelivery(dataDir, cwd, id, action, check, review) {
    const job = readJob(dataDir, id);
    if (job.cwd !== resolve(cwd))
        throw new DeliveryError("Wrong repository for this job");
    if (!job.checkDigest || !job.input)
        throw new DeliveryError("No evaluator frozen at dispatch; this job is collection only");
    const dir = jobDirectory(dataDir, id);
    const file = join(dir, "delivery.json");
    const lock = join(dir, "delivery.lock");
    try {
        writeFileSync(lock, String(process.pid), { flag: "wx", mode: 0o600 });
    }
    catch (error) {
        if (!isRecord(error) || error.code !== "EEXIST")
            throw error;
        throw new DeliveryError(`Another decision is running or interrupted: ${lock}. Confirm its owner stopped before removing the lock.`);
    }
    try {
        const prior = readJson(file, null);
        const binding = { jobId: id, taskId: job.taskId, head: job.head, input: job.input, verifier: job.checkDigest };
        const bound = isRecord(prior) && Object.entries(binding).every(([key, value]) => prior[key] === value);
        if (action === "reopen") {
            if (!bound || prior.state !== "accepted")
                throw new DeliveryError("Only an accepted job can be reopened");
            const reopened = { ...prior, state: "reopened", reopenedAt: Date.now() };
            writeJsonAtomic(file, reopened);
            return reopened;
        }
        if (bound && (prior.state === "reopened" || (prior.state === "accepted" && action === "verify"))) {
            throw new DeliveryError("This decision is recorded; use a new attempt for further work");
        }
        if (action === "verify")
            writeJsonAtomic(file, { ...binding, state: "inconclusive" });
        const result = await collectedTree(dir, job);
        const sameTree = () => localTree(job.cwd) === result;
        if (!sameTree()) {
            if (bound && prior.state === "verified")
                writeJsonAtomic(file, { ...prior, state: "stale" });
            throw new DeliveryError("Local tree differs from the collected result; review it and verify the exact revision");
        }
        if (action === "accept") {
            if (!bound || prior.result !== result || prior.checkExit !== 0 || prior.passed !== true ||
                (prior.state !== "verified" && prior.state !== "accepted"))
                throw new DeliveryError("No matching independent verification");
            if (prior.state === "accepted")
                return prior;
            const accepted = { ...prior, state: "accepted", acceptedAt: Date.now(), ...review };
            writeJsonAtomic(file, accepted);
            return accepted;
        }
        writeJsonAtomic(file, { ...binding, result, state: "inconclusive" });
        if (!check)
            throw new DeliveryError("Supply the original --check FILE");
        const verifier = frozenCheck(job.cwd, check);
        if (verifier.digest !== job.checkDigest)
            throw new DeliveryError("The agreed evaluator changed");
        const report = await runScenario(job.cwd, verifier.path);
        const stable = frozenCheck(job.cwd, check).digest === job.checkDigest && sameTree();
        const state = !stable || !report.scenario || report.checkExit === null ? "inconclusive" : report.passed ? "verified" : "rejected";
        const receipt = { ...binding, result, ...report, state, checkedAt: Date.now() };
        writeJsonAtomic(file, receipt);
        return receipt;
    }
    finally {
        unlinkSync(lock);
    }
}
