#!/usr/bin/env node
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import * as nodeModule from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inspect } from "node:util";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";

const DEFAULT_MAX_CASES = 1_000_000;
const LONGEST_TIMER_SECONDS = 2_147_483;
const USAGE = "usage: node prove.mjs declare <contract.json> | check <contract.json> [--timeout <seconds>]";

/** The check could not be made. It is neither a pass nor a counterexample. */
export class Refusal extends Error {}

const refuse = (message) => {
  throw new Refusal(message);
};
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const canonical = (value) => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
};
const isText = (value) => typeof value === "string" && value.trim() !== "";

function record(value, name, keys) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) refuse(`${name} must be an object`);
  for (const key of Object.keys(value)) if (!keys.includes(key)) refuse(`unknown key in ${name}: ${key}`);
  return value;
}

function reference(value, name) {
  const { module, export: exported } = record(value, name, ["module", "export"]);
  if (!isText(module)) refuse(`${name}.module must be a non-empty string`);
  if (!isText(exported)) refuse(`${name}.export must be a non-empty string`);
  return { module, export: exported };
}

function domainOf(domain, maxCases) {
  if (!Array.isArray(domain) || domain.length === 0) refuse("domain must be a non-empty array");
  const names = new Set();
  for (const variable of domain) {
    const { name, values } = record(variable, "domain entry", ["name", "values"]);
    if (!isText(name)) refuse("domain name must be a non-empty string");
    if (names.has(name)) refuse(`duplicate name in domain: ${name}`);
    names.add(name);
    if (!Array.isArray(values) || values.length === 0) refuse(`values of ${name} must be a non-empty array`);
    if (!isJson(values)) refuse(`values of ${name} must round-trip through JSON without loss`);
    if (new Set(values.map(canonical)).size !== values.length) refuse(`duplicate value in ${name}`);
  }
  const total = domain.reduce((product, variable) => product * BigInt(variable.values.length), 1n);
  if (total > BigInt(maxCases)) refuse(`the domain has ${total} cases, above maxCases ${maxCases}; shrink the domain`);
  return Number(total);
}

/** The file a module path names, so that links and other spellings of one file compare equal. */
function identity(path) {
  try {
    const { dev, ino } = statSync(path, { bigint: true });
    return `${dev}:${ino}`;
  } catch (error) {
    if (error.code === "ENOENT") return path;
    throw error;
  }
}

function read(path, what) {
  try {
    return readFileSync(path);
  } catch (error) {
    return refuse(`cannot read ${what} ${path}: ${error.message}`);
  }
}

function load(contractPath) {
  const bytes = read(contractPath, "contract");
  let raw;
  try {
    raw = JSON.parse(bytes.toString("utf8"));
  } catch (error) {
    refuse(`cannot read contract ${contractPath}: ${error.message}`);
  }
  const contract = record(raw, "contract", ["claim", "target", "subject", "invariant", "domain", "assumptions", "maxCases"]);
  const { claim, target, domain, assumptions, maxCases = DEFAULT_MAX_CASES } = contract;
  if (!isText(claim)) refuse("claim must be a non-empty string");
  if (target !== "model" && target !== "implementation") refuse('target must be "model" or "implementation"');
  if (!Array.isArray(assumptions) || assumptions.length === 0 || !assumptions.every(isText)) {
    refuse("assumptions must be a non-empty array of non-empty strings");
  }
  if (!Number.isSafeInteger(maxCases) || maxCases < 1) refuse("maxCases must be a positive integer");
  const subject = reference(contract.subject, "subject");
  const invariant = reference(contract.invariant, "invariant");
  const total = domainOf(domain, maxCases);

  const at = (module) => resolve(dirname(contractPath), module);
  const subjectPath = at(subject.module);
  const invariantPath = at(invariant.module);
  const invariantBytes = read(invariantPath, "invariant module");
  if (identity(invariantPath) === identity(subjectPath)) refuse("invariant and subject are the same file; the rule must be written apart from the code");
  const borrowed = /\b(?:import|require|getBuiltinModule)\b/.exec(invariantBytes.toString("utf8"));
  if (borrowed) refuse(`the invariant module must not import anything (it contains "${borrowed[0]}")`);

  const rule = { claim, target, subject, invariant, domain, assumptions, maxCases };
  return {
    ...rule,
    total,
    subjectPath,
    invariantPath,
    lock: sha256(Buffer.concat([Buffer.from(`${canonical(rule)}\0`), invariantBytes])),
    sha256: { contract: sha256(bytes), invariant: sha256(invariantBytes) },
  };
}

