#!/usr/bin/env node
// orchestrations helper: the big-model gate, picking a child's model from the OmO categories, launching a child
// OmO session in a Herdr pane or tab, and collecting the children's reports. Node builtins only, so the skill
// folder works when copied alone.
//   node orch.mjs gate [--model <id>]
//   node orch.mjs categories [--config <omo.jsonc>]
//   node orch.mjs place [--exclude <runner,...>] [--runners <config.json>] [--metrics <file>] [--json]
//   node orch.mjs status --run <dir> [--wait] [--timeout <seconds>]
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { cpus, freemem, homedir, loadavg, tmpdir, totalmem } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { canonicalConfig, categoryName, modelConfigPath, runnerConfigPath } from "./config.mjs";
import { probeFleet, runnerArgs, runnerModel, runnerSetup } from "./runner-policy.mjs";

// The models allowed to orchestrate. Matched on the model id after its provider prefix and before a
// ":<thinking>" suffix, as a whole word, so "claude-fable-5-1" and "cpa/gpt-6.3-astra:high" pass while
// "fabled-7b" and "astra-proxy/claude-haiku-4" do not.
const BIG = /(?:^|[-_.])(astra|fable|mythos)(?:$|[-_.])/i;
const JOB_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
const STATES = ["done", "blocked", "failed"];
// unspecified-low is OmO's category for moderate work; its chain is where efficient models sit.
const DEFAULT_CATEGORY = "unspecified-low";

// Started from a git hook or alias, GIT_DIR and GIT_WORK_TREE may name another repository than --cwd's.
for (const key of Object.keys(process.env)) if (/^GIT_(?:DIR|WORK_TREE|INDEX_FILE|PREFIX|COMMON_DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE)$/.test(key)) delete process.env[key];

class Failure extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
const fail = (code, message) => { throw new Failure(code, message); };

function flags(args) {
  const out = { _: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith("--")) out._.push(a);
    else if (["--dry-run", "--wait", "--json", "--apply", "--release", "--reject"].includes(a)) out[a.slice(2)] = true;
    else if (i + 1 < args.length) out[a.slice(2)] = args[++i];
    else fail(2, `${a} needs a value`);
  }
  return out;
}

const modelId = (model) => String(model ?? "").split("/").pop().split(":")[0].trim();
const isBig = (model) => BIG.test(modelId(model));

function gate(f) {
  const id = modelId(f.model ?? process.env.PI_MODEL);
  if (!id) fail(2, "DENY unknown model: set --model or PI_MODEL");
  if (!isBig(id)) fail(2, `DENY ${id}: orchestrations runs only on Astra, Fable or Mythos; switch model (/model) or do the task without this skill`);
  console.log(`ALLOW ${id}`);
}

// JSONC as OmO writes it: // and /* */ comments and trailing commas, never inside strings.
function parseJsonc(text) {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 1;
    } else if (c === "," && /^\s*[}\]]/.test(text.slice(i + 1, i + 200))) {
      continue;
    } else out += c;
  }
  return JSON.parse(out);
}

function omoConfig(f) {
  const path = modelConfigPath(f.config);
  if (!existsSync(path)) return undefined;
  try {
    return canonicalConfig(parseJsonc(readFileSync(path, "utf8")));
  } catch (error) {
    fail(2, `cannot read ${path}: ${error.message}`);
  }
}

// A category entry is an alias from the config's "models" map, a literal "provider/id", or { model, reasoning }.
function spec(entry, config) {
  const found = typeof entry === "string" ? (config?.models?.[entry] ?? { model: entry }) : entry;
  const s = typeof found === "string" ? { model: found } : found;
  return s?.model ? `${s.model}${s.reasoning ? `:${s.reasoning}` : ""}` : undefined;
}

const chainOf = (config, name) => (config?.categories?.[name]?.models ?? []).map((e) => spec(e, config)).filter(Boolean);

function childModel(f) {
  const config = omoConfig(f);
  if (f.model) {
    const model = config?.models?.[f.model] ? spec(f.model, config) : f.model;
    if (isBig(model)) fail(2, `children run on a smaller model than the orchestrator; ${modelId(model)} is a big model`);
    // A bare model id runs on the orchestrator's own provider, the one this machine is signed in to.
    return { model: model.includes("/") || !process.env.PI_PROVIDER ? model : `${process.env.PI_PROVIDER}/${model}` };
  }
  const category = categoryName(f.category ?? DEFAULT_CATEGORY);
  if (!config) fail(2, `no OmO config at ${modelConfigPath(f.config)} to read category ${category} from; pass --model or --config`);
  if (!config.categories?.[category]) fail(2, `no category ${category}; known: ${Object.keys(config.categories ?? {}).join(", ")}`);
  const model = chainOf(config, category).find((m) => !isBig(m));
  if (!model) fail(2, `category ${category} lists only big models (${chainOf(config, category).join(", ")}); pick another category or pass --model`);
  return { model, category };
}

// Every category with the model a native child task would start on (the chain's first) and the model the
// launcher gives a pane or tab child (the first that is not a big model).
function categories(f) {
  const config = omoConfig(f);
  for (const name of Object.keys(config?.categories ?? {})) {
    const chain = chainOf(config, name);
    const child = chain.find((m) => !isBig(m));
    console.log(`${name}\ttask=${chain[0] ?? "none"}${chain[0] && isBig(chain[0]) ? " (big)" : ""}\tchild=${child ?? "none"}`);
  }
  console.log(`runner\twhere=runner\tmodel=${runnerModel}`);
}

