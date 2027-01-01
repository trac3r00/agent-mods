#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { quickChainIssue } from "./quick.mjs";

class UsageError extends Error {}

const SWARM_HOME = process.env.OMO_HOME?.trim() || join(homedir(), ".omo");

/** Git for Windows brings sh but leaves it off Path; `sh` or `bash` found there can be WSL, a separate Linux system. */
const SHELL = process.platform === "win32" ? join(spawnSync("git", ["--exec-path"], { encoding: "utf8" }).stdout?.trim() || "", "../../../bin/sh.exe") : "sh";

const USAGE = `usage: swarm.mjs start PLAN | batch PLAN --unit ID ... | brief PLAN UNIT | verify PLAN [--unit ID]... | accept PLAN | status PLAN   (bare checkout: --git-dir D --work-tree W)
start   checks the plan, prints its waves and records the tree before any worker runs
batch   checks the quick chain and prints one native task batch as JSON; starts no workers
brief   prints the full prompt for one unit
verify  runs each unit's check itself and finds edits outside the owned files; without --unit it writes a receipt
accept  the lead accepts the latest receipt, only while the plan, tree and this script still match it
status  prints one JSON line: state, reason and receipt path
exit 0 ok, 1 plan or unit failures (one per stderr line) or status not accepted, 2 usage or setup error`;
const LIMITS = { files: 3, steps: 7, seconds: 300 };
const EMPTY_CHECK = /^\s*(?:true|:|exit 0|echo\b[^&|;]*|ls\b[^&|;]*|cat\b[^&|;]*)\s*$/;
const words = (value) => typeof value === "string" && value.trim().length > 0;
const list = (value) => Array.isArray(value) && value.every(words) ? value : null;
const inside = (path) => !path.startsWith("/") && !posix.normalize(path).startsWith("..") && !/[*?]/.test(path);

function readPlan(file) {
  if (!file || !existsSync(file)) throw new UsageError(`plan ${file ?? ""} not found\n${USAGE}`);
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new UsageError(`${file}: ${error.message}`);
  }
}

function waves(units) {
  const done = new Set();
  const out = [];
  let rest = units;
  while (rest.length) {
    const ready = rest.filter((unit) => (unit.dependsOn ?? []).every((id) => done.has(id)));
    if (!ready.length) return null;
    out.push(ready.map((unit) => unit.id));
    for (const unit of ready) done.add(unit.id);
    rest = rest.filter((unit) => !done.has(unit.id));
  }
  return out;
}

function planIssues(plan) {
  const issues = [];
  if (!words(plan?.goal)) issues.push("plan: goal is missing");
  if (!list(plan?.direction)?.length) issues.push("plan: direction needs at least one decision the workers must follow");
  if (!words(plan?.finalCheck) || EMPTY_CHECK.test(plan.finalCheck)) issues.push("plan: finalCheck must be a command that can fail on the combined result");
  const units = Array.isArray(plan?.units) ? plan.units : [];
  if (!units.length) return [...issues, "plan: units is empty"];
  const ids = new Set();
  for (const [i, unit] of units.entries()) {
    const at = /^[a-z0-9][a-z0-9-]*$/.test(unit?.id ?? "") ? unit.id : `units[${i}]`;
    if (at !== unit?.id) issues.push(`${at}: id must be lower-case letters, digits and hyphens`);
    if (ids.has(unit?.id)) issues.push(`${at}: id is used twice`);
    ids.add(unit?.id);
    if (!words(unit?.goal)) issues.push(`${at}: goal is missing`);
    const files = list(unit?.files);
    if (!files?.length) issues.push(`${at}: files must name what this unit alone may write`);
    else {
      if (files.length > LIMITS.files) issues.push(`${at}: ${files.length} files is too wide for a small model; split it to ${LIMITS.files} or fewer`);
      for (const path of files) if (!inside(path)) issues.push(`${at}: ${path} must be an exact path inside the project`);
    }
    if (unit?.read !== undefined && !list(unit.read)) issues.push(`${at}: read must be a list of paths`);
    const steps = list(unit?.steps);
    if (!steps?.length) issues.push(`${at}: steps are missing; a unit whose steps you cannot write still needs your judgment`);
    else if (steps.length > LIMITS.steps) issues.push(`${at}: ${steps.length} steps; split it to ${LIMITS.steps} or fewer`);
    if (!words(unit?.check) || EMPTY_CHECK.test(unit.check)) issues.push(`${at}: check must be a command that fails when the unit is wrong`);
    if (unit?.category !== undefined && unit.category !== "quick") issues.push(`${at}: category ${unit.category} is not quick; keep judgment with the lead`);
    if (unit?.model !== undefined || unit?.subagent_type !== undefined) issues.push(`${at}: model overrides are not allowed`);
  }
  for (const unit of units) for (const id of unit?.dependsOn ?? []) if (!ids.has(id)) issues.push(`${unit.id}: depends on unknown unit ${id}`);
  const owners = new Map();
  for (const unit of units) for (const path of list(unit?.files) ?? []) {
    const key = posix.normalize(path);
    if (owners.has(key)) issues.push(`${unit.id}: ${key} already belongs to ${owners.get(key)}; give each file one owner`);
    else owners.set(key, unit.id);
  }
  if (!issues.length && !waves(units)) issues.push("plan: dependsOn forms a cycle");
  return issues;
}

