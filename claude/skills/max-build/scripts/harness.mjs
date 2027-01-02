#!/usr/bin/env node
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { addedLines, git, hasRef, tryGit, UsageError } from "./git-diff.mjs";
import { commitGroups, deletedImports, describeDirection, directionFindings, exportedNames, importGraph, isCode, isTest, loadHarness, nearestTests, questionPacket, removedExports, RUNNABLE_TEST, shipVerdict, staleReferences, usersOf } from "./harness-core.mjs";
import { unlinted } from "./harness-lint.mjs";
import { describeMap, existingWork, mapOf, repeatedExports } from "./harness-map.mjs";
import { baseHarness, repository, savedHarness, withBaseRules } from "./harness-repo.mjs";
import { report } from "./harness-report.mjs";
import { planTests, receiptPath, runTests, stopRunning } from "./harness-tests.mjs";
import { findings, ignored, loadProject, SKIPPED_PATH } from "./slop-core.mjs";

const USAGE = `usage: harness.mjs check [--base REF] [--json] | direction [--base REF] [--committed | --staged | --ref REF... | --heads | --tags | --mirror] | why [--base REF]
       harness.mjs start "REQUEST" [--observed "route and behavior"] [--gap "desired difference"] [--variation JSON...] [--json]
       harness.mjs finish --observed "tested behavior" [--variation JSON...] [--suggest "optional next step"] [--json]
       Repeat --variation '{"context":"offline","behavior":"retry","expected":"one draft"}'; add "observed" on finish.
       harness.mjs test [--path FILE...] [--rerun] [--timeout SECONDS] [--json] | map FILE... | existing "REQUEST" [--json]   (bare checkout: --git-dir D --work-tree W)
check      direction, slop, tests to run, stale references, languages without a linter and the commit or PR verdict
direction  only the .harness.json rules, for a pre-push hook; --committed reads HEAD, --staged the index,
           --ref the named commits, --heads every local branch, --tags every tag and --mirror every ref
why        prints a question packet for a reviewer who knows nothing about the change
test       runs only the tests the change can reach; one that passed on exactly this code is not run again
map        who uses a file, what it uses, what lies beside it and which tests reach it
graph      JSON index of working-tree JS/TS dependencies and exports, without source text
existing   files that already do part of what the request asks
--project DIR checks the project in DIR instead of the current folder.
Without --base the change is everything since the trunk branch, committed or not.
exit 0 nothing blocks, 1 blocking findings (one per stderr line), 2 usage or setup error`;
const MAX_TEXT = 1_000_000;
const MAX_PACKET = 60_000;
const PRIVATE = /(?:^|\/)(?:\.env(?:\..*)?|auth\.json|credentials[^/]*|[^/]+\.(?:pem|key|p12))$/i;
const list = (text) => text.split("\0").filter(Boolean);
const agentRecord = (path) => path.startsWith(".claude/mods/");

function* inputs(config, root, accept) {
  for (const path of list(git(config, ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], root))) {
    if (SKIPPED_PATH.test(path) || agentRecord(path) || (accept && !accept(path))) continue;
    const full = join(root, path);
    const stat = lstatSync(full, { throwIfNoEntry: false });
    if (!stat) continue;
    if (!stat.isFile() || stat.size > MAX_TEXT) continue;
    if (accept && realpathSync(full) !== full) continue;
    yield { path, full, stat };
  }
}

function readTracked(config, root, entries = inputs(config, root)) {
  const files = new Map();
  for (const { path, full } of entries) {
    const body = readFileSync(full);
    if (!body.includes(0)) files.set(path, body.toString("utf8"));
  }
  return files;
}

function graphIndex({ config, root }) {
  const scan = () => {
    const project = loadProject(root);
    return [...inputs(config, realpathSync(root), path => isCode(path) && !PRIVATE.test(path) && !ignored(path, project))];
  };
  const version = entries => JSON.stringify(entries.map(({ path, stat }) => [path, stat.ino, stat.size, stat.ctimeMs, stat.mtimeMs]));
  const before = scan();
  const files = readTracked(config, root, before);
  const hash = createHash("sha256");
  const graph = importGraph(files);
  const nodes = [...graph].sort(([a], [b]) => a.localeCompare(b)).map(([path, targets]) => {
    const text = files.get(path);
    hash.update(JSON.stringify([path, text]));
    const names = [...exportedNames(text).names].filter(name => /^[\w$]+$/.test(name));
    return { path, test: isTest(path), runnable: RUNNABLE_TEST.test(path), exports: names, uses: [...targets].filter(target => graph.has(target)).sort() };
  });
  if (version(before) !== version(scan())) throw new UsageError("Graph inputs changed while indexing; rerun");
  console.log(JSON.stringify({ root, nodes, fingerprint: hash.digest("hex") }));
  return 0;
}

