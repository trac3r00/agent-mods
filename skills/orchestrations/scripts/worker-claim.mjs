import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const userClaimsDir = () => join(homedir(), ".omo", "orchestrations", "claims");
function claimPath(worker) {
  const encoded = encodeURIComponent(worker);
  const unsafe = encoded.length > 240 || encoded.includes("*") || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(encoded);
  const key = unsafe ? `@${createHash("sha256").update(worker).digest("hex")}` : encoded;
  return join(userClaimsDir(), `${key}.claim`);
}

function removeIfReleased(path) {
  try {
    rmdirSync(path);
  } catch (error) {
    if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(error.code)) throw error;
  }
}

function ownerJob(path) {
  try {
    return JSON.parse(readFileSync(join(path, readdirSync(path)[0]), "utf8")).job;
  } catch {
    return "an unreadable claim";
  }
}

export function claimWorker(worker, job) {
  const path = claimPath(worker);
  const token = randomUUID();
  mkdirSync(userClaimsDir(), { recursive: true, mode: 0o700 });
  const draft = mkdtempSync(join(userClaimsDir(), ".draft-"));
  try {
    writeFileSync(join(draft, token), `${JSON.stringify({ worker, job, claimedAt: new Date().toISOString() })}\n`);
    removeIfReleased(path);
    renameSync(draft, path);
    return { path, token };
  } catch (error) {
    // slop-ok: Windows reports EPERM, not ENOTEMPTY, for a rename onto an existing folder
    if (!["ENOTEMPTY", "EEXIST", "EPERM"].includes(error.code)) throw error;
    return { path, heldBy: ownerJob(path) };
  } finally {
    rmSync(draft, { recursive: true, force: true });
  }
}

export function releaseWorker(worker, token) {
  const path = claimPath(worker);
  try {
    unlinkSync(join(path, token));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  removeIfReleased(path);
}