function brief(plan, unit, root) {
  return [
    `TASK: ${unit.goal}`,
    "",
    `Project root, not necessarily your current folder: ${root}`,
    `Overall goal, for context only: ${plan.goal}`,
    "Decisions already made. Follow them; do not reopen them:",
    ...plan.direction.map((item) => `- ${item}`),
    "",
    `Write only: ${unit.files.join(", ")}`,
    ...(unit.read?.length ? [`Read first: ${unit.read.join(", ")}`] : []),
    "Do not commit, push, install, delete other files, start servers or spawn agents.",
    "",
    "Steps:",
    ...unit.steps.map((step, i) => `${i + 1}. ${step}`),
    "",
    `Check, run from the project root: ${unit.check}`,
    "Never edit the check or its tests to make it pass unless they are in your write list.",
    "",
    "Finish with one of these lines and nothing after it:",
    "DONE: <the check's last output line>",
    "BLOCKED: <the exact step, what you saw, and the decision you need>",
  ].join("\n");
}

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const planHash = (plan) => sha256(JSON.stringify(plan));
const VERIFIER = fileURLToPath(import.meta.url);
const VERIFIER_HASH = sha256(readFileSync(VERIFIER));
/** Repo settings must not hide a change from the evidence, and reading it must not write the index. */
const EXACT = ["--no-optional-locks", "-c", "core.fsmonitor=false", ...(process.platform === "win32" ? [] : ["-c", "core.fileMode=true"])];

function gitFlags(values) {
  if ((values["git-dir"] === undefined) !== (values["work-tree"] === undefined)) throw new UsageError("pass --git-dir and --work-tree together");
  return values["git-dir"] ? ["--git-dir", resolve(values["git-dir"]), "--work-tree", resolve(values["work-tree"])] : [];
}

