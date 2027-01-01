#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

const BRIEF_CHECK = /^(?:[-*]|\d+\.)\s+`([^`]+)`(.*)$/;
const BRIEF_PLACEHOLDER = /<\s*(?:command|expected result|code|exit code)\s*>/i;
const REPORT_CHECK = /^[-*]\s+`([^`]+)`\s*(?:->|→)\s*(.*)$/;
const EXIT = /\bexit(?: code)? (\d+)\b/;
const RESULT = /^exit(?: code)? (\d+)\b[\s;:,.—-]*(.*)$/;
const METRIC = "tests?|pass(?:ed)?|fail(?:ed|ures?|ing)?|errors?|skipped|cancelled|todo|suites?|warnings?";
const NUMBER_FIRST = String.raw`\d+\s+(?:${METRIC})\b`;
const TESTS_HEADING = new RegExp(String.raw`\btests?\s*:\s*(?=${NUMBER_FIRST}(?:\s+${NUMBER_FIRST})*(?!\s*:?\s*\d))`, "gi");
const COUNT_PAIR = new RegExp(String.raw`\b(?:(\d+)\s+(${METRIC})|(${METRIC})(?:\s*:\s*|\s+)(\d+))\b`, "gi");
const ZERO_FAILURES = /\b(?:(?:zero|no) (?:tests? )?|0 tests? )(?:fail(?:ed|ures?|ing)?|errors?)\b/gi;
const SKIPPED_TESTS = /\b(\d+) tests? (?:(?:was|were) )?skipped\b/gi;
const TEMPLATE = /<\s*(?:the literal result line\b[^>]*|literal output|output|result|replace me)\s*>/i;
const FAILED = /\b(?:fail(?:s|ed|ures?|ing)?|\w*errors?|not ok|blocked|incomplete|timed out|(?:not|never) (?:run|ran|executed?))\b|[✗✖]/i;
const NO_TESTS = /\b(?:(?:zero|no) tests(?! (?:were )?skipped)|(?:tests(?: run)?|pass):?\s*0|0 (?:tests?|pass(?:ed)?))\b|^skipped\b|테스트\s*(?:없음|미실행|0\s*(?:개|건))/i;
const ZERO_FAILURES_KO = /(?<!\d)0\s*(?:개|건)\s*(?:의\s*)?(?:실패|오류|에러)|(?:실패|오류|에러)(?:한 테스트)?\s*:?\s*(?:0(?!\d)|없음)/g;
const FAILED_KO = /(?:실패|오류|에러)(?!\s*처리(?:\s|$))/;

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
    if (check) {
      if (!check[1].trim() || BRIEF_PLACEHOLDER.test(line)) problems.push(`brief.md has an unfilled acceptance placeholder: ${line}`);
      if (required.has(check[1])) problems.push(`brief.md lists \`${check[1]}\` more than once`);
      required.set(check[1], Number(EXIT.exec(check[2])?.[1] ?? 0));
    } else if (/^(?:[-*]|\d+\.)\s/.test(line)) problems.push(`brief.md has an unreadable acceptance check: ${line}`);
  }
  if (required.size === 0) problems.push("brief.md lists no acceptance checks (## Acceptance checks, one `command` per item)");
  return required;
}

function failedSummary(output) {
  return output.split(/[,;]/).some(part => {
    let badCount = false;
    const evidence = part.replace(TESTS_HEADING, "").replace(SKIPPED_TESTS, "$1 skipped")
      .replace(ZERO_FAILURES, "").replace(ZERO_FAILURES_KO, "")
      .replace(COUNT_PAIR, (_, before, right, left, after) => {
        const label = right ?? left;
        const count = Number(before ?? after);
        if (/^(?:fail|error|skip|cancel|todo)/i.test(label) && count > 0) badCount = true;
        if (/^(?:test|pass)/i.test(label) && count === 0) badCount = true;
        return " ";
      }).trim();
    return badCount || FAILED.test(evidence) || FAILED_KO.test(evidence) || NO_TESTS.test(evidence);
  });
}

function checkResult(command, result, expected) {
  const found = RESULT.exec(result);
  if (!found) return `\`${command}\`: write the result as \`exit <code>; <literal output>\`, got: ${result}`;
  const [, code, output] = found;
  if (Number(code) !== expected) return `\`${command}\`: exit ${code}, expected ${expected}`;
  if (!/[\p{L}\p{N}_]/u.test(output) || /^<.*>$/.test(output) || TEMPLATE.test(output)) return `\`${command}\`: no literal output after the exit code (write "no output" for a silent command)`;
  if (expected === 0 && failedSummary(output)) return `\`${command}\`: output says failed or not run: ${output}`;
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
    if (!required.has(command)) problems.push(`report.md: \`${command}\` is not in the brief`);
    if (reported.has(command)) problems.push(`report.md lists \`${command}\` more than once`);
    reported.add(command);
    const problem = checkResult(command, result, required.get(command) ?? 0);
    if (problem) problems.push(problem);
  }
  for (const command of required.keys()) if (!reported.has(command)) problems.push(`report.md has no result for \`${command}\``);
  const open = section(report, "Open").join("\n");
  if (open !== "none") problems.push(`report.md ## Open is not "none": ${open || "(missing)"}`);
  return problems;
}

function judge(dir) {
  const problems = [];
  const read = (name) => {
    try {
      return readFileSync(join(dir, name), "utf8");
    } catch (error) {
      if (!error.code) throw error;
      problems.push(error.code === "ENOENT" ? `${name} is missing` : `${name} cannot be read: ${error.code}`);
    }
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