function herdr(args) {
  const r = spawnSync("herdr-app", args, { encoding: "utf8", timeout: 30000 });
  if (r.error?.code === "ENOENT") fail(3, "Herdr is not available here: launch this job as a native child task instead");
  if (r.status !== 0) fail(4, `herdr-app ${args.join(" ")} failed: ${(r.stderr || r.stdout || String(r.error)).trim()}`);
  return r.stdout;
}

// The orchestrator's own pane and space. Herdr's defaults follow what the window shows, which may be
// another project's space, so children are always placed relative to the orchestrator's own terminal.
function ownPlace() {
  const terminal = process.env.HC_TERMINAL_ID;
  if (!terminal) fail(3, "Herdr is not available here (no HC_TERMINAL_ID): launch this job as a native child task instead");
  const ls = JSON.parse(herdr(["ls"]));
  for (const space of ls.spaces ?? []) for (const tab of space.tabs ?? []) for (const t of tab.terminals ?? []) if (t.terminal === terminal) return { pane: t.pane, space: space.id, spaceName: space.name };
  fail(3, `terminal ${terminal} is not in this Herdr window: launch this job as a native child task instead`);
}

// ---- Runners: other machines added to Herdr (`hc machine`), so their children show in Herdr.app like local
// ones. Each job gets a disposable sandbox on the runner: its own checkout, home, temp files and sessions, with
// no skills, extensions, MCPs or memory (a Goldfish worker), and its changes come back as one patch.

const RUN_ID = /^[a-z0-9][a-z0-9-]{0,47}$/;
const BLOCKED_MCPS = { mcpServers: { _ast_grep: { enabled: false }, context7: { enabled: false }, grep_app: { enabled: false } } };
// umask 077: OmO refuses credential files reached through group- or world-writable folders.
const SANDBOX = `set -eu
umask 077
job="$1"; shift
real="$HOME"
home="$job/sandbox-home"
agent="$home/.omo/agent"
if [ -e "$home" ]; then echo 'BLOCKED: runner home already exists; start a fresh job' >&2; exit 1; fi
mkdir -p "$agent" "$job/tmp" "$job/sessions"
# A fresh home would stop at OmO's first-run telemetry question, with nobody there to answer it.
printf '%s\\n' '{"memory":{"enabled":false},"enabled_skills":[],"telemetry":{"enabled":false}}' > "$home/.omo/omo.json"
if [ -d "$real/.omo/agent/bin" ]; then ln -s "$real/.omo/agent/bin" "$agent/bin"; fi
printf '%s\\n' '${JSON.stringify(BLOCKED_MCPS)}' > "$agent/mcp.json"
export PATH="$real/.local/bin:$real/.bun/bin:$PATH"
${runnerSetup}
export HOME="$home" TMPDIR="$job/tmp" XDG_CONFIG_HOME="$home/.config" XDG_CACHE_HOME="$home/.cache" XDG_DATA_HOME="$home/.local/share" XDG_STATE_HOME="$home/.local/state"
export OMO_HOME="$home/.omo" OMO_MEMORY_HOME="$home/.omo/memory" DO_NOT_TRACK=1
cd "$job/work"
if [ -f bun.lock ] || [ -f bun.lockb ]; then bun install --frozen-lockfile || true; fi
exec_runner_omo omo --no-approve --no-skills --no-extensions --no-prompt-templates --no-context-files --no-nested-agents --exclude-tools memory --omo-senpi-builtin-mcps-disabled --omo-senpi-ast-grep-disabled --omo-senpi-memory-disabled --omo-senpi-bundled-skills-disabled --session-dir "$job/sessions" "$@"`;

function runnerConfig(f) {
  const path = runnerConfigPath(f.runners);
  if (!existsSync(path)) return { path, runners: [], computeOnly: new Set(), heavy: {} };
  try {
    const c = JSON.parse(readFileSync(path, "utf8"));
    const all = Array.isArray(c.runners) ? c.runners : [];
    const computeOnly = new Set(all.filter((r) => r.computeVia).map((r) => r.name));
    for (const r of all) if (!computeOnly.has(r.name)) validateRoute(r.name, r.hcVia);
    return { path, runners: all.filter((r) => !computeOnly.has(r.name)), computeOnly, heavy: c.heavy ?? {} };
  } catch (error) {
    fail(2, `cannot read ${path}: ${error.message}`);
  }
}

const registrationTarget = (r) => r.host ?? (r.user && r.ip ? `${r.user}@${r.ip}` : (r.ip ?? r.name));

function duplicateRunners(runners) {
  const owners = new Map();
  const duplicates = new Set();
  for (const runner of runners) {
    const addresses = [registrationTarget(runner), runner.ip].filter(Boolean)
      .map(s => s.trim().split("@").pop().toLowerCase().replace(/\.$/, ""));
    for (const key of new Set([`name:${runner.name}`, ...addresses.map(s => `host:${s}`)])) {
      const owner = owners.get(key);
      if (owner !== undefined) {
        duplicates.add(owner);
        duplicates.add(runner.name);
      } else owners.set(key, runner.name);
    }
  }
  return duplicates;
}

function validateRoute(machine, via) {
  const valid = (value) => typeof value === "string" && /^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(value);
  if (!valid(machine) || (via !== undefined && (!valid(via) || via === machine))) fail(2, "invalid hc machine or hcVia gateway");
}