/** Writes the lock that fixes the rule. It never replaces one: changing a rule means deleting the lock in the open. */
export function declare(contractPath) {
  const { lock } = load(contractPath);
  const lockPath = `${contractPath}.lock`;
  try {
    writeFileSync(lockPath, `${lock}\n`, { flag: "wx" });
  } catch (error) {
    refuse(error.code === "EEXIST" ? `${lockPath} already exists; to change the rule, delete it and declare again` : error.message);
  }
  return lockPath;
}

function enumerate(data, timeout) {
  return new Promise((done, fail) => {
    const ticket = randomUUID();
    const worker = new Worker(new URL(import.meta.url), { workerData: { prove: data, ticket }, stdout: true });
    worker.stdout.on("data", (chunk) => process.stderr.write(chunk));
    let settled = false;
    const settle = (finish, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      finish(value);
      void worker.terminate();
    };
    const timer = setTimeout(() => settle(fail, new Refusal(`timed out after ${timeout}s`)), timeout * 1000);
    worker.on("message", (message) => {
      if (message?.ticket !== ticket) settle(fail, new Refusal("unexpected worker message"));
      else settle(done, message.result);
    });
    worker.on("error", (error) => settle(fail, new Refusal(error.message)));
    worker.on("exit", (code) => settle(fail, new Refusal(`the checked code ended the run without a result (exit ${code})`)));
  });
}

/** Runs every case. Returns exitCode 0 with the report or 1 with the counterexample; throws Refusal otherwise. */
export async function check(contractPath, { timeout = 60 } = {}) {
  if (!(timeout > 0 && timeout <= LONGEST_TIMER_SECONDS)) refuse(`timeout must be between 0 and ${LONGEST_TIMER_SECONDS} seconds`);
  const contract = load(contractPath);
  const lockPath = `${contractPath}.lock`;
  let locked;
  try {
    locked = readFileSync(lockPath, "utf8").trim();
  } catch (error) {
    refuse(error.code === "ENOENT" ? `no lock: run "declare" on the rule before checking it` : error.message);
  }
  if (locked !== contract.lock) refuse(`stale lock: the contract or the invariant changed after ${lockPath} was written`);

  const { claim, target, subject, invariant, domain, assumptions, total, subjectPath, invariantPath } = contract;
  const hashes = { ...contract.sha256, subject: sha256(read(subjectPath, "subject module")) };
  const result = await enumerate(
    { domain, total, hashes, subject: { path: subjectPath, export: subject.export }, invariant: { path: invariantPath, export: invariant.export } },
    timeout,
  );
  if (result.refusal) refuse(result.refusal);
  if (result.counterexample) {
    return { exitCode: 1, report: { status: "counterexample", target, claim, ...result.counterexample } };
  }
  if (result.executed !== total) refuse(`only ${result.executed} of ${total} cases were run`);
  const scope = target === "model" ? "model only: says nothing about any implementation" : "this exported function on the listed domain only";
  return {
    exitCode: 0,
    report: { status: "proved", target, claim, cases: { executed: result.executed, total }, sha256: hashes, assumptions, scope },
  };
}


/** True when JSON.stringify keeps the value as it is: no undefined, NaN, functions, class instances or cycles. */
function isJson(value, open = new Set()) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value) && !Object.is(value, -0);
  if (typeof value !== "object" || open.has(value) || JSON.isRawJSON?.(value)) return false;
  if ("toJSON" in value && !Object.hasOwn(value, "toJSON")) return false;
  const array = Array.isArray(value);
  const prototype = Object.getPrototypeOf(value);
  if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) return false;
  const keys = Reflect.ownKeys(value);
  if (array && keys.length !== value.length + 1) return false;
  open.add(value);
  const json = keys.every((key, index) => {
    if (array && key === "length") return index === value.length;
    if (typeof key !== "string" || (array && key !== String(index))) return false;
    const field = Object.getOwnPropertyDescriptor(value, key);
    return field.enumerable && isJson(field.value, open);
  });
  open.delete(value);
  return json;
}

