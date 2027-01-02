import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { canonical, plan } from "../scripts/plan.mjs";

const time = "2026-09-27T00:00:00Z";
function snapshot() {
  return {
    schemaVersion: 1, capturedAt: time,
    host: { omoVersion: "fixture", engineVersion: "fixture" },
    policy: { version: "quality-cost-access/1", maxAccessAgeMs: 86400000, maxEvidenceAgeMs: 86400000,
      minimumTrials: 3, minimumQualityScore: 80, qualityTolerance: 2, modelsPerTarget: 1,
      allowedBillingModes: ["subscription", "paid_api"], maxCostUsdPerRun: 0.1 },
    nativeContract: { version: "fixture/1", block: "[native]", modelArrayField: "models",
      legacyModelFields: ["model", "fallback_models"], targetInventoryComplete: true,
      targets: [{ id: "category:quick", kind: "category", name: "quick", comparisonSet: "fixture-taskset/1",
        requires: ["tool_calling"], minContextWindowTokens: 1000 }] },
    existingConfig: { unrelated: { keep: true }, "[native]": { categories: {
      quick: { models: ["demo/z"], description: "preserve this" }, custom: { model: "leave/me" } } } },
    candidates: ["demo/a", "demo/z"].map((ref) => ({
      ref, provider: "demo", modelId: ref.slice(5),
      access: { providerStatus: "ready", modelStatus: "ready", authMethod: "oauth", billingMode: "subscription",
        balanceStatus: "not_applicable", providerCheckedAt: time, modelCheckedAt: time, sourceRef: "local:fixture-access" },
      modelFactsSourceRef: "local:fixture-facts", contextWindowTokens: 2000, maxOutputTokens: 1000,
      capabilities: [{ name: "tool_calling", status: "supported", sourceRef: "local:fixture-capabilities" }],
      evaluations: [{ targetId: "category:quick", comparisonSet: "fixture-taskset/1", score: 90, trials: 3,
        observedAt: time, evidenceKind: "local-evaluation", sourceRef: "local:fixture-evaluation",
        strengths: [], weaknesses: [], usdPerRun: 0, costObservedAt: time, costSourceRef: "local:fixture-cost" }],
    })),
  };
}

test("identical snapshots and reordered inventories produce byte-identical plans", () => {
  // Given: equivalent inventories with different enumeration order.
  const a = snapshot();
  const b = structuredClone(a);
  b.candidates.reverse();
  b.policy.allowedBillingModes.reverse();
  b.nativeContract.legacyModelFields.reverse();
  // When / Then: normalization is stable and never uses a live clock.
  assert.equal(canonical(plan(a)), canonical(plan(b)));
  assert.equal(canonical(plan(a)), canonical(plan(a)));
});

test("ties preserve the incumbent and unrelated configuration without mutating input", () => {
  const s = snapshot();
  const before = canonical(s);
  const p = plan(s);
  assert.deepEqual(p.recommendations[0].selected, ["demo/z"]);
  assert.deepEqual(p.proposedConfig.unrelated, { keep: true });
  assert.deepEqual(p.proposedConfig["[native]"].categories.custom, { model: "leave/me" });
  assert.equal(p.proposedConfig["[native]"].categories.quick.description, "preserve this");
  assert.equal(canonical(s), before);
});

test("quality outside the tolerance beats price; price wins within the band", () => {
  const s = snapshot();
  s.candidates[0].evaluations[0].score = 95;
  s.candidates[0].evaluations[0].usdPerRun = 0.05;
  assert.deepEqual(plan(s).recommendations[0].selected, ["demo/a"]);
  s.candidates[1].evaluations[0].score = 94;
  assert.deepEqual(plan(s).recommendations[0].selected, ["demo/z"]);
});

test("unknown model entitlement never inherits provider readiness", () => {
  const s = snapshot();
  s.candidates.forEach((c) => { c.access.modelStatus = "unknown"; });
  const p = plan(s);
  assert.equal(p.status, "incomplete");
  assert.deepEqual(p.proposedConfig, s.existingConfig);
  assert.ok(p.recommendations[0].excluded.every((v) => v.reasons.includes("access-unverified")));
});

