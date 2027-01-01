import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const usage = `Read a JSON array of check records from stdin. No deployment or authorization.
  delivery.mjs prepare TARGET ARTIFACT [EXTRA_CHECK ...]
  delivery.mjs observe TARGET ARTIFACT OPERATION MIN_SECONDS [EXTRA_CHECK ...]`;

/** @param {unknown} value */
function text(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function main() {
  const [phase, target, artifact, ...args] = process.argv.slice(2);
  const observing = phase === "observe";
  const operation = observing ? args.shift() : undefined;
  const seconds = observing ? Number(args.shift()) : 0;
  const required = observing ? ["version", "smoke", "health"] : ["environment", "tests", "journey", "recovery"];
  if (phase === "--help") {
    console.log(usage);
    return 0;
  }
  if ((!observing && phase !== "prepare") || !text(target) || !text(artifact) ||
      (observing && (!text(operation) || !Number.isSafeInteger(seconds) || seconds < 1)) ||
      !args.every(text) || process.stdin.isTTY) {
    console.error(usage);
    return 2;
  }
  let rows;
  try {
    rows = JSON.parse(readFileSync(0, "utf8"));
  } catch {
    console.error("Expected JSON on stdin.");
    return 2;
  }
  const issues = deliveryIssues(rows, new Set([...required, ...args]), { target, artifact, operation, seconds });
  if (!issues) {
    console.error("Expected an array of records with check names.");
    return 2;
  }
  if (issues.length) {
    console.error(issues.join("\n"));
    return 1;
  }
  console.log(`${phase}: records complete; verify the evidence separately. No action authorized.`);
  return 0;
}

/**
 * @param {unknown} rows
 * @param {Set<string>} planned
 * @param {{target: string, artifact: string, operation?: string, seconds: number}} [release]
 */
export function deliveryIssues(rows, planned, release) {
  if (!Array.isArray(rows) || !rows.every(row => row && text(row.check))) return;
  const seen = new Set();
  const issues = [];
  for (const [i, row] of rows.entries()) {
    const mismatch = [];
    if (!planned.has(row.check)) mismatch.push("unplanned");
    if (row.check === "health" && release?.operation &&
        (!Number.isSafeInteger(row.seconds) || row.seconds < release.seconds ||
         !Number.isSafeInteger(row.samples) || row.samples < 1)) mismatch.push("window");
    if (seen.has(row.check)) mismatch.push("duplicate");
    seen.add(row.check);
    if (release && row.target !== release.target) mismatch.push("target");
    if (release && row.artifact !== release.artifact) mismatch.push("artifact");
    if (row.operation !== release?.operation) mismatch.push("operation");
    if (row.result !== "pass") mismatch.push("result");
    if (!text(row.evidence)) mismatch.push("evidence");
    if (mismatch.length) issues.push(`record ${i + 1}: ${mismatch.join(", ")}`);
  }
  for (const check of planned) {
    if (!seen.has(check)) issues.push(`missing ${check}`);
  }
  return issues;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();