async function exported({ path, export: name }) {
  const found = (await import(pathToFileURL(path).href))[name];
  if (typeof found !== "function") refuse(`no function export "${name}" in ${path}`);
  return found;
}

async function runCases({ domain, total, hashes, subject, invariant }) {
  const invariantFile = realpathSync(invariant.path);
  const invariantId = identity(invariantFile);
  let borrowed = false;
  const rejectBorrowing = () => refuse("the subject must not import the invariant, even through another module");
  const pending = new Map([
    [pathToFileURL(invariantFile).href, hashes.invariant],
    [pathToFileURL(realpathSync(subject.path)).href, hashes.subject],
  ]);
  if (pending.size !== 2) refuse("modules changed before execution");
  nodeModule.registerHooks({
    load(url, context, nextLoad) {
      const loaded = nextLoad(url, context);
      if (pending.has(url)) {
        if (loaded.source == null || sha256(loaded.source) !== pending.get(url)) refuse(`${url} changed before execution`);
        pending.delete(url);
      }
      return loaded;
    },
    resolve(specifier, context, nextResolve) {
      if (context.parentURL?.startsWith("file:") && fileURLToPath(context.parentURL) === invariantFile) {
        refuse(`the invariant module must not import anything (it asks for "${specifier}")`);
      }
      const resolved = nextResolve(specifier, context);
      if (resolved.url.startsWith("file:") && identity(fileURLToPath(resolved.url)) === invariantId &&
          !(context.parentURL === import.meta.url && pending.has(resolved.url))) {
        borrowed = true;
        rejectBorrowing();
      }
      return resolved;
    },
  });
  const holds = await exported(invariant);
  const run = await exported(subject);
  if (pending.size) refuse("modules changed before execution or their source could not be verified");

  const result = await evaluateDomain({ domain, total }, run, holds);
  if (borrowed) rejectBorrowing();
  return result;
}

export async function evaluateDomain({ domain, total }, run, holds) {
  let executed = 0;
  const odometer = domain.map(() => 0);
  while (executed < total) {
    const input = () => structuredClone(domain.map((variable, index) => variable.values[odometer[index]]));
    const failure = (reason, extra) => ({ counterexample: { case: executed + 1, input: input(), ...extra, reason } });
    let output;
    try {
      output = await run(...input());
    } catch (error) {
      return failure(`the subject threw: ${error?.message ?? error}`);
    }
    if (!isJson(output)) return failure("the output is not JSON data", { output: inspect(output, { customInspect: false }) });
    const text = JSON.stringify(output);
    let verdict;
    try {
      verdict = holds(input(), JSON.parse(text));
    } catch (error) {
      return failure(`the invariant threw: ${error?.message ?? error}`, { output: JSON.parse(text) });
    }
    if (verdict !== true) return failure("the invariant did not return true", { output: JSON.parse(text) });
    executed++;
    for (let index = domain.length - 1; index >= 0; index--) {
      odometer[index] = (odometer[index] + 1) % domain[index].values.length;
      if (odometer[index] !== 0) break;
    }
  }
  return { executed };
}


async function main(argv) {
  const [command, contractPath, ...rest] = argv;
  if (!contractPath) refuse(USAGE);
  if (command === "declare" && rest.length === 0) {
    process.stdout.write(`declared ${declare(resolve(contractPath))}\n`);
    return 0;
  }
  if (command === "check" && (rest.length === 0 || (rest.length === 2 && rest[0] === "--timeout"))) {
    const { exitCode, report } = await check(resolve(contractPath), rest.length ? { timeout: Number(rest[1]) } : {});
    process.stdout.write(`${JSON.stringify(report)}\n`);
    return exitCode;
  }
  return refuse(USAGE);
}

if (!isMainThread && workerData?.prove) {
  const { prove, ticket } = workerData;
  delete workerData.ticket;
  delete workerData.prove;
  const post = parentPort.postMessage.bind(parentPort);
  const reply = result => post({ ticket, result });
  runCases(prove).then(reply, error => reply({ refusal: String(error?.message ?? error) }));
} else if (isMainThread && process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      process.stderr.write(`prove: ${error instanceof Refusal ? error.message : error.stack}\n`);
      process.exitCode = 2;
    },
  );
}