function execArgs({ machine, hcVia }, argv, { timeout = 120, input } = {}) {
  validateRoute(machine, hcVia);
  const hop = (name) => ["exec", "--on", name, "--timeout", String(timeout), ...(input !== undefined ? ["-i"] : []), "--"];
  return [...(hcVia ? [...hop(hcVia), "hc"] : []), ...hop(machine), ...argv];
}

function execute([file, ...args], { input, timeout = 120 } = {}) {
  const r = spawnSync(file, args, { input, timeout: (timeout + 10) * 1000, maxBuffer: 8 * 1024 * 1024 });
  if (!r.pid && ["ENOENT", "EACCES"].includes(r.error?.code)) fail(3, `${file} is not available here`);
  if (r.error?.code === "ENOBUFS" || r.stderr?.includes("[hc] output cut:")) fail(4, "incomplete hc output (8 MiB limit)");
  if (r.error || r.status !== 0) fail(4, `${file} failed (${r.error?.code ?? r.status ?? r.signal})`);
  return r.stdout;
}

const onMachine = (route, argv, options) => execute(["hc", ...execArgs(route, argv, options)], options);

function sendFile(l, name, bytes) {
  const size = 4 * 1024 * 1024;
  const path = `${l.remoteDir}/${name}`;
  for (let offset = 0; offset < Math.max(1, bytes.length); offset += size) {
    const input = bytes.subarray(offset, offset + size);
    const write = `umask 077 && cat ${offset ? ">>" : ">"} "$0" && test "$(wc -c < "$0")" -eq "$1"`;
    onMachine(l, ["sh", "-c", write, path, String(offset + input.length)], { input });
  }
}

function receive(l, command, timeout) {
  const trailer = randomUUID();
  const bytes = onMachine(l, ["sh", "-c", `${command} && printf %s "$2"`, l.remoteDir, l.base ?? "", trailer], { timeout });
  if (bytes.subarray(-trailer.length).toString() !== trailer) fail(4, "incomplete hc output (8 MiB limit); sandbox retained");
  return bytes.subarray(0, -trailer.length);
}

function controller({ hcVia }, argv, timeout = 30) {
  return hcVia ? ["hc", ...execArgs({ machine: hcVia }, argv, { timeout })] : argv;
}

// Herdr reaches a runner as an hc machine; add it the first time a job goes there.
function ensureMachine(runner) {
  const ls = JSON.parse(execute(controller(runner, ["hc", "machine", "ls", "--json"]), { timeout: 30 }));
  if (!Array.isArray(ls.machines)) fail(4, "invalid hc machine list");
  const machine = ls.machines.find((m) => m.name === runner.name);
  if (machine && machine.state !== "connected") fail(4, `machine ${runner.name} is not connected`);
  if (machine) return;
  if (runner.hcVia) fail(4, `missing machine ${runner.name} on ${runner.hcVia}; register it there before launch`);
  execute(["hc", "machine", "add", registrationTarget(runner), "--name", runner.name]);
}

// A git runner for the repository holding cwd, including a bare repository with a separate work tree.
function repo(cwd) {
  const q = (args) => spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).stdout?.trim() ?? "";
  const gitDir = q(["rev-parse", "--absolute-git-dir"]);
  if (!gitDir) fail(2, `${cwd} is not in a git repository: a runner job ships the repository with git`);
  const bare = q(["rev-parse", "--is-bare-repository"]) === "true";
  const root = bare ? cwd : q(["rev-parse", "--show-toplevel"]);
  const base = bare ? ["--git-dir", gitDir, "--work-tree", root] : ["-C", root];
  const git = (args, opts = {}) => {
    const r = spawnSync("git", [...base, ...args], { encoding: "utf8", maxBuffer: 1 << 30, ...opts });
    if (r.status !== 0) fail(4, `git ${args[0]} failed: ${(r.stderr || r.stdout).trim()}`);
    return r.stdout.trim();
  };
  return { root, git, base };
}

// One commit of the working tree as it is now (tracked and untracked files, minus ignored ones and the
// orchestrator's own state), written to a bundle. The person's index, branches and stash are untouched.
function snapshot(cwd, job, bundle) {
  const { git } = repo(cwd);
  const scratch = mkdtempSync(join(tmpdir(), "orch-index-"));
  const env = { ...process.env, GIT_INDEX_FILE: join(scratch, "index"), GIT_AUTHOR_NAME: "orchestrations", GIT_AUTHOR_EMAIL: "orchestrations@localhost", GIT_COMMITTER_NAME: "orchestrations", GIT_COMMITTER_EMAIL: "orchestrations@localhost" };
  const ref = `refs/orch/${job}-${process.pid}`;
  try {
    git(["read-tree", "HEAD"], { env });
    git(["add", "-A"], { env });
    git(["rm", "-r", "-q", "--cached", "--ignore-unmatch", "--", ".omo", ".senpi", ".agents", ".mcp.json"], { env });
    const commit = git(["commit-tree", git(["write-tree"], { env }), "-p", "HEAD", "-m", `orchestrations snapshot for ${job}`], { env });
    git(["update-ref", ref, commit]);
    git(["bundle", "create", "-q", bundle, ref]);
    return { commit, ref };
  } finally {
    spawnSync("git", [...repo(cwd).base, "update-ref", "-d", ref]);
    rmSync(scratch, { recursive: true, force: true });
  }
}

const childTask = (report) => `Do the job in the attached brief. When it is finished, write ${report}; its first line must be STATUS: done, STATUS: blocked or STATUS: failed.`;

function claimPaths(machine) {
  const root = join(homedir(), ".omo", "orchestrations", "claims");
  return [join(root, `@${createHash("sha256").update(machine).digest("hex")}.claim`), join(root, `${encodeURIComponent(machine)}.claim`)];
}

