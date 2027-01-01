#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { deliveryIssues } from "./delivery.mjs";

class UsageError extends Error {}

/** @typedef {{gitDir: string, workTree: string} | null} Git */
/** @typedef {{profile: "product" | "feature", checks: string[]}} Delivery */
/** @typedef {{orders: {id:string, text:string}[], paths: string[], amendments: {path:string, reason:string}[], baseline: Record<string,string>, git: Git, head: string|null, delivery?: Delivery}} Scope */

/** @param {Git} config @param {string[]} args */
function git(config, ...args) {
  const flags = config ? ["--git-dir", config.gitDir, "--work-tree", config.workTree] : [];
  const r = spawnSync("git", [...flags, ...args], { encoding: "utf8" });
  return r.status === 0 ? r.stdout : null;
}

/** @param {Git} config */
function top(config) {
  const out = git(config, "rev-parse", "--show-toplevel");
  if (out === null) throw new UsageError("not a git work tree; pass --git-dir and --work-tree");
  return out.trim();
}

/** @param {Git} config */
const head = (config) => git(config, "rev-parse", "--verify", "-q", "HEAD")?.trim() || null;

// Porcelain v1 -z: "XY path\0", and renames/copies add "orig\0" after the entry.
/** @param {Git} config */
function dirtyPaths(config) {
  const out = git(config, "status", "--porcelain=v1", "-uall", "-z");
  if (out === null) throw new UsageError("git status failed");
  const tokens = out.split("\0");
  const paths = [];
  for (let i = 0; i < tokens.length; i++) {
    const entry = tokens[i];
    if (!entry) continue;
    paths.push(entry.slice(3));
    if (/[RC]/.test(entry.slice(0, 2))) paths.push(tokens[++i]);
  }
  return paths;
}

/** @param {Git} config @param {string|null} since */
function committedPaths(config, since) {
  if (!head(config)) return [];
  const out = since ? git(config, "diff", "--name-only", "--no-renames", "-z", since, "HEAD") : git(config, "ls-tree", "-r", "--name-only", "-z", "HEAD");
  return (out ?? "").split("\0").filter(Boolean);
}

/** @param {string} root @param {string} path */
function hash(root, path) {
  try {
    return createHash("sha256").update(readFileSync(join(root, path))).digest("hex");
  } catch (error) {
    if (error instanceof Error && "code" in error) {
      if (error.code === "ENOENT") return "deleted";
      if (error.code === "EISDIR") return "dir";
    }
    throw error;
  }
}