function changeOf({ config, root, base }) {
  const named = list(git(config, ["diff", "--name-status", "--no-renames", "-z", base, "--"], root));
  const status = new Map();
  for (let i = 0; i + 1 < named.length; i += 2) status.set(named[i + 1], named[i]);
  for (const path of list(git(config, ["ls-files", "--others", "--exclude-standard", "-z"], root))) status.set(path, status.get(path) === "D" ? "M" : "A");
  const paths = [...status.keys()].filter((path) => !agentRecord(path)).sort();
  return { paths, added: new Set(paths.filter(path => status.get(path) === "A")), deleted: paths.filter((path) => status.get(path) === "D"), modified: paths.filter((path) => status.get(path) === "M") };
}

function dirtyPaths({ config, root }) {
  const tokens = list(git(config, ["status", "--porcelain=v1", "--no-renames", "-uall", "-z"], root));
  return tokens.map((entry) => entry.slice(3)).filter((path) => !agentRecord(path)).sort();
}

function reviewLines({ config, root, base }) {
  if (!hasRef(config, "HEAD", root)) return 0;
  return git(config, ["diff", "--numstat", "--no-renames", base, "HEAD", "--"], root).split("\n").filter(Boolean)
    .map((row) => row.split("\t"))
    .filter(([added, , path]) => added !== "-" && !SKIPPED_PATH.test(path))
    .reduce((sum, [added, removed]) => sum + Number(added) + Number(removed), 0);
}

function direction(repo, harness, saved, additions = addedLines(repo.config, repo.root, repo.base, saved)) {
  return [...additions].flatMap(([path, lines]) => directionFindings(path, lines, harness, "diff"));
}

const ruleNotes = (harness) => [
  ...harness.altered.map((id) => `rule ${id} was removed or changed in this change, so its earlier form still applies here -> the user decides; land the new direction first`),
  ...(harness.note ? [harness.note] : []),
];

const receiptsOf = ({ config, root }) => receiptPath(git(config, ["rev-parse", "--git-common-dir"], root).trim(), config ? process.cwd() : root);
const testable = (path, files, project) => files.has(path) && !ignored(path, project);

function addedExports(baseText, paths, files) {
  return paths.filter((path) => files.has(path) && isCode(path) && !isTest(path)).flatMap((path) => {
    const current = exportedNames(files.get(path)).names;
    if (!current.size) return [];
    const before = exportedNames(baseText(path) ?? "").names;
    const names = [...current].filter((name) => !before.has(name));
    return names.length ? [{ path, names }] : [];
  });
}

function inspect(repo, harness) {
  const { config, root, base } = repo;
  const files = readTracked(config, root);
  const change = changeOf(repo);
  const graph = importGraph(files, change.deleted);
  const project = loadProject(root);
  const originals = new Map();
  const baseText = path => {
    if (change.added.has(path)) return "";
    if (!originals.has(path)) originals.set(path, tryGit(config, ["show", `${base}:${path}`], root));
    return originals.get(path);
  };
  const additions = addedLines(config, root, base);
  const slop = [...additions].filter(([path]) => !ignored(path, project)).flatMap(([path, lines]) => findings(path, lines, project)).filter((f) => !f.accepted);
  const rules = direction(repo, harness, undefined, additions);
  const missing = deletedImports(change.deleted, files);
  const broken = change.modified.flatMap((path) => {
    const after = files.get(path);
    const before = after === undefined || !/\.[cm]?[jt]sx?$/.test(path) ? null : baseText(path);
    return before === null ? [] : usersOf(path, removedExports(before, after), files).map((use) => ({ ...use, from: path }));
  });
  const tests = nearestTests(graph, change.paths.filter((path) => testable(path, files, project) || missing.some((f) => f.name === path)));
  const passed = planTests(tests.run, { graph, files, root, receiptFile: receiptsOf(repo) }).filter((test) => test.receipt).map((test) => test.path);
  const kept = new Map([...files].filter(([path]) => !ignored(path, project)));
  const repeated = repeatedExports(addedExports(baseText, change.paths, kept), graph, kept);
  const dirty = dirtyPaths(repo);
  const branch = tryGit(config, ["symbolic-ref", "--short", "-q", "HEAD"], root)?.trim() ?? "";
  const count = (range) => Number(tryGit(config, ["rev-list", "--count", range], root) ?? 0);
  const blockers = rules.filter((f) => f.level === "block").length + slop.length + broken.length + missing.length;
  const { units, shared } = commitGroups(dirty, graph);
  const dirtyCode = new Set(dirty);
  const ship = shipVerdict({
    branch, trunk: repo.trunk, operation: repo.operation, dirty,
    ahead: repo.trunkRef ? count(`${repo.trunkRef}..HEAD`) : 0,
    behind: repo.trunkRef ? count(`HEAD..${repo.trunkRef}`) : 0,
    lines: reviewLines(repo), units, blockers, unreached: tests.unreached.filter((path) => dirtyCode.has(path)), maxLines: harness.maxLines,
  });
  return {
    changed: change.paths.length, direction: rules, slop, broken, missing, stale: staleReferences(change.deleted, files), unlinted: unlinted(kept), tests: { ...tests, passed }, repeated,
    state: Object.fromEntries(change.paths.map((path) => [path, files.has(path) ? createHash("sha256").update(files.get(path)).digest("hex") : "unread"])),
    analysed: change.paths.filter((path) => isCode(path) && !isTest(path) && !graph.has(path) && files.has(path)),
    units: units.length > 1 ? units : [], shared: units.length > 1 ? shared : [], ship, configured: harness.present, notes: ruleNotes(harness), blockers,
  };
}

