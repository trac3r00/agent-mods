#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

const BRIEF_CHECK = /^(?:[-*]|\d+\.)\s+`([^`]+)`(.*)$/;
const REPORT_CHECK = /^[-*]\s+`([^`]+)`\s*(?:->|→)\s*(.*)$/;
const EXIT = /\bexit(?: code)? (\d+)\b/;
const RESULT = /^exit(?: code)? (\d+)\b[\s;:,.—-]*(.*)$/;
const ZERO_FAILURES = /\b(?:0|no) (?:tests? )?(?:fail(?:ed|ures?|ing)?|errors?)\b|\b(?:fail(?:ed|ures?|ing)?|errors?):? 0\b/gi;
const NOT_PASSING_DESPITE_EXIT_0 = /\b(?:fail(?:s|ed|ures?|ing)?|\w*errors?|not ok|blocked|incomplete|timed out|(?:not|never) run|no tests (?:found|ran)|(?:tests|pass) 0|0 (?:tests?|pass(?:ed)?))\b|^skipped\b|[✗✖]/i;

/** The non-blank lines under every `## <name>` heading, so a repeated section cannot hide one. */
function section(text, name) {
  const lines = [];
  let inside = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^##? /.test(line)) inside = line.trimEnd() === `## ${name}`;
    else if (inside && line.trim()) lines.push(line.trim());
  }
  return lines;
}

/** The acceptance commands, each with the exit code that passes it. */
function requiredChecks(brief, problems) {
  const required = new Map();
  for (const line of section(brief, "Acceptance checks")) {
    const check = BRIEF_CHECK.exec(line);
    if (check) required.set(check[1], Number(EXIT.exec(check[2])?.[1] ?? 0));
    else if (/^(?:[-*]|\d+\.)\s/.test(line)) problems.push(`brief.md has an unreadable acceptance check: ${line}`);
  }
  if (required.size === 0) problems.push("brief.md lists no acceptance checks (## Acceptance checks, one `command` per item)");
  return required;
}

function checkResult(command, result, expected) {
  const found = RESULT.exec(result);
  if (!found) return `\`${command}\`: write the result as \`exit <code>; <literal output>\`, got: ${result}`;
  const [, code, output] = found;
  if (Number(code) !== expected) return `\`${command}\`: exit ${code}, expected ${expected}`;
  if (!/\w/.test(output) || /^<.*>$/.test(output)) return `\`${command}\`: no literal output after the exit code (write "no output" for a silent command)`;
  if (expected === 0 && NOT_PASSING_DESPITE_EXIT_0.test(output.replace(ZERO_FAILURES, ""))) return `\`${command}\`: output says failed or not run: ${output}`;
}

function reportProblems(report, required) {
  const problems = [];
  const first = report.split("\n", 1)[0].trim();
  if (!/^STATUS:\s*done$/.test(first)) problems.push(`report.md first line is not STATUS: done, got: ${first}`);
  if (section(report, "Changed").length === 0) problems.push("report.md ## Changed is empty or missing");
  const reported = new Set();
  for (const line of section(report, "Checks")) {
    const check = REPORT_CHECK.exec(line);
    if (!check) {
      problems.push(`report.md has an unreadable check line: ${line}`);
      continue;
    }
    const [, command, result] = check;
    reported.add(command);
    const problem = checkResult(command, result, required.get(command) ?? 0);
    if (problem) problems.push(problem);
  }
  for (const command of required.keys()) if (!reported.has(command)) problems.push(`report.md has no result for \`${command}\``);
  const open = section(report, "Open").join("\n");
  if (!/^(?:[-*]\s+)?none\.?$/i.test(open)) problems.push(`report.md ## Open is not "none": ${open || "(missing)"}`);
  return problems;
}

function judge(dir) {
  const problems = [];
  const read = (name) => {
    const path = join(dir, name);
    if (existsSync(path)) return readFileSync(path, "utf8");
    problems.push(`${name} is missing`);
  };
  const brief = read("brief.md");
  const report = read("report.md");
  const required = brief === undefined ? new Map() : requiredChecks(brief, problems);
  if (report !== undefined) problems.push(...reportProblems(report, required));
  return { problems, checks: required.size };
}

function jobArgs() {
  try {
    const { values } = parseArgs({ options: { run: { type: "string" }, job: { type: "string" } } });
    if (values.run && values.job) return values;
  } catch (error) {
    if (!error.code?.startsWith("ERR_PARSE_ARGS")) throw error;
  }
  console.error("usage: review-ready.mjs --run <run> --job <id>");
  process.exit(2);
}

const { run, job } = jobArgs();
const { problems, checks } = judge(join(run, job));
if (problems.length) {
  console.log([`NOT_READY ${job}`, ...problems.map((problem) => `- ${problem}`)].join("\n"));
  process.exitCode = 1;
} else {
  console.log(`READY_FOR_REVIEW ${job}: ${checks} acceptance checks reported passing. These are the child's claims: rerun them and read the diff. Nothing is accepted.`);
}