// "**" crosses directories, "*" and "?" stay inside one, a trailing "/" means everything below.
/** @param {string} glob */
function globToRegExp(glob) {
  let source = "";
  const g = glob.replace(/^\.\//, "").replace(/\/$/, "/**");
  for (let i = 0; i < g.length; i++) {
    if (g.startsWith("**/", i)) { source += "(?:.*/)?"; i += 2; }
    else if (g.startsWith("**", i)) { source += ".*"; i += 1; }
    else if (g[i] === "*") source += "[^/]*";
    else if (g[i] === "?") source += "[^/]";
    else source += g[i].replace(/[\\^$.|+()[\]{}]/g, "\\$&");
  }
  return new RegExp(`^${source}$`);
}

/** @param {string} text */
const words = (text) => text.toLowerCase().replace(/\s+/g, " ").trim();

// A line answers its order only if it quotes the order's opening words, so swapped answers fail.
/** @param {string} text @param {Scope["orders"]} orders @param {Delivery|undefined} delivery */
function reportOffenders(text, orders, delivery) {
  const count = orders.length;
  const offenders = [];
  const seen = new Set();
  let last = 0;
  for (const line of text.split("\n")) {
    const match = /^\s*(?:-\s+)?O(\d+)\b/.exec(line);
    if (!match) continue;
    const n = Number(match[1]);
    if (n < 1 || n > count) offenders.push(`report: O${n} is not an order`);
    else if (seen.has(n)) offenders.push(`report: O${n} repeated`);
    else if (n < last) offenders.push(`report: O${n} out of order`);
    else if (!/\b(?:VERIFIED|INFERRED|UNKNOWN|BLOCKED)\b/.test(line)) offenders.push(`report: O${n} has no VERIFIED, INFERRED, UNKNOWN or BLOCKED label`);
    else if (delivery && !verifiedOrder(line, orders[n - 1].text)) offenders.push(`report: O${n} is not verified`);
    else if (!words(line).includes(words(orders[n - 1].text).slice(0, 40).trim())) offenders.push(`report: O${n} does not quote its order ("${orders[n - 1].text.slice(0, 40)}")`);
    seen.add(n);
    last = Math.max(last, n);
  }
  for (let n = 1; n <= count; n++) if (!seen.has(n)) offenders.push(`report: O${n} missing`);
  return offenders;
}

/** @param {string} line @param {string} order */
function verifiedOrder(line, order) {
  const body = line.replace(/^\s*(?:-\s+)?O\d+\s*:\s*/, "").trim();
  return body === `${order} VERIFIED` || (/\|\s*VERIFIED$/.test(body) && !/\b(?:INFERRED|UNKNOWN|BLOCKED|NOT VERIFIED)\b/.test(body));
}

/** @param {string} file @param {Scope} state */
function receipt(file, state) {
  if (!state.delivery) return "";
  const key = createHash("sha256").update(JSON.stringify([file, state.head, state.orders, state.delivery])).digest("hex").slice(0, 16);
  return `${state.delivery.profile} (${state.delivery.checks.length} checks) ${key}`;
}

/** @param {{delivery?:string, journey?:string[], require?:string[], order?:string[]}} values @returns {Delivery} */
function acceptance(values) {
  const profile = values.delivery;
  const journeys = values.journey ?? [];
  const extra = values.require ?? [];
  if (profile !== "product" && profile !== "feature") throw new UsageError("--delivery needs product or feature");
  if (journeys.length !== values.order?.length || new Set(journeys).size !== journeys.length)
    throw new UsageError("supply one distinct --journey ID per order, in order");
  if (![...journeys, ...extra].every(id => /^[a-z][a-z0-9_-]*$/.test(id))) throw new UsageError("use lowercase check IDs without spaces");
  const base = profile === "product" ? ["setup", "configure", "operate", "deploy", "recover"] : ["regression"];
  const checks = [...new Set([...base, ...extra, ...journeys.flatMap(id => [`${id}:success`, `${id}:failure`])])];
  return { profile, checks };
}

/** @param {string|undefined} runner @param {Git} config @param {Delivery} delivery @param {string} root @param {string} file @param {string} report */
function verifyDelivery(runner, config, delivery, root, file, report) {
  if (!runner) return ["supply --runner with the trusted project verifier's absolute path"];
  if (!isAbsolute(runner)) throw new UsageError("--runner must be absolute");
  const snapshot = () => JSON.stringify([head(config), ...dirtyPaths(config).sort()
    .map(path => [path, hash(root, path)]), hash("", file), hash("", report), hash("", runner)]);
  const before = snapshot();
  const node = runner.endsWith(".mjs");
  const child = spawnSync(node ? process.execPath : runner, node ? [runner] : [], {
    cwd: root, encoding: "utf8", input: JSON.stringify(delivery), timeout: 180_000, killSignal: "SIGKILL",
  });
  if (child.error || child.status !== 0) return [`verifier stopped: ${child.error?.message ?? child.signal ?? child.status}`];
  if (snapshot() !== before) return ["project or report changed during verification"];
  let rows;
  try {
    rows = JSON.parse(child.stdout);
  } catch {
    return ["verifier did not return JSON"];
  }
  return deliveryIssues(rows, new Set(delivery.checks)) ?? ["expected an array of check records"];
}

/** @param {string[]} argv */
function main(argv) {
  const [command, ...rest] = argv;
  if (command === "--help") {
    console.log(`scope.mjs init --slug S --order TEXT... --path GLOB... [--git-dir D --work-tree W]
               [--delivery product|feature --journey ID... [--require ID...]]
scope.mjs amend --slug S --path GLOB --reason WHY
scope.mjs check --slug S [--report FILE] [--runner ABSOLUTE_PATH]
Delivery requires one journey per order, a verified report and an explicit trusted runner.
Exit 0 passed, 1 incomplete, 2 usage or setup error.`);
    return 0;
  }
  let values;
  try {
    ({ values } = parseArgs({
      args: rest,
      options: {
        slug: { type: "string" },
        order: { type: "string", multiple: true },
        path: { type: "string", multiple: true },
        reason: { type: "string" },
        report: { type: "string" },
        delivery: { type: "string" },
        journey: { type: "string", multiple: true },
        require: { type: "string", multiple: true },
        runner: { type: "string" },
        "git-dir": { type: "string" },
        "work-tree": { type: "string" },
      },
    }));
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
  if (!values.slug || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(values.slug)) throw new UsageError("--slug must be a plain name");
  const dir = resolve(".omo", "max-build", values.slug);
  const file = join(dir, "scope.json");
  const defining = values.delivery !== undefined || values.journey || values.require;
  if (command !== "init" && defining) throw new UsageError("delivery checks are frozen at init");
  if (command !== "check" && values.runner !== undefined) throw new UsageError("--runner is for check only");

  if (command === "init") {
    if (existsSync(file)) throw new UsageError(`${file} exists: the contract is frozen; widen it with amend`);
    if (!values.order?.length) throw new UsageError("init needs at least one --order");
    if (Boolean(values["git-dir"]) !== Boolean(values["work-tree"])) throw new UsageError("pass --git-dir and --work-tree together");
    const config = values["git-dir"] && values["work-tree"] ? { gitDir: resolve(values["git-dir"]), workTree: resolve(values["work-tree"]) } : null;
    const root = top(config);
    /** @type {Record<string, string>} */
    const baseline = {};
    for (const path of dirtyPaths(config).sort()) baseline[path] = hash(root, path);
    const state = {
      ...(defining && { delivery: acceptance(values) }),
      orders: values.order.map((text, i) => ({ id: `O${i + 1}`, text })),
      paths: values.path ?? [],
      amendments: [],
      baseline,
      git: config,
      head: head(config),
    };
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`);
    console.log(`scope frozen: ${state.orders.length} orders, ${state.paths.length} paths, ${Object.keys(baseline).length} pre-existing changes`);
    if (state.delivery) console.log(`delivery required: ${receipt(file, state)}\nchecks: ${state.delivery.checks.join(", ")}`);
    return 0;
  }

  if (!existsSync(file)) throw new UsageError(`${file} missing: run init first`);
  /** @type {Scope} */
  const state = JSON.parse(readFileSync(file, "utf8"));

  if (command === "amend") {
    if (!values.path?.length) throw new UsageError("amend needs --path");
    if (!values.reason?.trim()) throw new UsageError("amend needs a non-empty --reason");
    for (const path of values.path) state.amendments.push({ path, reason: values.reason.trim() });
    writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`);
    console.log(`scope amended: ${values.path.join(", ")}`);
    return 0;
  }

  if (command === "check") {
    if (state.delivery) console.log(`delivery required: ${receipt(file, state)}`);
    if (values.runner !== undefined && !state.delivery) throw new UsageError("no delivery profile was frozen");
    const root = top(state.git);
    const own = dir + sep;
    const globs = [...state.paths, ...state.amendments.map((a) => a.path)].map(globToRegExp);
    const committed = new Set(committedPaths(state.git, state.head));
    const candidates = new Set([...dirtyPaths(state.git), ...committed, ...Object.keys(state.baseline)]);
    const changed = [...candidates]
      .filter((path) => !join(root, path).startsWith(own))
      .filter((path) => committed.has(path) || !(path in state.baseline) || hash(root, path) !== state.baseline[path])
      .sort();
    const offenders = changed.filter((path) => !globs.some((re) => re.test(path))).map((path) => `out of scope: ${path}`);
    if (values.report) {
      if (!existsSync(values.report)) throw new UsageError(`report ${values.report} missing`);
      offenders.push(...reportOffenders(readFileSync(values.report, "utf8"), state.orders, state.delivery));
    } else if (state.delivery) {
      offenders.push("delivery needs --report");
    }
    if (state.delivery && values.report && !offenders.length)
      offenders.push(...verifyDelivery(values.runner, state.git, state.delivery, root, file, values.report));
    if (offenders.length) {
      if (state.delivery) console.error(`delivery failed: ${state.delivery.profile}`);
      console.error(offenders.join("\n"));
      return 1;
    }
    console.log(`scope ok: ${changed.length} files, ${state.orders.length} orders`);
    if (state.delivery) console.log(`delivery ok: ${receipt(file, state)}`);
    return 0;
  }

  throw new UsageError("command must be init, amend or check");
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  if (!(error instanceof UsageError)) throw error;
  console.error(`scope: ${error.message}`);
  process.exitCode = 2;
}
