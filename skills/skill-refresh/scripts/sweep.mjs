#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { assessCoverage } from "./coverage.mjs";
import { collectSources } from "./sources.mjs";

const usage = "usage: node sweep.mjs [--check < ledger.json]";

function run(args) {
  if (args.length > 1 || (args.length && args[0] !== "--check")) throw new TypeError(usage);
  const list = new URL("../references/sources.md", import.meta.url);
  const queue = collectSources(readFileSync(list, "utf8"));
  if (!args.length) {
    console.log(JSON.stringify(queue, null, 2));
    return;
  }
  if (process.stdin.isTTY) throw new TypeError(usage);
  const { extra = [], receipts } = JSON.parse(readFileSync(0, "utf8"));
  if (!Array.isArray(extra)) throw new TypeError("extra must be an array of canonical URLs");
  const report = assessCoverage([...queue.map(row => row.url), ...extra], receipts);
  console.log(JSON.stringify(report, null, 2));
  if (!report.complete) process.exitCode = 1;
}

try {
  run(process.argv.slice(2));
} catch (error) {
  if (!(error instanceof TypeError || error instanceof SyntaxError)) throw error;
  console.error(error instanceof SyntaxError ? "Invalid ledger JSON" : error.message);
  process.exitCode = 2;
}