test("stale, future, incompatible, and incomparable evidence cannot become recommendations", () => {
  for (const mutate of [
    (c) => { c.access.modelCheckedAt = "2026-01-01T00:00:00Z"; },
    (c) => { c.access.providerCheckedAt = "2027-01-01T00:00:00Z"; },
    (c) => { c.capabilities[0].status = "unknown"; },
    (c) => { c.contextWindowTokens = null; },
    (c) => { c.evaluations[0].comparisonSet = "different-taskset"; },
    (c) => { c.evaluations[0].trials = 1; },
    (c) => { delete c.evaluations[0].costSourceRef; },
  ]) {
    const s = snapshot();
    s.candidates.forEach(mutate);
    assert.equal(plan(s).status, "incomplete");
  }
});

test("API access needs fresh sufficient balance independently of OAuth versus API key", () => {
  const s = snapshot();
  for (const c of s.candidates) {
    c.access.billingMode = "paid_api";
    c.access.authMethod = "api_key";
    c.access.balanceStatus = "unknown";
  }
  assert.equal(plan(s).status, "incomplete");
  for (const c of s.candidates) {
    c.access.balanceStatus = "sufficient";
    c.access.balanceCheckedAt = time;
  }
  assert.equal(plan(s).status, "proposal");
  s.policy.allowedBillingModes = ["subscription"];
  assert.equal(plan(s).status, "incomplete");
});

test("legacy routes and model-specific settings remain explicit review blockers", () => {
  for (const fields of [{ model: "demo/a" }, { models: [{ model: "demo/a", reasoning: "high" }] },
    { reasoning: "high" }, { disable: true }]) {
    const s = snapshot();
    Object.assign(s.existingConfig["[native]"].categories.quick, fields);
    const p = plan(s);
    assert.equal(p.recommendations[0].status, "needs-review");
    assert.deepEqual(p.proposedConfig, s.existingConfig);
    assert.equal(p.recommendations[0].ranking.length, 2);
  }
});

test("schema, target identity, duplicate models, and incomplete inventory fail closed", () => {
  for (const mutate of [
    (s) => { s.nativeContract.targetInventoryComplete = false; },
    (s) => { s.policy.minimumTrials = 0; },
    (s) => { s.policy.unrecognized = true; },
    (s) => { s.candidates.push(s.candidates[0]); },
    (s) => { s.nativeContract.targets[0].name = "mismatch"; },
    (s) => { s.candidates[0].ref = "other/model"; },
  ]) {
    const s = snapshot();
    mutate(s);
    assert.throws(() => plan(s));
  }
});

test("agent proposals use the native agents record and bounded fallback lists", () => {
  const s = snapshot();
  s.nativeContract.targets[0] = { ...s.nativeContract.targets[0], id: "agent:reviewer", kind: "agent", name: "reviewer" };
  s.candidates.forEach((c) => { c.evaluations[0].targetId = "agent:reviewer"; });
  s.policy.modelsPerTarget = 2;
  const p = plan(s);
  assert.deepEqual(p.proposedConfig["[native]"].agents.reviewer.models, ["demo/a", "demo/z"]);
  assert.deepEqual(p.proposedConfig["[native]"].categories, s.existingConfig["[native]"].categories);
});

function routed(config, { block = "root", effort, routes, layers = [{ scope: "user", draft: true }], configProfile = null } = {}) {
  const s = snapshot();
  s.policy.modelsPerTarget = 2;
  s.nativeContract.block = block;
  s.existingConfig = config;
  if (effort) for (const c of s.candidates) c.evaluations[0].effort = effort[c.ref];
  if (routes) {
    s.nativeContract.effective = { resolverSha256: "0".repeat(64), configProfile, layers, validation: "valid",
      draftSha256: createHash("sha256").update(canonical(config)).digest("hex"),
      routes: [{ targetId: "category:quick", status: "resolved", ...routes }] };
  }
  return s;
}
const chain = ["demo/z", "demo/a"];
const seen = { runtime: chain, configured: chain };

test("root-owned aliases with effort are incumbents and a no-op leaves the config identical", () => {
  const s = routed({ models: { big: { model: "demo/z", reasoning: "high" }, small: { model: "demo/a", variant: "low" } },
    categories: { quick: { models: ["big", "small"] } }, other: 1 },
  { effort: { "demo/z": "high", "demo/a": "low" }, routes: seen });
  const p = plan(s);
  assert.equal(p.status, "proposal");
  assert.deepEqual(p.recommendations[0].route, { owner: { layer: 0, scope: "root" }, hostChain: chain,
    incumbents: [{ ref: "demo/z", effort: "high", entry: "big" }, { ref: "demo/a", effort: "low", entry: "small" }] });
  assert.deepEqual(p.changedTargets, []);
  assert.deepEqual(p.proposedConfig, s.existingConfig);
});