function claimWorker(machine, job) {
  const [path, legacy] = claimPaths(machine);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  if (existsSync(legacy) && readdirSync(legacy).length) fail(2, `${machine} already has a job at ${legacy}`);
  const draft = mkdtempSync(join(dirname(path), ".draft-"));
  const token = randomUUID();
  try {
    writeFileSync(join(draft, token), JSON.stringify({ worker: machine, job, token, claimedAt: new Date().toISOString() }), { mode: 0o600 });
    renameSync(draft, path);
    return token;
  } catch (error) {
    if (existsSync(path)) fail(2, `${machine} already has a job at ${path}`);
    throw error;
  } finally {
    rmSync(draft, { recursive: true, force: true });
  }
}

function checkClaim(l, dir, release = false) {
  if (!Object.hasOwn(l, "claim")) return;
  if (typeof l.claim !== "string" || !/^[a-f0-9-]{36}$/.test(l.claim)) fail(4, "invalid claim token");
  for (const path of claimPaths(l.machine)) {
    const file = join(path, l.claim);
    if (!existsSync(file)) continue;
    const owner = JSON.parse(readFileSync(file, "utf8"));
    if (owner.worker !== l.machine || realpathSync(owner.job) !== realpathSync(dir) || (Object.hasOwn(owner, "token") && owner.token !== l.claim)) fail(4, "worker claim changed");
    if (release) {
      rmSync(file);
      try { rmdirSync(path); } catch (error) {
        if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(error.code)) throw error;
      }
    }
    return;
  }
  if (!l.sandboxDeleted) fail(4, "missing worker claim; leaving sandbox intact");
}

function saveFile(path, data) {
  const draft = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(draft, data, { mode: 0o600 });
    renameSync(draft, path);
  } finally {
    rmSync(draft, { force: true });
  }
}

function checkSandbox(remote) {
  if (!/^\/.+\/orch\/[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9-]*$/.test(remote) || remote.split("/").includes("..")) fail(4, "refusing unexpected sandbox path");
}

function deleteSandbox(l) {
  checkSandbox(l.remoteDir);
  onMachine(l, ["sh", "-c", 'rm -rf -- "$0" && test ! -e "$0" && test ! -L "$0" && { rmdir "${0%/*}" 2>/dev/null && rmdir "${0%/*/*}" 2>/dev/null; true; }', l.remoteDir]);
}

