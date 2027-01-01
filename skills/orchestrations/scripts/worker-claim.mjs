import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";

const userClaimsDir = () => join(homedir(), ".omo", "orchestrations", "claims");
function claimPaths(worker) {
  const encoded = encodeURIComponent(worker);
  const unsafe = encoded.length > 240 || encoded.includes("*") || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(encoded);
  const path = join(userClaimsDir(), `@${createHash("sha256").update(worker).digest("hex")}.claim`);
  return unsafe ? [path] : [path, join(userClaimsDir(), `${encoded}.claim`)];
}

function removeIfReleased(path) {
  try {
    rmdirSync(path);
  } catch (error) {
    if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(error.code)) throw error;
  }
}

function readOwner(path) {
  try {
    const [entry] = readdirSync(path);
    if (!entry) return;
    return JSON.parse(readFileSync(join(path, entry), "utf8")) ?? {};
  } catch (error) {
    if (error.code === "ENOENT") return;
    return {};
  }
}

function sameJob(recorded, current) {
  if (!current || typeof recorded !== "string" || typeof current !== "string") return false;
  if (recorded === current) return true;
  if (!isAbsolute(recorded) || !isAbsolute(current)) return false;
  const a = statSync(recorded, { bigint: true, throwIfNoEntry: false });
  const b = statSync(current, { bigint: true, throwIfNoEntry: false });
  return a?.isDirectory() && b?.isDirectory() && a.ino !== 0n && a.dev === b.dev && a.ino === b.ino;
}

export function verifyWorkerClaim(worker, token, job) {
  if (typeof token !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(token)) {
    throw new Error("Invalid worker claim token");
  }
  for (const path of claimPaths(worker)) {
    const file = join(path, token);
    let record;
    try {
      record = JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    if (record?.worker !== worker || !sameJob(record.job, job) || (Object.hasOwn(record, "token") && record.token !== token)) {
      throw new Error(`The worker claim for ${worker} does not belong to ${job}`);
    }
    return file;
  }
}

export function claimWorker(worker, job) {
  const [path, legacy] = claimPaths(worker);
  const owner = legacy && readOwner(legacy);
  if (owner && (!owner.worker || owner.worker === worker)) return { path: legacy, heldBy: owner.job ?? "an unreadable claim" };
  const token = randomUUID();
  mkdirSync(userClaimsDir(), { recursive: true, mode: 0o700 });
  const draft = mkdtempSync(join(userClaimsDir(), ".draft-"));
  try {
    writeFileSync(join(draft, token), `${JSON.stringify({ worker, job, token, claimedAt: new Date().toISOString() })}\n`);
    for (let attempt = 0; attempt < 2; attempt++) {
      removeIfReleased(path);
      try {
        renameSync(draft, path);
        return { path, token };
      } catch (error) {
        // slop-ok: Windows reports EPERM, not ENOTEMPTY, for a rename onto an existing folder
        if (!["ENOTEMPTY", "EEXIST", "EPERM"].includes(error.code)) throw error;
        const held = readOwner(path);
        if (held !== undefined) return { path, heldBy: held.job ?? "an unreadable claim" };
      }
    }
    return { path, heldBy: "a changing claim; retry placement" };
  } finally {
    rmSync(draft, { recursive: true, force: true });
  }
}

export function releaseWorker(worker, token, job) {
  const file = verifyWorkerClaim(worker, token, job);
  if (!file) return;
  try {
    unlinkSync(file);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  removeIfReleased(dirname(file));
}