test("a changed effort is written explicitly and the draft is stable when planned again", () => {
  const s = routed({ models: { big: { model: "demo/z", reasoning: "high" } }, categories: { quick: { models: ["big", "demo/a"] } } },
    { effort: { "demo/z": "high", "demo/a": "low" }, routes: seen });
  const first = plan(s);
  assert.deepEqual(first.changedTargets, ["category:quick"]);
  assert.deepEqual(first.proposedConfig.categories.quick.models, ["big", { model: "demo/a", reasoning: "low" }]);
  s.existingConfig = first.proposedConfig;
  assert.throws(() => plan(s), /draft differs/);
  s.nativeContract.effective.draftSha256 = createHash("sha256").update(canonical(s.existingConfig)).digest("hex");
  assert.deepEqual(plan(s).changedTargets, []);
});

for (const setting of [{ thinking: { type: "disabled" } }, { reasoning: "none" }, { variant: " OFF " }]) {
  test(`native off spelling ${JSON.stringify(setting)} needs effort evidence without rewriting an equivalent alias`, () => {
    const config = { models: { big: { model: "demo/z", ...setting } }, categories: { quick: { models: ["big"] } } };
    const routes = { configured: ["demo/z"], runtime: ["demo/z"] };
    const s = routed(config, { routes });
    s.policy.modelsPerTarget = 1;
    s.candidates[0].evaluations[0].score = 99;
    const blocked = plan(s);
    assert.equal(blocked.recommendations[0].reason, "effort-unverified");
    assert.deepEqual(blocked.proposedConfig, config);
    s.candidates[0].evaluations[0].score = 80;
    s.candidates[1].evaluations[0].effort = "off";
    const stable = plan(s);
    assert.equal(stable.status, "proposal");
    assert.deepEqual(stable.proposedConfig, config);
  });
}

test("edits land in the scope that owns the chain", () => {
  const only = (models) => ({ categories: { quick: { models } } });
  for (const [config, block, routes, scope] of [
    [only(["demo/a"]), "[native]", undefined, "root"],
    [{ "[senpi]": only(["demo/a"]) }, "[senpi]", undefined, "[senpi]"],
    [{ ...only(["demo/a"]), "[native]": { categories: { quick: { description: "d" } } } }, "[native]", undefined, "root"],
    [{ ...only(["demo/z"]), "[native]": only(["demo/a"]) }, "[native]", { runtime: ["demo/a"], configured: ["demo/a"] }, "[native]"],
  ]) {
    const s = routed(config, { block, routes });
    s.policy.modelsPerTarget = 1;
    s.candidates[1].evaluations[0].score = 99;
    const expected = structuredClone(config);
    (scope === "root" ? expected : expected[scope]).categories.quick.models = ["demo/z"];
    const p = plan(s);
    assert.equal(p.recommendations[0].route.owner.scope, scope);
    assert.deepEqual(p.proposedConfig, expected);
  }
});

