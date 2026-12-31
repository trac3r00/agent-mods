import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { checkPage } from "./apple-safari.mjs";

const usage = `node apple.mjs (--scheme NAME [--project PATH | --workspace PATH] | --url URL --expect TEXT) [--targets mac,iphone,ipad]`;
const families = new Map([["mac", "mac"], ["iphone", "iPhone"], ["ipad", "iPad"]]);

export function options(args) {
  const { values } = parseArgs({
    args, options: Object.fromEntries(["scheme", "project", "workspace", "url", "expect", "targets"].map(key => [key, { type: "string" }])),
  });
  const targets = (values.targets ?? "mac,iphone,ipad").split(",").map(key => families.get(key.toLowerCase()));
  if (targets.includes(undefined) || new Set(targets).size !== targets.length) throw new Error(usage);
  if (values.url !== undefined) {
    if (values.scheme || values.project || values.workspace || !values.expect?.trim()) throw new Error(usage);
    const url = URL.parse(values.url);
    if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password) {
      throw new Error("Supply an HTTP(S) URL without credentials");
    }
  } else if (!values.scheme?.trim() || values.expect !== undefined || (values.project && values.workspace)) {
    throw new Error(usage);
  }
  return { ...values, targets };
}

function xcrun(...args) {
  return execFileSync("xcrun", args, { encoding: "utf8", timeout: 120_000, maxBuffer: 8 * 1024 * 1024 }).trim();
}

function createDevice(family, simctl) {
  const { runtimes } = JSON.parse(simctl("list", "runtimes", "--json"));
  const available = runtimes.filter(r => r.isAvailable && r.identifier.startsWith("com.apple.CoreSimulator.SimRuntime.iOS-"));
  for (const runtime of available.sort((a, b) => b.version.localeCompare(a.version, "en", { numeric: true }))) {
    const type = runtime.supportedDeviceTypes.find(device => device.productFamily === family);
    if (!type) continue;
    const udid = simctl("create", `max-test-${randomUUID()}`, type.identifier, runtime.identifier);
    if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(udid)) throw new Error("simctl did not return a device UUID");
    return { family, udid, model: type.name, os: runtime.version };
  }
  throw new Error(`No available iOS runtime for ${family}. Check Xcode Settings > Components.`);
}

function simulator(...args) {
  return xcrun("simctl", ...args);
}

export async function matrix(targets, visit, simctl = simulator, signal, report) {
  const results = [];
  for (const family of targets) {
    signal?.throwIfAborted();
    let target = { family };
    let row;
    try {
      if (family !== "mac") target = createDevice(family, simctl);
      const evidence = await visit(target);
      row = { ...target, ok: true, evidence };
    } catch (error) {
      row = { ...target, ok: false, error: error.message };
    } finally {
      if (target.udid) {
        try {
          simctl("delete", target.udid);
        } catch (error) {
          row = { ...row, ok: false, cleanupError: error.message };
        }
      }
    }
    results.push(row);
    report?.(row);
    signal?.throwIfAborted();
  }
  return results;
}

export function testCounts({ result, passedTests, failedTests, skippedTests }) {
  if (result !== "Passed" || !(passedTests > 0) || failedTests !== 0) {
    throw new Error(`XCTest ${result}: ${passedTests} passed, ${failedTests} failed, ${skippedTests} skipped`);
  }
  return { passed: passedTests, skipped: skippedTests };
}

async function nativeTests({ scheme, workspace, project }, target, dir, signal) {
  const container = workspace ? ["-workspace", workspace] : project ? ["-project", project] : [];
  const bundle = join(dir, `${target.family}.xcresult`);
  const destination = target.udid ? `platform=iOS Simulator,id=${target.udid}` : "platform=macOS";
  const build = spawn("xcodebuild", [
    "test", ...container, "-scheme", scheme, "-destination", destination, "-resultBundlePath", bundle,
    "-derivedDataPath", join(dir, "DerivedData"), "-parallel-testing-enabled", "NO",
    "-disableAutomaticPackageResolution", "-skipPackageUpdates", "-quiet",
  ], { stdio: ["ignore", "inherit", "inherit"], timeout: 1_200_000 });
  const cancel = () => build.kill();
  signal.addEventListener("abort", cancel, { once: true });
  const [code, killed] = await once(build, "close").finally(() => signal.removeEventListener("abort", cancel));
  if (code !== 0) throw new Error(`xcodebuild failed (${killed ?? code}) for ${target.family}`);
  return testCounts(JSON.parse(xcrun("xcresulttool", "get", "test-results", "summary", "--path", bundle)));
}

async function safari({ url, expect }, target, signal) {
  if (target.udid) xcrun("simctl", "bootstatus", target.udid, "-b");
  const listener = createServer();
  await once(listener.listen(0, "127.0.0.1"), "listening");
  const { port } = listener.address();
  await once(listener.close(), "close");
  const endpoint = `http://127.0.0.1:${port}`;
  const driver = spawn("safaridriver", ["-p", String(port)], { stdio: "inherit" });
  const closed = once(driver, "close");
  try {
    const ready = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
    while (true) {
      const response = await Promise.race([
        fetch(`${endpoint}/status`, { signal: ready }).catch(error => {
          if (error.cause?.code === "ECONNREFUSED") return null;
          throw error;
        }),
        closed.then(([code]) => { throw new Error(`safaridriver exited (${code})`); }),
      ]);
      if (response?.ok) break;
      await delay(100, undefined, { signal: ready });
    }
    return await checkPage(endpoint, target, url, expect, signal);
  } finally {
    driver.kill();
    const force = setTimeout(() => driver.kill("SIGKILL"), 5_000);
    await closed.finally(() => clearTimeout(force));
  }
}

async function main() {
  if (process.argv[2] === "--help") {
    console.log(usage);
    return;
  }
  const config = options(process.argv.slice(2));
  if (process.platform !== "darwin") throw new Error("Run Apple tests on macOS with Xcode"); // slop-ok: Apple ships Xcode and SafariDriver only on macOS
  const stop = new AbortController();
  for (const event of ["SIGINT", "SIGTERM"]) process.once(event, () => stop.abort());
  const dir = mkdtempSync(join(tmpdir(), "max-test-apple-"));
  try {
    const results = await matrix(config.targets, target => {
      console.error(`Testing ${target.family} ${target.model ?? ""} ${target.os ?? ""} ${target.udid ?? ""}`);
      return config.url ? safari(config, target, stop.signal) : nativeTests(config, target, dir, stop.signal);
    }, simulator, stop.signal, row => console.log(JSON.stringify(row)));
    if (results.some(result => !result.ok)) process.exitCode = 1;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (import.meta.main) main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