function git(flags, args, cwd) {
  const r = spawnSync("git", [...flags, ...args], { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new UsageError(`git ${args[0]} failed: ${(r.stderr || "").trim().split("\n")[0]}`);
  return r.stdout;
}

function fingerprint(full) {
  const stat = lstatSync(full, { throwIfNoEntry: false });
  if (!stat) return "deleted";
  if (stat.isSymbolicLink()) return `link ${sha256(readlinkSync(full))}`;
  if (stat.isDirectory()) return `dir ${sha256(JSON.stringify(readdirSync(full).filter((name) => name !== ".git").sort().map((name) => [name, fingerprint(join(full, name))])))}`;
  if (!stat.isFile()) return "special";
  return `${stat.mode & 0o111 ? "exec" : "file"} ${sha256(readFileSync(full))}`;
}

/** `files` holds every path that differs from HEAD or that git was told not to watch; `digest` binds them with HEAD and the index. */
function snapshot(flags, root, skip) {
  const read = (...args) => git([...EXACT, ...flags], args, root);
  const index = read("ls-files", "-s", "-v", "-z");
  const paths = read("status", "--porcelain=v1", "--no-renames", "-uall", "-z").split("\0").filter(Boolean).map((entry) => entry.slice(3));
  for (const entry of index.split("\0")) if (/^(?:[a-z]|S) /.test(entry)) paths.push(entry.slice(entry.indexOf("\t") + 1));
  const files = Object.fromEntries(paths.filter((path) => !skip(path)).sort().map((path) => [path, fingerprint(join(root, path))]));
  const head = read("rev-parse", "HEAD").trim();
  return { head, files, digest: sha256(JSON.stringify([head, index, files])) };
}

const differing = (before, after) => [...new Set([...Object.keys(after), ...Object.keys(before)])].filter((path) => after[path] !== before[path]);
const delta = (paths, files) => paths.map((path) => ({ path, fingerprint: files[path] ?? "same as HEAD" }));
const real = (path) => (existsSync(path) ? realpathSync(path) : join(real(dirname(path)), basename(path)));

/** Start records and receipts live in the OmO home, where a worker editing the project does not reach them. */
function records(root, file, bare) {
  const store = join(real(resolve(SWARM_HOME)), "swarm-receipts");
  const fromRoot = relative(realpathSync(root), store);
  const inTree = fromRoot !== ".." && !fromRoot.startsWith(`..${sep}`) && !isAbsolute(fromRoot);
  if (inTree && !bare) throw new UsageError(`${store} is inside the work tree; point OMO_HOME outside it`);
  const folder = join(store, sha256(`${realpathSync(root)}\0${realpathSync(file)}`));
  const plan = relative(realpathSync(root), realpathSync(file)).replaceAll("\\", "/");
  const own = inTree ? `${fromRoot.replaceAll("\\", "/")}/` : null;
  return { folder, skip: (path) => path === plan || path.startsWith(".omo/") || (own !== null && path.startsWith(own)) };
}

function latestReceipt(folder) {
  const dir = join(folder, "receipts");
  const last = existsSync(dir) ? Math.max(0, ...readdirSync(dir).map((name) => Number(/^(\d+)\.json$/.exec(name)?.[1] ?? 0))) : 0;
  const path = join(dir, `${last}.json`);
  return { last, path, record: last ? JSON.parse(readFileSync(path, "utf8")) : null };
}

function save(path, record, flag) {
  const text = `${JSON.stringify(record, null, 2)}\n`;
  if (flag) return writeFileSync(path, text, { flag });
  writeFileSync(`${path}.tmp`, text);
  renameSync(`${path}.tmp`, path);
}

function standing(record, plan, tree) {
  if (!record) return { state: "started", reason: "no full verify yet" };
  if (record.verdict === "running") return { state: "running", reason: "a full verify is running or was interrupted" };
  if (record.verdict !== "passed") return { state: record.verdict, reason: "the latest full verify did not pass" };
  if (record.revoked) return { state: "revoked", reason: "a later --unit verify failed" };
  if (record.plan.sha256 !== planHash(plan)) return { state: "stale", reason: "the plan changed since verify" };
  if (record.verifier.sha256 !== VERIFIER_HASH) return { state: "stale", reason: "swarm.mjs changed since verify" };
  if (record.result.digest !== tree.digest) return { state: "stale", reason: "the tree changed since verify" };
  return { state: record.accepted ? "accepted" : "verified" };
}

function runCheck(command, cwd) {
  const r = spawnSync(SHELL, ["-c", command], { cwd, encoding: "utf8", timeout: LIMITS.seconds * 1000, maxBuffer: 64 * 1024 * 1024 });
  const tail = `${r.stdout ?? ""}\n${r.stderr ?? ""}`.trim().split("\n").slice(-3).join(" | ").slice(0, 400);
  const timedOut = r.error?.code === "ETIMEDOUT";
  const outcome = r.status === 0 ? "passed" : timedOut ? "timeout" : r.error || r.status === 126 || r.status === 127 ? "missing" : "failed";
  return { exit: r.status, outcome, detail: timedOut ? `no result in ${LIMITS.seconds} s` : tail };
}

function main(argv) {
  const [command, ...rest] = argv;
  const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { unit: { type: "string", multiple: true }, "git-dir": { type: "string" }, "work-tree": { type: "string" } } });
  if (!["start", "brief", "batch", "verify", "accept", "status"].includes(command)) throw new UsageError(USAGE);
  if (values.unit && (command === "accept" || command === "status")) throw new UsageError(`${command} covers the whole plan and takes no --unit`);
  const file = positionals[0];
  const plan = readPlan(file);
  const issues = planIssues(plan);
  if (issues.length) {
    console.error(issues.join("\n"));
    return 1;
  }
  const flags = gitFlags(values);
  const root = git(flags, ["rev-parse", "--show-toplevel"]).trim();
  if (command === "brief") {
    const unit = plan.units.find((item) => item.id === positionals[1]);
    if (!unit) throw new UsageError(`no unit ${positionals[1] ?? ""}; the plan has ${plan.units.map((item) => item.id).join(", ")}`);
    console.log(brief(plan, unit, root));
    return 0;
  }
  const { folder, skip } = records(root, file, values["work-tree"] !== undefined);
  const state = join(folder, "start.json");
  const beside = join(dirname(resolve(file)), "start.json");
  if (command === "start") {
    for (const path of [state, beside]) if (existsSync(path)) throw new UsageError(`${path} exists: this plan already started; use a new folder for a new plan`);
    const tree = snapshot(flags, root, skip);
    mkdirSync(join(folder, "receipts"), { recursive: true });
    save(state, { plan: planHash(plan), ...tree }, "wx");
    waves(plan.units).forEach((ids, i) => console.log(`wave ${i + 1}: ${ids.join(" ")}`));
    return 0;
  }
  if (!existsSync(state)) throw new UsageError(existsSync(beside)
    ? `${beside} predates receipts and a worker could have edited it; start a new plan in a new folder`
    : `${state} missing: run start before the workers`);
  const known = new Set(plan.units.map((unit) => unit.id));
  for (const id of values.unit ?? []) if (!known.has(id)) throw new UsageError(`no unit ${id}`);
  const start = JSON.parse(readFileSync(state, "utf8"));
  const decide = () => runPlan({ command, values, file, plan, flags, root, folder, skip, start });
  if (command === "batch" || command === "status") return decide();
  const lock = join(folder, "decision.lock");
  try {
    writeFileSync(lock, String(process.pid), { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    console.error(`Verification or acceptance in progress or interrupted: ${lock}. Confirm the owner stopped before removing the lock.`);
    return 1;
  }
  try {
    return decide();
  } finally {
    unlinkSync(lock);
  }
}

function runPlan({ command, values, file, plan, flags, root, folder, skip, start }) {
  if (command === "status" || command === "accept") {
    const { record, path } = latestReceipt(folder);
    const now = standing(record, plan, snapshot(flags, root, skip));
    if (command === "status") {
      console.log(JSON.stringify({ ...now, receipt: record ? path : null }));
      return now.state === "accepted" ? 0 : 1;
    }
    if (now.state !== "verified" && now.state !== "accepted") {
      console.error(`accept: ${now.state}: ${now.reason}; run verify without --unit`);
      return 1;
    }
    if (now.state === "verified") save(path, { ...record, accepted: { at: new Date().toISOString() } });
    console.log(`accepted: ${path}`);
    return 0;
  }
  if (start.plan !== planHash(plan)) {
    console.error("plan: changed since start; put a new plan in a new folder instead of changing a check that workers were given");
    return 1;
  }
  const failures = [];
  if (git(flags, ["rev-parse", "HEAD"], root).trim() !== start.head) failures.push("tree: HEAD moved since start; a worker may have committed");
  const chosen = plan.units.filter((unit) => !values.unit || values.unit.includes(unit.id));
  if (command === "batch") {
    if (!values.unit?.length || values.unit.length !== chosen.length || !waves(plan.units).some(wave => chosen.every(unit => wave.includes(unit.id))))
      throw new UsageError("batch requires distinct --unit IDs from one wave");
    const issue = quickChainIssue(SWARM_HOME);
    if (issue) failures.push(issue);
    if (failures.length) {
      console.error(failures.join("\n"));
      return 1;
    }
    const tasks = chosen.map(unit => ({ category: "quick", task_summary: unit.goal.trim().split("\n")[0].slice(0, 80), prompt: brief(plan, unit, root) }));
    console.log(JSON.stringify({ tasks, run_in_background: true }));
    return 0;
  }
  const now = snapshot(flags, root, skip);
  const changed = new Set(differing(start.files, now.files).filter((path) => !skip(path)));
  let receipt;
  if (!values.unit) {
    const { last } = latestReceipt(folder);
    const path = join(folder, "receipts", `${last + 1}.json`);
    receipt = {
      schema: 1, taskId: basename(folder), attempt: last + 1,
      evidence: path,
      verdict: "running",
      plan: { path: realpathSync(file), sha256: start.plan },
      worktree: root,
      input: { head: start.head, digest: start.digest, delta: delta(Object.keys(start.files), start.files) },
      verifier: { script: VERIFIER, sha256: VERIFIER_HASH, node: process.version },
      startedAt: new Date().toISOString(),
    };
    save(path, receipt, "wx");
  }
  const problems = failures.length ? ["head-moved"] : [];
  const checks = [];
  const check = (id, run) => {
    const { exit, outcome, detail } = run ? runCheck(run, root) : { exit: null, outcome: "skipped" };
    checks.push({ id, exit, outcome });
    if (outcome === "passed") console.log(`ok ${id}: ${detail || "check exited 0"}`);
    else if (run) failures.push(`${id}: check failed: ${detail || "no output"}`);
  };
  const owned = new Set(plan.units.flatMap((unit) => unit.files.map((path) => posix.normalize(path))));
  for (const path of changed) if (!owned.has(path)) {
    problems.push(`unowned:${path}`);
    failures.push(`tree: ${path} changed but no unit owns it`);
  }
  for (const unit of chosen) {
    if (!unit.files.some((path) => changed.has(posix.normalize(path)))) {
      checks.push({ id: unit.id, exit: null, outcome: "unchanged" });
      failures.push(`${unit.id}: none of its files changed`);
      continue;
    }
    check(unit.id, unit.check);
  }
  if (!values.unit) check("final", failures.length ? null : plan.finalCheck);
  const after = snapshot(flags, root, skip);
  if (after.digest !== now.digest) {
    problems.push("tree-mutated");
    failures.push(`tree: a check changed the tree (${differing(now.files, after.files).join(", ") || "HEAD or index"}); checks must leave it as they found it`);
  }
  if (planHash(readPlan(file)) !== start.plan) {
    problems.push("plan-changed");
    failures.push("plan: changed while the checks ran");
  }
  if (receipt) {
    const inconclusive = !problems.length && checks.some((item) => item.outcome === "missing") && checks.every((item) => ["passed", "missing", "skipped"].includes(item.outcome));
    save(receipt.evidence, {
      ...receipt,
      verdict: !failures.length ? "passed" : inconclusive ? "inconclusive" : "failed",
      result: { head: after.head, digest: after.digest, delta: delta([...changed], now.files) },
      checks,
      problems,
      finishedAt: new Date().toISOString(),
    });
  } else if (failures.length) {
    const { record, path } = latestReceipt(folder);
    if (record?.verdict === "passed") save(path, { ...record, revoked: { at: new Date().toISOString() } });
  }
  if (failures.length) console.error(failures.join("\n"));
  return failures.length ? 1 : 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  if (!(error instanceof UsageError) && !String(error?.code).startsWith("ERR_PARSE_ARGS")) throw error;
  console.error(error.message);
  process.exitCode = 2;
}