test("unclear ownership and unsupported routes change nothing", () => {
  const quick = (entry) => ({ categories: { quick: entry } });
  const mine = quick({ models: chain });
  const user = { scope: "user", draft: true };
  for (const [reason, config, options] of [
    ["ambiguous-ownership", { ...mine, "[native]": mine }, { block: "[native]" }],
    ["owned-by-another-file", mine, { routes: seen, layers: [user, { scope: "project", draft: false, config: mine }] }],
    ["inherited-route", {}, { routes: { runtime: chain, configured: [] } }],
    ["ambiguous-ownership", {}, {}],
    ["inherited-route", quick({ description: "d" }), { routes: { runtime: chain, configured: [] } }],
    ["host-route-mismatch", {}, { routes: seen }],
    ["host-route-mismatch", mine, { routes: { runtime: ["demo/b", ...chain], configured: chain } }],
    ["disabled-target", mine, { routes: { status: "disabled", runtime: [], configured: [] } }],
    ["disabled-target", { ...mine, "[native]": quick({ disable: true }) }, { block: "[native]" }],
    ["legacy-selection-fields-present", { ...quick({ model: "demo/a" }), "[native]": mine }, { block: "[native]" }],
    ["target-overrides-require-review", { ...mine, "[native]": quick({ reasoning: "high" }) }, { block: "[native]" }],
    ["profile-overlay-requires-review", { ...mine, profiles: { work: quick({ models: ["demo/a"] }) } }, {}],
    ["profile-overlay-requires-review", { ...mine, profiles: { work: { "[native]": mine } } }, { routes: seen, configProfile: "work" }],
    ["unresolved-model-reference", quick({ models: ["missing-alias"] }), {}],
    ["unresolved-model-reference", quick({ models: ["demo/a:high"] }), {}],
    ["unresolved-model-reference", { models: { one: { model: "two" }, two: { model: "demo/a" } }, ...quick({ models: ["one"] }) }, {}],
    ["duplicate-incumbent", quick({ models: ["demo/a", { model: "demo/a", reasoning: "high" }] }), {}],
    ["per-model-settings-require-review", quick({ models: [{ model: "demo/a", temperature: 1 }] }), {}],
    ["per-model-settings-require-review", { models: { tuned: { model: "demo/a", thinking: { type: "enabled", budget_tokens: 1200 } } },
      ...quick({ models: ["tuned"] }) }, {}],
    ["effort-unverified", quick({ models: [{ model: "demo/z", reasoning: "high" }] }), {}],
  ]) {
    const p = plan(routed(config, options));
    assert.equal(p.recommendations[0].reason, reason);
    assert.equal(p.status, "incomplete");
    assert.deepEqual(p.changedTargets, []);
    assert.deepEqual(p.proposedConfig, config);
  }
});

test("an inactive profile does not block a host-confirmed route", () => {
  const mine = { categories: { quick: { models: chain } } };
  assert.equal(plan(routed({ ...mine, profiles: { work: mine } }, { routes: seen })).status, "proposal");
});

test("contradictory host reports and block declarations are rejected", () => {
  const mine = { categories: { quick: { models: chain } } };
  const user = { scope: "user", draft: true };
  const invalid = routed(mine, { routes: seen });
  invalid.nativeContract.effective.validation = "needs-review";
  assert.throws(() => plan(invalid), /host findings/);
  for (const s of [
    routed(mine, { routes: { ...seen, targetId: "category:unlisted" } }),
    routed(mine, { routes: seen, layers: [user, user] }),
    routed(mine, { routes: seen, layers: [{ ...user, config: {} }] }),
    routed({ "[senpi]": mine }, { block: "[native]" }),
  ]) assert.throws(() => plan(s));
});

test("the actual CLI emits a deterministic proposal and writes no configuration", (t) => {
  const root = mkdtempSync(join(tmpdir(), "omo-plan-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "snapshot.json");
  const original = canonical(snapshot());
  writeFileSync(path, original);
  const script = fileURLToPath(new URL("../scripts/plan.mjs", import.meta.url));
  const run = () => spawnSync(process.execPath, [script, path], { cwd: root, encoding: "utf8", timeout: 5000 });
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.stdout, run().stdout);
  assert.equal(JSON.parse(first.stdout).status, "proposal");
  assert.equal(readFileSync(path, "utf8"), original);
  assert.deepEqual(readdirSync(root), ["snapshot.json"]);
});

test("the CLI rejects oversized snapshots before reading content and rejects devices", (t) => {
  const root = mkdtempSync(join(tmpdir(), "omo-plan-limit-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "oversized.json");
  writeFileSync(path, Buffer.alloc(2 * 1024 * 1024 + 1));
  const script = fileURLToPath(new URL("../scripts/plan.mjs", import.meta.url));
  // Observe an attempted unbounded read without actually allocating a huge input.
  const preload = `import fs from 'node:fs'; import {syncBuiltinESMExports} from 'node:module';
    const original=fs.readFileSync; fs.readFileSync=(file,...args)=>{
      if(file===process.argv[2]) throw new Error('unbounded snapshot read attempted');
      return original(file,...args); }; syncBuiltinESMExports();`;
  const run = spawnSync(process.execPath, ["--import", `data:text/javascript,${encodeURIComponent(preload)}`, script, path],
    { encoding: "utf8", timeout: 5000 });
  assert.equal(run.status, 2);
  assert.equal(JSON.parse(run.stderr).message, "snapshot exceeds 2 MiB");
  if (process.platform !== "win32") {
    const device = spawnSync(process.execPath, [script, "/dev/null"], { encoding: "utf8", timeout: 5000 });
    assert.equal(device.status, 2);
    assert.equal(JSON.parse(device.stderr).message, "snapshot must be a regular file");
  }
});
