import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { plan } from "../scripts/plan.mjs";
import { routes } from "../scripts/routes.mjs";

const script = fileURLToPath(new URL("../scripts/routes.mjs", import.meta.url));
const models = [{ provider: "demo", id: "a" }, { provider: "demo", id: "z" }];
const time = "2026-09-27T00:00:00Z";

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), "omo-routes-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = (name, value) => {
    const path = join(root, name);
    writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
    return path;
  };
  return { root, file };
}

const ECHO_RESOLVER = `import { existsSync, readFileSync } from "node:fs"; import { join, dirname } from "node:path";
export function modelChains({ cwd, env, models }) {
  const seen = []; for (let d = cwd; d.startsWith(env.HOME); d = dirname(d)) {
    const file = join(d, ".omo", "omo.json"); if (existsSync(file)) seen.unshift(readFileSync(file, "utf8")); }
  return { configProfile: env.OMO_PROFILE, agents: [], categories: [{ kind: "category", name: "quick", status: "resolved",
    runtime: [env.HOME, ...seen], rungs: [{ model: "demo/a", source: "omo.json" }, { model: "b", source: "built-in" }] }] };
}
export const configDoctorFindings = ({ env }) => [{ message: env.HOME + "/x", details: { kind: "validation" } }];`;

test("configs are staged in merge order without prompt text and the copies are removed", (t) => {
  const { file } = workspace(t);
  const user = { memory: { note: "PRIVATE" }, categories: { quick: { models: ["demo/a"], temperature: 0.123, prompt_append: "PRIVATE" } } };
  const paths = { user: file("user.json", user), project: file("project.json", { agents: { x: { prompt: "PRIVATE" } } }) };
  const run = spawnSync(process.execPath, [script, "--resolver", file("stub.mjs", ECHO_RESOLVER), "--models", file("models.json", models),
    "--profile", "work", "--config", paths.user, "--draft", paths.project], { encoding: "utf8", timeout: 10000 });
  assert.equal(run.status, 1, run.stderr);
  const { effective, findings, status } = JSON.parse(run.stdout);
  const [home, first, second, ...rest] = effective.routes[0].runtime;
  assert.equal(status, "needs-review");
  assert.deepEqual(findings, [{ kind: "validation", message: "~/x" }]);
  assert.equal(existsSync(home), false);
  assert.deepEqual(rest, []);
  assert.equal(JSON.parse(first).categories.quick.prompt_append, "redacted");
  assert.equal(JSON.parse(second).agents.x.prompt, "redacted");
  assert.deepEqual(effective.routes[0].configured, ["demo/a"]);
  assert.equal(effective.configProfile, "work");
  assert.deepEqual(effective.layers, [
    { scope: "user", draft: false, config: { categories: { quick: { models: ["demo/a"], temperature: "redacted", prompt_append: "redacted" } } } },
    { scope: "project", draft: true }]);
  assert.equal(readFileSync(paths.user, "utf8"), JSON.stringify(user));
});

test("a missing draft or a JSONC file is invalid input", (t) => {
  const { file } = workspace(t);
  const base = [script, "--resolver", file("stub.mjs", ECHO_RESOLVER), "--models", file("models.json", models)];
  for (const args of [[], ["--draft", file("user.jsonc", "{ // comment\n}")]]) {
    const run = spawnSync(process.execPath, [...base, ...args], { encoding: "utf8", timeout: 10000 });
    assert.equal(run.status, 2);
    assert.equal(JSON.parse(run.stderr).status, "invalid-input");
  }
});

const bundled = process.env.OMO_SDK_ROOT && join(process.env.OMO_SDK_ROOT, "../category-coverage/index.js");
const resolver = process.env.OMO_RESOLVER || (bundled && existsSync(bundled) ? bundled : undefined);
const native = { skip: resolver ? false : "set OMO_RESOLVER to the installed category-coverage/index.js" };