function packet(repo, harness) {
  const { config, root, base } = repo;
  const change = changeOf(repo);
  const omitted = [];
  let diff = "";
  const order = (path) => isCode(path) ? (isTest(path) ? 1 : 0) : 2;
  for (const path of [...change.paths].sort((a, b) => order(a) - order(b))) {
    const stat = lstatSync(join(root, path), { throwIfNoEntry: false });
    if (SKIPPED_PATH.test(path) || PRIVATE.test(path) || (stat && !stat.isFile())) {
      omitted.push(path);
      continue;
    }
    const tracked = tryGit(config, ["ls-files", "--error-unmatch", "--", path], root) !== null || change.deleted.includes(path);
    const part = tracked
      ? git(config, ["diff", "--no-color", "--no-ext-diff", "--no-renames", "-U6", base, "--", path], root)
      : `new file ${path}\n${readFileSync(join(root, path), "utf8")}\n`;
    if (part.includes("\0") || diff.length + part.length > MAX_PACKET) omitted.push(path);
    else diff += part;
  }
  if (!diff) throw new UsageError("no reviewable change");
  return questionPacket({ goals: harness.goals, avoid: harness.avoid, diff, omitted });
}

function load(repo, saved) {
  try {
    return withBaseRules(saved ? savedHarness(repo, saved === "--cached" ? ":" : `${saved}:`) : loadHarness(repo.root), baseHarness(repo));
  } catch (error) {
    throw new UsageError(error.message);
  }
}

const REF_GROUPS = { heads: "refs/heads", tags: "refs/tags", mirror: "refs" };

/** The refs that point at commits the trunk does not have yet. */
function unmergedRefs({ config, root, trunkRef }, groups, base) {
  const unmerged = trunkRef && !base ? [`--no-merged=${trunkRef}`] : [];
  return git(config, ["for-each-ref", "--format=%(objecttype) %(*objecttype) %(refname)", ...unmerged, ...groups], root).split("\n")
    .map((row) => /^(commit|tag) (\w*) (.+)$/.exec(row)).filter(Boolean)
    .filter(([, type, target, ref]) => type === "commit" || target === "commit" || (target === "tag" && hasRef(config, `${ref}^{commit}`, root)))
    .map(([, , , ref]) => ref);
}

function checkDirection(values) {
  const groups = Object.entries(REF_GROUPS).filter(([name]) => values[name]).map(([, prefix]) => prefix);
  const states = groups.length ? unmergedRefs(repository(values), groups, values.base) : values.ref ?? [values.committed ? "HEAD" : values.staged ? "--cached" : undefined];
  if (!states.length) console.log("direction: no branch or tag has commits the trunk does not have");
  let blocked = 0;
  for (const saved of states) {
    const repo = repository({ ...values, at: saved && saved !== "--cached" ? saved : undefined });
    if (saved && saved !== "--cached" && !hasRef(repo.config, saved, repo.root)) throw new UsageError(`unknown ref ${saved}`);
    if (saved && saved !== "--cached") git(repo.config, ["rev-parse", "--verify", "-q", `${saved}^{commit}`], repo.root);
    const harness = load(repo, saved);
    const found = direction(repo, harness, saved);
    for (const f of found) (f.level === "block" ? console.error : console.log)(`${f.level} ${describeDirection(f)}`);
    for (const note of ruleNotes(harness)) console.log(note);
    const here = found.filter((f) => f.level === "block").length;
    blocked += here;
    console.log(harness.present ? `direction${states.length > 1 ? ` ${saved}` : ""}: ${here} blocking, ${found.length - here} advisory, ${harness.rules.length} rules` : "direction: no .harness.json");
  }
  return blocked ? 1 : 0;
}