function launchRunner(f, { dir, brief }) {
  if (f.model !== undefined || (f.category !== undefined && f.category !== "runner")) {
    fail(2, "--where runner uses only --category runner; omit --model and other categories");
  }
  const model = runnerModel;
  const runId = basename(resolve(f.run));
  if (!RUN_ID.test(runId)) fail(2, `run folder name ${runId} must be 1-48 of a-z 0-9 - (it names the runner's job folder)`);
  if (!f.to) fail(2, "--to <runner> is required with --where runner; `orch.mjs place` picks one");
  const config = runnerConfig(f);
  if (config.computeOnly.has(f.to)) fail(2, `${f.to} is compute-only (computeVia): run commands there with compute.mjs; no AI job can launch on it`);
  const runner = config.runners.find((r) => r.name === f.to);
  if (!runner) fail(2, `no runner ${f.to} in ${config.path}; known: ${config.runners.map((r) => r.name).join(", ") || "none"}`);
  if (duplicateRunners(config.runners).has(runner.name)) fail(2, "duplicate runner name, host or IP");
  const cwd = resolve(f.cwd ?? process.cwd());
  const name = `orch-${f.job}`;
  // A second launch would empty the folder a live child is still writing to.
  const path = join(dir, "launch.json");
  const previous = existsSync(path) ? readFileSync(path) : undefined;
  if (previous && !JSON.parse(previous).released) fail(2, `${f.job} is already running on a runner; collect --release it first, or re-brief as a new job id`);
  const space = (remote) => ({
    name: `${name} @ ${runner.name}`, machine: runner.name, folder: `${remote}/work`, focus: false,
    argv: ["sh", "-c", SANDBOX, "orch", remote, ...runnerArgs, `@${remote}/brief.md`, childTask(`${remote}/report.md`)],
  });
  const open = (remote) => controller(runner, ["herdr-app", "do", "space.new", JSON.stringify(space(remote))]);
  if (f["dry-run"]) return console.log(JSON.stringify({ argv: open(`<runner home>/orch/${runId}/${f.job}`) }));
  const l = { where: "runner", machine: runner.name, hcVia: runner.hcVia, model, category: "runner", name, cwd, claim: claimWorker(runner.name, dir) };
  let scratch, attempted = false;
  const archives = [];
  try {
    ensureMachine(runner);
    const home = onMachine(l, ["sh", "-c", 'printf %s "$HOME"']).toString().trim();
    const remote = `${home}/orch/${runId}/${f.job}`;
    checkSandbox(remote);
    scratch = mkdtempSync(join(tmpdir(), "orch-bundle-"));
    const bundle = join(scratch, "src.bundle");
    const { commit, ref } = snapshot(cwd, f.job, bundle);
    // Private folders: OmO refuses credentials reached through a group- or world-writable folder.
    onMachine(l, ["sh", "-c", 'umask 077 && mkdir -p "${0%/*}" && chmod 700 "${0%/*/*}" "${0%/*}" && mkdir "$0"', remote]);
    l.remoteDir = remote;
    sendFile(l, "src.bundle", readFileSync(bundle));
    onMachine(l, ["sh", "-c", 'cd "$0" && git init -q work && git -C work fetch -q ../src.bundle "$1:refs/heads/orch" && git -C work checkout -q orch && rm src.bundle', remote, ref]);
    sendFile(l, "brief.md", readFileSync(brief));
    const id = randomUUID();
    if (previous) for (const [stem, ext] of [["changes", "patch"], ["report", "md"]]) {
      const old = join(dir, `${stem}.${ext}`);
      if (!existsSync(old)) continue;
      const backup = join(dir, `${stem}-${id}.${ext}`);
      renameSync(old, backup);
      archives.push({ old, backup });
    }
    l.base = commit;
    l.startedAt = new Date().toISOString();
    saveFile(path, JSON.stringify({ ...l, starting: true }, null, 2));
    attempted = true;
    l.herdr = execute(open(remote), { timeout: 30 }).toString().trim();
    if (!JSON.parse(l.herdr)?.terminal) fail(4, "missing Herdr terminal receipt");
    saveFile(path, JSON.stringify(l, null, 2));
    console.log(`LAUNCHED ${f.job} on ${runner.name} as ${name} on ${model}; Herdr space "${name} @ ${runner.name}"`);
  } catch (error) {
    if (attempted && error.code !== 3) fail(4, `CLAIM_KEPT ${runner.name}: a child may have started; reconcile before retrying`);
    if (l.remoteDir) {
      try { deleteSandbox(l); } catch (cleanup) {
        if (!(cleanup instanceof Failure)) throw cleanup;
        fail(4, `CLAIM_KEPT ${runner.name}: could not confirm cleanup of ${l.remoteDir}`);
      }
    }
    for (const { old, backup } of archives) renameSync(backup, old);
    if (attempted) {
      if (previous) saveFile(path, previous);
      else rmSync(path);
    }
    checkClaim(l, dir, true);
    throw error;
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
}

function readLaunch(run, job) {
  const path = join(resolve(run), job, "launch.json");
  if (!existsSync(path)) fail(2, `no launch record at ${path}`);
  return { path, launch: JSON.parse(readFileSync(path, "utf8")) };
}

// A runner job's report lives on the runner; mirror it into the run folder so status and the orchestrator read
// every job the same way. Copied again whenever it changes, so a report caught mid-write is corrected.
function mirrorRunnerReports(run) {
  for (const e of readdirSync(run, { withFileTypes: true })) {
    const lp = join(run, e.name, "launch.json");
    if (!e.isDirectory() || !existsSync(lp)) continue;
    let l;
    try { l = JSON.parse(readFileSync(lp, "utf8")); } catch { continue; }
    if (l.where !== "runner" || l.released) continue;
    try {
      const report = receive(l, 'cat "$0/report.md"', 20);
      const local = join(run, e.name, "report.md");
      if (report.length && (!existsSync(local) || !readFileSync(local).equals(report))) saveFile(local, report);
    } catch (error) {
      if (!(error instanceof Failure)) throw error;
      if (error.message.startsWith("incomplete hc output")) console.error(`${e.name}: ${error.message}; report not mirrored`);
    }
  }
}

function collect(f) {
  if (!f.run || !JOB_ID.test(f.job ?? "")) fail(2, "--run and --job are required");
  if (f.reject && (!f.release || f.apply)) fail(2, "--reject requires --release without --apply");
  const { path, launch: l } = readLaunch(f.run, f.job);
  if (l.where !== "runner") return console.log(`LOCAL ${f.job}: its changes are already in ${l.cwd}`);
  const dir = dirname(path);
  const patchPath = join(dir, "changes.patch");
  const checkpoint = (fields) => saveFile(path, JSON.stringify(Object.assign(l, fields), null, 2));
  const releasing = f.release && !l.released;
  const refresh = () => {
    const patch = receive(l, 'cd "$0/work" && git add -A && git diff --cached --binary "$1"', 300);
    const old = existsSync(patchPath) && readFileSync(patchPath);
    if (old && old.equals(patch)) return;
    if (old) saveFile(join(dir, `changes-${randomUUID()}.patch`), old);
    saveFile(patchPath, patch);
    if (old) fail(5, `PATCH ${patchPath} changed; previous version archived, review again`);
  };
  let placed;
  if (releasing) {
    validateRoute(l.machine, l.hcVia);
    checkSandbox(l.remoteDir);
    checkClaim(l, dir);
    if (l.starting || !l.herdr) fail(4, "CLAIM_KEPT: no verified launch receipt; recover without --release");
    placed = JSON.parse(l.herdr);
    if (!placed?.terminal) fail(4, "CLAIM_KEPT: missing terminal");
    if (l.cleanupReady && f.apply && !l.applied) fail(2, "retry cleanup with --release alone");
  }
  if (!l.released && !l.cleanupReady) refresh();
  if (releasing && !l.childEnded) {
    execute(controller(l, ["hc", "kill", placed.terminal]), { timeout: 30 });
    checkpoint({ childEnded: true });
    refresh();
  }
  if (!existsSync(patchPath)) fail(2, `${f.job} was released without a collected patch`);
  const patch = readFileSync(patchPath, "utf8");
  const files = [...patch.matchAll(/^diff --git a\/(\S+)/gm)].map((m) => m[1]);
  if (releasing && l.cleanupReady) console.log(`RESUMING ${f.job}: cleanup only`);
  else if (f.reject) console.log(`REJECTED ${f.job}: saved ${patchPath}`);
  else if (patch.length === 0) console.log(`EMPTY ${f.job}: the job changed no files`);
  else {
    // git apply resolves the patch's paths against the process's directory, even with --work-tree.
    const { base, root } = repo(l.cwd);
    const check = spawnSync("git", [...base, "apply", "--check", patchPath], { cwd: root, encoding: "utf8" });
    if (check.status !== 0) fail(5, `PATCH ${patchPath} (${files.join(", ")}) does not apply to ${l.cwd}: ${check.stderr.trim()}`);
    if (f.apply) {
      if (!l.released && !releasing) fail(2, "use --apply --release to verify the final patch");
      if (releasing) checkClaim(l, dir);
      const applied = spawnSync("git", [...base, "apply", patchPath], { cwd: root, encoding: "utf8" });
      if (applied.status !== 0) fail(5, `git apply ${patchPath} failed: ${applied.stderr.trim()}`);
      console.log(`APPLIED ${f.job}: ${files.join(", ")}`);
    } else console.log(`PATCH ${patchPath} applies cleanly: ${files.join(", ")}`);
  }
  if (releasing) {
    if (!l.cleanupReady) checkpoint({ cleanupReady: true, applied: Boolean(f.apply) });
    if (placed.space && !l.spaceClosed) {
      execute(controller(l, ["herdr-app", "do", "space.close", JSON.stringify({ id: placed.space, confirmed: true })]), { timeout: 30 });
      checkpoint({ spaceClosed: true });
    }
    if (!l.sandboxDeleted) {
      checkClaim(l, dir);
      deleteSandbox(l);
      checkpoint({ sandboxDeleted: true });
    }
    checkClaim(l, dir, true);
    checkpoint({ released: new Date().toISOString() });
    console.log(`RELEASED ${f.job}: deleted its sandbox on ${l.machine}${placed.space ? " and closed its Herdr space" : ""}`);
  }
}

// ---- Placement: this computer while it has room, else the runner with the most room.

function localMetrics() {
  let freePct;
  if (process.platform === "darwin") {
    const m = /free percentage:\s*(\d+)%/.exec(spawnSync("memory_pressure", ["-Q"], { encoding: "utf8", timeout: 10000 }).stdout ?? "");
    if (m) freePct = Number(m[1]);
  } else if (existsSync("/proc/meminfo")) {
    const info = readFileSync("/proc/meminfo", "utf8");
    const kb = (k) => Number(new RegExp(`^${k}:\\s+(\\d+)`, "m").exec(info)?.[1]);
    if (kb("MemTotal")) freePct = Math.round((100 * kb("MemAvailable")) / kb("MemTotal"));
  } else freePct = Math.round((100 * freemem()) / totalmem());
  let working = 0;
  const ls = spawnSync("hc", ["ls", "--json"], { encoding: "utf8", timeout: 20000 });
  try { working = (JSON.parse(ls.stdout).terminals ?? []).filter((t) => t.agent === "omo" && t.status === "working" && !String(t.address).includes("/")).length; } catch {}
  return { cores: cpus().length, load: loadavg()[0], ...(freePct !== undefined ? { freePct } : {}), working };
}

// Runners are often containers (Proxmox LXC), where /proc/loadavg is the whole host's load. The CPU the runner
// itself uses comes from its cgroup: CPU-microseconds spent over one second = cores busy. Without a cgroup
// counter, fall back to the load average.
const PROBE = `nproc; cut -d' ' -f1 /proc/loadavg; awk '/MemAvailable/{print int($2/1024)}' /proc/meminfo
processes=$(ps -eo args=) && [ -n "$processes" ] || exit 1
printf '%s\\n' "$processes" | awk '
  $1 ~ /(^|\\/)omo$/ { first = 2 }
  $1 ~ /(^|\\/)(node|bun)$/ && $2 ~ /(^|\\/)senpi\\/dist\\/bundle\\/cli\\.js$/ { first = 3 }
  first {
    if ($first !~ /^(host|daemon|app-server)$/ && $first !~ /^--internal-/ && $first !~ /\\.[cm]?[jt]s$/ && $0 !~ / (--mode +rpc|--print|-p)( |$)/) live++
    first = 0
  }
  END { print live + 0 }' || exit 1
u() { awk '/^usage_usec/{print $2}' /sys/fs/cgroup/cpu.stat 2>/dev/null; }
a=$(u); if [ -n "$a" ]; then sleep 1 && b=$(u) && [ -n "$b" ] && awk -v a="$a" -v b="$b" 'BEGIN{if (b<a) exit 1; printf "%.2f\\n", (b-a)/1000000}'; fi`;

function knownCapacity({ cores, busy, availMb, live }) {
  return Number.isSafeInteger(cores) && cores > 0 && Number.isFinite(busy) && busy >= 0
    && Number.isFinite(availMb) && availMb >= 0 && Number.isSafeInteger(live) && live >= 0;
}

function probeCapacity(out) {
  const fields = out.replace(/\r?\n$/, "").split(/\r?\n/);
  if (fields.length < 4 || fields.length > 5 || !fields.every(s => /^\d+(?:\.\d+)?$/.test(s)) || !/^\d+$/.test(fields[3])) return;
  const [cores, load, availMb, live, busy = load] = fields.map(Number);
  const capacity = { cores, busy, availMb, live };
  if (Number.isFinite(load) && knownCapacity(capacity)) return capacity;
}

function probeRunner(r) {
  return new Promise((done) => {
    const args = execArgs({ machine: r.name, hcVia: r.hcVia }, ["sh", "-c", PROBE], { timeout: 10 });
    const p = spawn("hc", args, { stdio: ["ignore", "pipe", "pipe"] });
    p.once("error", (error) => done({ name: r.name, up: false, error: error.code ?? "hc failed" }));
    let out = "", err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    const timer = setTimeout(() => p.kill(), 12000);
    p.on("close", (code) => {
      clearTimeout(timer);
      const capacity = probeCapacity(out);
      if (code !== 0 || err.includes("[hc] output cut:") || !capacity) done({ name: r.name, up: false, error: code === 0 ? "incomplete hc probe" : `hc exit ${code}` });
      else done({ name: r.name, up: true, ...capacity });
    });
  });
}

async function place(f) {
  const config = runnerConfig(f);
  const duplicates = duplicateRunners(config.runners);
  const metrics = f.metrics ? JSON.parse(readFileSync(resolve(f.metrics), "utf8")) : {
    local: localMetrics(),
    runners: await probeFleet(config.runners, r => duplicates.has(r.name)
      ? { name: r.name, up: false, error: "duplicate runner name, host or IP" }
      : probeRunner(r)),
  };
  const limit = Number(config.heavy.maxParallelLocal ?? 3);
  metrics.runners = metrics.runners.filter((r) => !config.computeOnly.has(r.name));
  const l = metrics.local;
  const busy = [];
  if (l.load / l.cores > 1) busy.push(`load ${l.load.toFixed(1)} on ${l.cores} cores`);
  if (l.freePct !== undefined && l.freePct < 20) busy.push(`${l.freePct}% memory free`);
  if (l.working >= limit) busy.push(`${l.working} OmO sessions working (limit ${limit})`);
  const exclude = new Set(String(f.exclude ?? "").split(",").filter(Boolean));
  const why = (r) => {
    if (duplicates.has(r.name)) return "duplicate runner name, host or IP";
    if (r.up !== true || r.error) return `down: ${r.error}`;
    if (!knownCapacity(r)) return "incomplete runner metrics";
    if (exclude.has(r.name)) return "already has a job this wave";
    if (r.busy > r.cores * 0.8) return "CPU over 80% busy";
    return r.availMb < 2048 ? "under 2048 MiB free" : "";
  };
  const fit = metrics.runners.filter((r) => !why(r)).sort((a, b) => a.live - b.live || a.busy / a.cores - b.busy / b.cores || b.availMb - a.availMb);
  const choice = busy.length === 0 ? { where: "host" } : fit[0] ? { where: "runner", runner: fit[0].name } : { where: "host", note: metrics.runners.length ? "no runner has room" : "no runners configured" };
  if (f.json) return console.log(JSON.stringify({ ...metrics, busy, choice }));
  console.log(`local: load ${l.load.toFixed(1)} on ${l.cores} cores, ${l.freePct ?? "?"}% memory free, ${l.working} OmO working -> ${busy.length ? `busy (${busy.join(", ")})` : "has room"}`);
  for (const r of metrics.runners) console.log(`runner ${r.name}: ${r.up ? `${r.busy} of ${r.cores} cores busy, ${r.availMb} MiB free, ${r.live} OmO running` : "unreachable"}${why(r) ? ` -> skipped (${why(r)})` : ""}`);
  console.log(choice.where === "runner" ? `PLACE runner ${choice.runner}` : `PLACE host${choice.note ? ` (${choice.note})` : ""}`);
}

export function powershellIn(cwd, child) {
  const quote = (text) => `'${text.replace(/['\u2018-\u201b]/g, "$&$&")}'`;
  const script = `Set-Location -LiteralPath ${quote(cwd)} -ErrorAction Stop; & ${child.map(quote).join(" ")}; exit $LASTEXITCODE`;
  return ["powershell.exe", "-NoLogo", "-NoProfile", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")];
}

function launch(f) {
  if (!f.run) fail(2, "--run is required");
  if (!JOB_ID.test(f.job ?? "")) fail(2, "job id must be 1-32 of a-z 0-9 - and start with a letter or digit");
  if (!["pane", "tab", "runner"].includes(f.where)) fail(2, "--where must be pane, tab or runner (a native child task needs no launcher)");
  if (f.model && f.category) fail(2, "pass --category or --model, not both");
  if (f.where !== "runner" && f.category === "runner") fail(2, "--category runner requires --where runner");
  const dir = join(resolve(f.run), f.job);
  const brief = join(dir, "brief.md");
  if (!existsSync(brief)) fail(2, `no brief at ${brief}: write it before launching`);
  if (f.where === "runner") return launchRunner(f, { dir, brief });
  const { model, category } = childModel(f);
  const report = join(dir, "report.md");
  const name = `orch-${f.job}`;
  const cwd = resolve(f.cwd ?? process.cwd());
  // The working directory and the task travel as separate argv entries, never through a shell string.
  // No --name: Herdr shows a session's name as its space's name, which would rename the orchestrator's space.
  const child = ["omo", "--model", model, `@${brief}`, childTask(report)];
  const argv = process.platform === "win32" ? powershellIn(cwd, child) : ["/bin/sh", "-c", 'cd "$0" && exec "$@"', cwd, ...child];
  const known = f.where === "tab" ? f.space : f.pane;
  const place = known || f["dry-run"] ? { pane: f.pane ?? "<own pane>", space: f.space ?? "<own space>" } : ownPlace();
  let call;
  if (f.where === "tab") {
    call = { argv: ["herdr-app", "do", "tab.new", JSON.stringify({ name, space: place.space, folder: cwd, argv, focus: false })] };
  } else {
    const pane = place.pane;
    // Herdr moves focus to a new split. Hand it back to the pane the person was looking at, which may be in
    // another space, not to the orchestrator's pane.
    const focused = f["dry-run"] ? "<focused pane>" : JSON.parse(herdr(["status"])).focused_pane;
    call = { argv: ["herdr-app", "do", "pane.split", JSON.stringify({ direction: "right", pane, argv })], ...(focused ? { restoreFocus: ["herdr-app", "do", "pane.focus", JSON.stringify({ pane: focused })] } : {}) };
  }
  if (f["dry-run"]) return console.log(JSON.stringify(call));
  const result = herdr(call.argv.slice(1)).trim();
  if (call.restoreFocus) herdr(call.restoreFocus.slice(1));
  const keep = place.spaceName ? { space: place.space, spaceName: place.spaceName } : {};
  writeFileSync(join(dir, "launch.json"), `${JSON.stringify({ where: f.where, model, ...(category ? { category } : {}), name, cwd, ...keep, startedAt: new Date().toISOString(), herdr: result }, null, 2)}\n`);
  console.log(`LAUNCHED ${f.job} in a ${f.where} as ${name} on ${model}`);
}

function readJobs(run) {
  const jobs = readdirSync(run, { withFileTypes: true }).filter((e) => e.isDirectory() && existsSync(join(run, e.name, "brief.md"))).map((e) => e.name).sort();
  if (jobs.length === 0) fail(2, `no jobs in ${run}: each job is a folder holding brief.md`);
  return jobs.map((job) => {
    const path = join(run, job, "report.md");
    if (!existsSync(path)) return { job, state: "pending" };
    const text = readFileSync(path, "utf8");
    const m = /^STATUS:\s*(\w+)$/.exec(text.split("\n", 1)[0].trim());
    return { job, text, state: m && STATES.includes(m[1].toLowerCase()) ? m[1].toLowerCase() : "malformed: first line must be STATUS: done|blocked|failed" };
  });
}

// Herdr renames a space after the folders of the terminals in it, so a child started in the orchestrator's
// space renames it. Put back the name each launch recorded. Best effort: no Herdr, no change.
function keepSpaceNames(run) {
  const want = new Map();
  for (const e of readdirSync(run, { withFileTypes: true })) {
    const path = join(run, e.name, "launch.json");
    if (!e.isDirectory() || !existsSync(path)) continue;
    try {
      const l = JSON.parse(readFileSync(path, "utf8"));
      if (l.space && l.spaceName && !want.has(l.space)) want.set(l.space, l.spaceName);
    } catch {}
  }
  if (want.size === 0) return;
  const ls = spawnSync("herdr-app", ["ls"], { encoding: "utf8", timeout: 10000 });
  if (ls.status !== 0) return;
  let spaces;
  try { spaces = JSON.parse(ls.stdout).spaces ?? []; } catch { return; }
  for (const s of spaces) {
    const name = want.get(s.id);
    if (name && s.name !== name) spawnSync("herdr-app", ["do", "space.rename", JSON.stringify({ id: s.id, name })], { timeout: 10000 });
  }
}

async function status(f) {
  if (!f.run) fail(2, "--run is required");
  const run = resolve(f.run);
  if (!existsSync(run)) fail(2, `no run folder at ${run}`);
  keepSpaceNames(run);
  mirrorRunnerReports(run);
  if (!f.wait) {
    const jobs = readJobs(run);
    for (const j of jobs) console.log(`${j.job}\t${j.state}`);
    const open = jobs.filter((j) => j.state === "pending").length;
    console.log(open ? `PENDING ${open}/${jobs.length}` : `ALL_REPORTED ${jobs.length}/${jobs.length}`);
    process.exit(open ? 1 : 0);
  }
  // For tool.monitor: one line per new or changed report, then a final line. A malformed report counts as
  // reported once it reads the same on two polls (a child may still be writing it), so the orchestrator wakes
  // and sends that job back instead of waiting forever; if the child then fixes it, the new state is reported.
  const deadline = Date.now() + Number(f.timeout ?? 7200) * 1000;
  const said = new Map();
  let lastText = new Map();
  for (;;) {
    const read = readJobs(run);
    const jobs = read.map((j) => (j.state.startsWith("malformed") && lastText.get(j.job) !== j.text ? { ...j, state: "pending" } : j));
    lastText = new Map(read.map((j) => [j.job, j.text]));
    for (const j of jobs) if (j.state !== "pending" && said.get(j.job) !== j.state) { said.set(j.job, j.state); console.log(`REPORTED ${j.job} ${j.state}`); }
    const open = jobs.filter((j) => j.state === "pending");
    if (open.length === 0) return console.log(`ALL_REPORTED ${jobs.length}/${jobs.length}`);
    if (Date.now() >= deadline) { console.log(`TIMEOUT pending: ${open.map((j) => j.job).join(", ")}`); process.exit(124); }
    await new Promise((r) => setTimeout(r, 2000));
    keepSpaceNames(run);
    mirrorRunnerReports(run);
  }
}

async function main([command, ...rest]) {
  const f = flags(rest);
  if (command === "gate") gate(f);
  else if (command === "categories") categories(f);
  else if (command === "place") await place(f);
  else if (command === "launch") launch(f);
  else if (command === "status") await status(f);
  else if (command === "collect") collect(f);
  else fail(2, "usage: orch.mjs gate|categories|place|launch|status|collect (see the header of this file)");
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Failure ? error.message : `orchestration failed: ${error.code ?? error.name}`);
  process.exitCode = error instanceof Failure ? error.code : 4;
}