async function planned(files, efforts) {
  const report = await routes({ resolver, models, files });
  const targets = report.effective.routes.map(({ targetId }) => {
    const [kind, name] = targetId.split(":");
    return { id: targetId, kind, name, comparisonSet: "fixture/1", requires: [] };
  });
  const result = plan({ schemaVersion: 1, capturedAt: time, host: { omoVersion: "fixture", engineVersion: "fixture" },
    policy: { version: "quality-cost-access/1", maxAccessAgeMs: 1, maxEvidenceAgeMs: 1, minimumTrials: 1, minimumQualityScore: 0,
      qualityTolerance: 0, modelsPerTarget: 2, allowedBillingModes: ["subscription"] },
    nativeContract: { version: "fixture/1", block: "root", modelArrayField: "models", legacyModelFields: ["model", "fallback_models"],
      targetInventoryComplete: true, targets, effective: report.effective },
    existingConfig: files.find((f) => f.draft).config,
    candidates: models.map(({ provider, id }) => ({ ref: `${provider}/${id}`, provider, modelId: id,
      access: { providerStatus: "ready", modelStatus: "ready", authMethod: "oauth", billingMode: "subscription",
        balanceStatus: "not_applicable", providerCheckedAt: time, modelCheckedAt: time, sourceRef: "local:fixture" },
      modelFactsSourceRef: "local:fixture", contextWindowTokens: null, maxOutputTokens: null, capabilities: [],
      evaluations: targets.map((target) => ({ targetId: target.id, comparisonSet: "fixture/1", score: 90, trials: 1, observedAt: time,
        ...(efforts[id] ? { effort: efforts[id] } : {}), evidenceKind: "local-evaluation", sourceRef: "local:fixture",
        strengths: [], weaknesses: [], usdPerRun: 0, costObservedAt: time, costSourceRef: "local:fixture" })) })) });
  return { report, result, by: Object.fromEntries(result.recommendations.map((r) => [r.targetId, r])) };
}

test("the planner's incumbents match the installed resolver and a no-op draft is identical", native, async () => {
  const config = { models: { big: { model: "demo/z", reasoning: "high" }, small: { model: "demo/a", reasoning: "low" } },
    categories: { quick: { models: ["big", "small"] }, custom: { models: ["demo/z"] }, old: { model: "demo/a" } },
    agents: { explore: { models: ["big", "small"] }, off: { disable: true, models: ["demo/a"] } },
    "[native]": { categories: { custom: { models: ["big", "small"] } } } };
  const { report, result, by } = await planned([{ draft: true, config }], { a: "low", z: "high" });
  assert.deepEqual([report.status, report.findings], ["valid", []]);
  for (const [id, scope] of [["category:quick", "root"], ["category:custom", "[native]"], ["agent:explore", "root"]]) {
    assert.equal(by[id].status, "proposed", `${id}: ${by[id].reason}`);
    assert.equal(by[id].route.owner.scope, scope);
    assert.deepEqual(by[id].route.incumbents.map((v) => v.ref), by[id].route.hostChain);
  }
  assert.equal(by["category:old"].reason, "legacy-selection-fields-present");
  assert.equal(by["agent:off"].reason, "disabled-target");
  assert.equal(by["category:deep"].reason, "inherited-route");
  assert.deepEqual(result.changedTargets, []);
  assert.deepEqual(result.proposedConfig, config);
});

test("the installed resolver confirms block, file and legacy-block precedence", native, async () => {
  const quick = (...chain) => ({ categories: { quick: { models: chain } } });
  for (const [files, owner, chain] of [
    [[{ draft: true, config: { "[senpi]": quick("demo/z") } }], { layer: 0, scope: "[senpi]" }, ["demo/z"]],
    [[{ draft: true, config: { ...quick("demo/z"), "[senpi]": quick("demo/a"), "[native]": {} } }], { layer: 0, scope: "root" }, ["demo/z"]],
    [[{ draft: true, config: quick("demo/z") }, { draft: false, config: quick("demo/a") }], { layer: 1, scope: "root" }, ["demo/a"]],
    [[{ draft: true, config: { "[native]": quick("demo/z") } }, { draft: false, config: quick("demo/a") }], { layer: 0, scope: "[native]" }, ["demo/z"]],
  ]) {
    const { by } = await planned(files, {});
    assert.deepEqual(by["category:quick"].route.owner, owner);
    assert.deepEqual(by["category:quick"].route.hostChain, chain);
    assert.equal(by["category:quick"].reason, owner.layer ? "owned-by-another-file" : null);
  }
});