async function exercise(repo, values) {
  const files = readTracked(repo.config, repo.root);
  const project = loadProject(repo.root);
  const change = changeOf(repo);
  const graph = importGraph(files, change.deleted);
  const paths = (values.path ?? change.paths).filter((path) => testable(path, files, project) || change.deleted.includes(path));
  const seconds = values.timeout === undefined ? undefined : Number(values.timeout);
  if (seconds !== undefined && !(seconds > 0)) throw new UsageError("--timeout must be a positive number of seconds");
  const { run, unreached } = nearestTests(graph, paths);
  const receiptFile = receiptsOf(repo);
  for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => {
    stopRunning();
    process.exit(1);
  });
  const results = await runTests(planTests(run, { graph, files, root: repo.root, receiptFile }), { root: repo.root, receiptFile, edited: new Set(paths), seconds, rerun: values.rerun });
  return { results, unreached };
}

async function checkTests(repo, values) {
  const { results, unreached } = await exercise(repo, values);
  if (values.json) console.log(JSON.stringify({ results, unreached }));
  else {
    for (const { path, status, ms, output, unsteady } of results) {
      console.log(`${status} ${path}${ms ? ` ${(ms / 1_000).toFixed(1)}s` : ""}${unsteady ? " alone, after failing beside other tests" : ""}`);
      if (output) console.error(`${path}\n${output}\n`);
    }
    for (const path of unreached) console.log(`no test reaches ${path} within 3 imports`);
    const count = (status) => results.filter((result) => result.status === status).length;
    console.log(`tests: ${count("passed")} passed, ${count("reused")} already passed on this code, ${count("failed")} failed, ${count("unfinished")} unfinished, ${count("no-runner")} without a known runner`);
  }
  return results.some(({ status }) => status === "failed" || status === "unfinished") ? 1 : 0;
}

function buttons(text) {
  const counts = new Map();
  for (const [markup, label] of text.matchAll(/<button\b[^<>]{0,500}>([^<>]{1,120})<\/button>/gi)) {
    const key = markup.replace(/\s+/g, " ");
    counts.set(key, { label: label.trim(), count: (counts.get(key)?.count ?? 0) + 1 });
  }
  return counts;
}

function variation(text, index) {
  const error = new UsageError(`--variation ${index + 1}: supply JSON strings for context, behavior, expected and optional observed`);
  let item;
  try {
    item = JSON.parse(text);
  } catch {
    throw error;
  }
  const fields = ["context", "behavior", "expected"];
  if (item?.observed !== undefined) fields.push("observed");
  if (!fields.every(key => typeof item?.[key] === "string" && item[key].trim()) ||
      Object.keys(item).length !== fields.length) throw error;
  return Object.fromEntries(fields.map(key => [key, item[key].trim()]));
}

async function finish(repo, harness, values) {
  const before = inspect(repo, harness);
  const observed = values.observed?.trim();
  const controls = [];
  for (const path of Object.keys(before.state)) {
    if (!/\.(?:html|[cm]?[jt]sx?)$/.test(path) || isTest(path) || before.state[path] === "unread") continue;
    const now = buttons(readFileSync(join(repo.root, path), "utf8"));
    if (![...now.values()].some(item => item.count > 1)) continue;
    const prior = buttons(tryGit(repo.config, ["show", `${repo.base}:${path}`], repo.root) ?? "");
    for (const [key, item] of now) if (item.count > Math.max(1, prior.get(key)?.count ?? 0)) controls.push({ path, ...item });
  }
  const reasons = [];
  if (!observed) reasons.push("missing real-path observation");
  values.variations?.forEach((item, i) => {
    if (!item.observed) reasons.push(`variation ${i + 1}: missing observation`);
    else if (item.observed !== item.expected) reasons.push(`variation ${i + 1}: response differs from expected`);
  });
  if (before.blockers) reasons.push(...report(before).err);
  if (controls.length || before.repeated.length) reasons.push("review possible duplicates");
  if (!before.tests.run.length || before.tests.unreached.length) reasons.push("missing test coverage");
  let results = [];
  if (!reasons.length) {
    ({ results } = await exercise(repo, values));
    if (results.length !== before.tests.run.length || results.some(r => r.unsteady || !["passed", "reused"].includes(r.status))) reasons.push("tests not clean");
    if (JSON.stringify(inspect(repo, harness).state) !== JSON.stringify(before.state)) reasons.push("change moved during verification");
  }
  const extra = values.suggest?.trim();
  const proposal = !reasons.length && extra ? { text: extra, requiresApproval: true } : undefined;
  console.log(JSON.stringify({ reasons, observed, variations: values.variations, controls, repeated: before.repeated, unreached: before.tests.unreached, results, proposal }, null, values.json ? 0 : 2));
  return reasons.length ? 1 : 0;
}

