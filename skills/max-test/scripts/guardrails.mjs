#!/usr/bin/env node
import { readFileSync } from "node:fs";

class LedgerError extends Error {}

const validId = (id) => typeof id === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(id);
const controls = new Set(["pass", "fail", "unknown"]);
const outcomes = new Set(["caught", "missed", "unknown"]);

function summarize(input, rawFields) {
  const { bugs, replays } = input ?? {};
  if (!Array.isArray(bugs) || !bugs.length || !bugs.every(validId) || new Set(bugs).size !== bugs.length ||
      !Array.isArray(replays) || Object.keys(input).length !== 2) {
    throw new LedgerError("expected a nonempty list of unique bug IDs and a replays array");
  }
  const hits = new Map(bugs.map((bug) => [bug, 0]));
  const played = new Set();
  const guards = new Map();
  let parsedFields = Object.keys(input).length;
  for (const [index, row] of replays.entries()) {
    const { bug, check, before, fixed, neighbor } = row ?? {};
    if (!hits.has(bug) || !validId(check) || !outcomes.has(before) || !controls.has(fixed) ||
        !controls.has(neighbor) || Object.keys(row).length !== 5) {
      throw new LedgerError(`replay ${index + 1}: check bug membership, check ID and all three outcomes`);
    }
    parsedFields += Object.keys(row).length;
    if (!guards.has(check)) guards.set(check, new Map());
    const byBug = guards.get(check);
    if (byBug.has(bug)) throw new LedgerError(`replay ${index + 1}: duplicate bug/check pair`);
    byBug.set(bug, row);
    played.add(bug);
  }
  if (rawFields !== parsedFields) throw new LedgerError("duplicate JSON field");

  const checks = [...guards.keys()].sort().map((check) => {
    const caught = [];
    const blockedBy = [];
    for (const { bug, before, fixed, neighbor } of guards.get(check).values()) {
      if (fixed === "fail" || neighbor === "fail") blockedBy.push(bug);
      if (before === "caught" && fixed === "pass" && neighbor === "pass") caught.push(bug);
    }
    if (blockedBy.length) return { check, caught: [], blockedBy: blockedBy.sort() };
    for (const bug of caught) hits.set(bug, hits.get(bug) + 1);
    return { check, caught, blockedBy };
  });
  const ids = [...hits.keys()].sort();
  const covered = ids.filter((id) => hits.get(id) > 0);
  return {
    total: ids.length,
    percent: Math.floor(10000 * covered.length / ids.length) / 100,
    covered,
    uncovered: ids.filter((id) => hits.get(id) === 0),
    unplayed: ids.filter((id) => !played.has(id)),
    checks: checks.map(({ check, caught, blockedBy }) => ({
      check, caught: caught.length, unique: caught.filter((id) => hits.get(id) === 1).length, blockedBy,
    })),
  };
}

function reportFor(file) {
  if (process.argv.length !== 3) throw new LedgerError("usage: guardrails.mjs <ledger.json|->");
  try {
    const text = readFileSync(file === "-" ? 0 : file, "utf8");
    const input = JSON.parse(text);
    return summarize(input, text.match(/"\s*:/g)?.length ?? 0);
  } catch (error) {
    if (error instanceof SyntaxError) throw new LedgerError("invalid ledger JSON");
    if (error.code) throw new LedgerError(`cannot read ledger (${error.code})`);
    throw error;
  }
}

try {
  const report = reportFor(process.argv[2]);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} catch (error) {
  if (!(error instanceof LedgerError)) throw error;
  process.stderr.write(`guardrails: ${error.message}\n`);
  process.exitCode = 2;
}