function describeProject(command, repo, harness, words, values) {
  if (!words.length) throw new UsageError(USAGE);
  const project = loadProject(repo.root);
  const files = new Map([...readTracked(repo.config, repo.root)].filter(([path]) => !ignored(path, project)));
  if (command === "map") {
    const graph = importGraph(files);
    const maps = words.map((path) => mapOf(path, graph, files));
    console.log(values.json ? JSON.stringify(maps) : maps.map(describeMap).join("\n"));
  } else {
    const request = words.join(" ").trim();
    if (!request) throw new UsageError(USAGE);
    const found = existingWork(request, files, harness.terms);
    if (command === "start") {
      const observed = values.observed?.trim();
      const gap = values.gap?.trim();
      const action = observed ? (gap ? "extend" : "clarify") : gap ? "investigate" : found.length ? "verify" : "inspect";
      const question = action !== "clarify" ? undefined : /[가-힣]/.test(request)
        ? `현재 ${observed}. 어디에서 어떤 결과가 달라져야 하나요?`
        : `Current behavior: ${observed}. Where should the result differ, and how?`;
      console.log(JSON.stringify({ action, candidates: found, observed, gap, question, variations: values.variations }, null, values.json ? 0 : 2));
      return 0;
    }
    console.log(values.json ? JSON.stringify(found) : found.map(({ path, matched, exports }) => `${path}${exports.length ? ` (${exports.join(", ")})` : ""}: ${matched.join(", ") || "project term"}`).join("\n") || "nothing here matches the request");
  }
  return 0;
}

async function main(argv) {
  const [command, ...rest] = argv;
  if (command === "start" || command === "finish") {
    const options = { json: { type: "boolean" }, project: { type: "string" }, observed: { type: "string" }, variation: { type: "string", multiple: true } };
    if (command === "start") options.gap = { type: "string" };
    else Object.assign(options, { suggest: { type: "string" }, base: { type: "string" }, timeout: { type: "string" } });
    const { values, positionals } = parseArgs({ args: rest, allowPositionals: command === "start", options });
    values.variations = values.variation?.map(variation);
    if (values.project) process.chdir(values.project);
    const repo = repository(values);
    const harness = load(repo);
    if (command === "start") return describeProject(command, repo, harness, positionals, values);
    return finish(repo, harness, values);
  }
  if (!["check", "direction", "why", "test", "map", "graph", "existing"].includes(command)) throw new UsageError(USAGE);
  const { values, positionals } = parseArgs({ args: rest, allowPositionals: command === "map" || command === "existing", options: { path: { type: "string", multiple: true }, rerun: { type: "boolean" }, timeout: { type: "string" }, base: { type: "string" }, json: { type: "boolean" }, committed: { type: "boolean" }, staged: { type: "boolean" }, ref: { type: "string", multiple: true }, heads: { type: "boolean" }, tags: { type: "boolean" }, mirror: { type: "boolean" }, "git-dir": { type: "string" }, "work-tree": { type: "string" }, project: { type: "string" } } });
  if (values.project) process.chdir(values.project);
  if (command === "direction") return checkDirection(values);
  const repo = repository(values);
  if (command === "graph") return graphIndex(repo);
  if (command === "test") return checkTests(repo, values);
  const harness = load(repo);
  if (command === "map" || command === "existing") return describeProject(command, repo, harness, positionals, values);
  if (command === "why") {
    console.log(packet(repo, harness));
    return 0;
  }
  const result = inspect(repo, harness);
  if (values.json) console.log(JSON.stringify(result));
  else {
    const { out, err } = report(result);
    if (err.length) console.error(err.join("\n"));
    console.log(out.join("\n"));
  }
  return result.blockers ? 1 : 0;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  if (!(error instanceof UsageError) && !String(error?.code).startsWith("ERR_PARSE_ARGS")) throw error;
  console.error(error.message);
  process.exitCode = 2;
}
