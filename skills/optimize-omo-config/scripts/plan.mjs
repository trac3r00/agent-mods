#!/usr/bin/env node
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readFileSync, readSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const schema = JSON.parse(readFileSync(new URL("../references/snapshot.schema.json", import.meta.url), "utf8"));
const record = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const lexical = (a, b) => a < b ? -1 : a > b ? 1 : 0;
export const canonical = (v) => JSON.stringify(normalize(v));
const digestOf = (value) => createHash("sha256").update(canonical(value)).digest("hex");
function normalize(v) {
  if (Array.isArray(v)) return v.map(normalize);
  return record(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, normalize(v[k])])) : v;
}

const typeChecks = {
  null: v => v === null, object: record, array: Array.isArray, integer: Number.isSafeInteger,
  number: Number.isFinite, string: v => typeof v === "string", boolean: v => typeof v === "boolean",
};

// Validator for the keywords used by this bundled schema, not a general JSON Schema engine.
function validate(v, rule = schema, path = "$") {
  if (rule.$ref) return validate(v, schema.$defs[rule.$ref.split("/").at(-1)], path);
  const fail = (why) => { throw new Error(`${path}: ${why}`); };
  const types = Array.isArray(rule.type) ? rule.type : [rule.type];
  if (rule.type && !types.some(t => typeChecks[t](v))) fail("invalid type");
  if (Object.hasOwn(rule, "const") && v !== rule.const) fail("unsupported value");
  if (rule.enum && !rule.enum.includes(v)) fail("unsupported enum");
  if (typeof v === "number" && (v < (rule.minimum ?? -Infinity) || v > (rule.maximum ?? Infinity))) fail("out of range");
  if (typeof v === "string") {
    if (v.length < (rule.minLength ?? 0) || (rule.pattern && !new RegExp(rule.pattern).test(v))) fail("invalid string");
    if (rule.format === "date-time" && (!/^\d{4}-\d\d-\d\dT.+(?:Z|[+-]\d\d:\d\d)$/.test(v) || !Number.isFinite(Date.parse(v)))) fail("invalid timestamp");
  }
  if (Array.isArray(v)) {
    if (v.length < (rule.minItems ?? 0) || v.length > (rule.maxItems ?? Infinity)) fail("invalid array length");
    if (rule.uniqueItems && new Set(v.map(canonical)).size !== v.length) fail("duplicate items");
    if (rule.items) v.forEach((item, i) => validate(item, rule.items, `${path}[${i}]`));
  }
  if (record(v)) {
    for (const k of rule.required ?? []) if (!Object.hasOwn(v, k)) fail(`missing ${k}`);
    for (const [k, item] of Object.entries(v)) {
      if (Object.hasOwn(rule.properties ?? {}, k)) validate(item, rule.properties[k], `${path}.${k}`);
      else if (rule.additionalProperties === false) fail(`unknown field ${k}`);
    }
  }
}

const BLOCKS = ["[native]", "[senpi]"];
const MODEL_INDEPENDENT_FIELDS = ["models", "description", "prompt", "prompt_append", "disable", "warn_unavailable",
  "execution_mode", "background", "max_depth", "allowed_subagents", "disallowed_tools", "max_turns"];
const has = (v, k) => record(v) && Object.hasOwn(v, k);
const same = (a, b) => canonical(a) === canonical(b);
function section(container, name) {
  if (!has(container, name)) return {};
  if (!record(container[name])) throw new Error(`${name} must be an object`);
  return container[name];
}
const blockIn = (config) => BLOCKS.find((name) => Object.hasOwn(config, name));

function scopesLowestFirst(layers) {
  const at = (layer, name, config) => ({ layer, name, config, draft: layers[layer].draft });
  return [...layers.map(({ config }, i) => at(i, "root", config)),
    ...layers.flatMap(({ config }, i) => {
      const name = blockIn(config);
      return name ? [at(i, name, section(config, name))] : [];
    })];
}

function effortOf(value) {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !value.trim()) throw new Error("invalid reasoning effort");
  const normalized = value.trim().toLowerCase();
  return normalized === "none" ? "off" : normalized;
}

function catalogOf(scopes) {
  const catalog = new Map();
  for (const { config } of scopes) {
    const models = section(config, "models");
    for (const name of Object.keys(models)) {
      const entry = section(models, name);
      const effort = effortOf(entry.reasoning ?? entry.reasoningEffort ?? entry.variant)
        ?? (entry.thinking?.type === "disabled" ? "off" : undefined);
      const tuned = Object.keys(entry).some((k) => !["model", "reasoning", "reasoningEffort", "variant", "thinking"].includes(k))
        || (has(entry, "thinking") && !same(entry.thinking, { type: "disabled" }));
      catalog.set(name, { ...catalog.get(name), ...(entry.model === undefined ? {} : { model: entry.model }),
        ...(effort === undefined ? {} : { effort }), ...(tuned ? { tuned } : {}) });
    }
  }
  return catalog;
}

const INLINE_EFFORT = /[\s()]|:(?:off|none|minimal|low|medium|high|xhigh|max|auto)$/i;
function resolveEntry(entry, catalog) {
  const { model, reasoning } = typeof entry === "string" ? { model: entry } : entry;
  const alias = catalog.get(model);
  const ref = alias ? alias.model : model;
  if (typeof ref !== "string" || !/^[^/]+\/./.test(ref) || INLINE_EFFORT.test(ref)
    || (alias && catalog.has(ref))) return null;
  const effort = effortOf(reasoning) ?? alias?.effort;
  return { ref, ...(effort === undefined ? {} : { effort }), entry, ...(alias?.tuned ? { tuned: true } : {}) };
}

function routeOf(target, { scopes, catalog, profiles, legacyFields, host }) {
  const group = target.kind === "category" ? "categories" : "agents";
  const defined = scopes.map(scope => ({ scope, entries: section(scope.config, group) }))
    .filter(({ entries }) => has(entries, target.name))
    .map(({ scope, entries }) => ({ scope, entry: section(entries, target.name) }));
  const merged = Object.assign({}, ...defined.map((d) => d.entry));
  const selecting = defined.filter((d) => ["models", ...legacyFields].some((k) => Object.hasOwn(d.entry, k)));
  const owner = selecting.at(-1)?.scope ?? null;
  const supported = Array.isArray(merged.models) && merged.models.every((v) => typeof v === "string"
    || (record(v) && typeof v.model === "string" && Object.keys(v).every((k) => k === "model" || k === "reasoning")));
  const resolved = supported ? merged.models.map((v) => resolveEntry(v, catalog)) : [];
  const incumbents = resolved.filter((v) => v !== null);
  const refs = incumbents.map((v) => v.ref);
  const hostRoute = host?.get(target.id);
  const running = hostRoute && refs.filter((ref) => hostRoute.runtime.includes(ref));
  function reviewReason() {
    if (merged.disable === true || hostRoute?.status === "disabled") return "disabled-target";
    if (legacyFields.some(k => Object.hasOwn(merged, k))) return "legacy-selection-fields-present";
    if ((Object.hasOwn(merged, "models") && !supported) || incumbents.some(v => v.tuned)) return "per-model-settings-require-review";
    if (Object.keys(merged).some(k => !MODEL_INDEPENDENT_FIELDS.includes(k))) return "target-overrides-require-review";
    if (profiles.some(p => has(p, "models") || has(section(p, group), target.name))) return "profile-overlay-requires-review";
    if (incumbents.length !== resolved.length) return "unresolved-model-reference";
    if (new Set(refs).size !== refs.length) return "duplicate-incumbent";
    if (hostRoute && (!same(hostRoute.configured, refs) || (owner && !same(hostRoute.runtime.slice(0, running.length), running)))) return "host-route-mismatch";
    if (hostRoute && !owner) return "inherited-route";
    if (owner && !owner.draft) return "owned-by-another-file";
    return selecting.length > 1 && !hostRoute ? "ambiguous-ownership" : null;
  }
  return { group, blocked: reviewReason(), incumbents,
    home: owner ?? defined.findLast((d) => d.scope.draft)?.scope ?? null,
    report: { owner: owner && { layer: owner.layer, scope: owner.name }, incumbents,
      hostChain: hostRoute ? hostRoute.runtime : null } };
}

export function plan(input) {
  validate(input);
  const s = structuredClone(input);
  const unique = (values, label) => {
    if (new Set(values).size !== values.length) throw new Error(`duplicate ${label}`);
  };
  unique(s.candidates.map((c) => c.ref), "model references");
  unique(s.nativeContract.targets.map((t) => t.id), "targets");
  if (!s.nativeContract.targets.length) throw new Error("target inventory is empty");
  for (const t of s.nativeContract.targets) {
    if (t.id !== `${t.kind}:${t.name}`) throw new Error("target identity mismatch");
    t.requires.sort();
  }
  for (const c of s.candidates) {
    if (c.ref !== `${c.provider}/${c.modelId}`) throw new Error("model identity mismatch");
    unique(c.capabilities.map((v) => v.name), "capability evidence");
    unique(c.evaluations.map((v) => v.targetId), "target evaluations");
    c.capabilities.sort((a, b) => lexical(a.name, b.name));
    c.evaluations.sort((a, b) => lexical(a.targetId, b.targetId));
  }
  s.candidates.sort((a, b) => lexical(a.ref, b.ref));
  s.nativeContract.targets.sort((a, b) => lexical(a.id, b.id));
  s.nativeContract.legacyModelFields.sort();
  s.policy.allowedBillingModes.sort();
  const { effective } = s.nativeContract;
  if (effective) {
    if (effective.validation !== "valid") throw new Error("resolve host findings before planning");
    if (digestOf(s.existingConfig) !== effective.draftSha256) throw new Error("draft differs from the host report; resolve it again");
    if (effective.layers.some((l, i) => l.scope !== (i === 0 ? "user" : "project"))) throw new Error("invalid layer order");
    effective.routes.sort((a, b) => lexical(a.targetId, b.targetId));
    if (!same(effective.routes.map((r) => r.targetId), s.nativeContract.targets.map((t) => t.id))) {
      throw new Error("target inventory does not match the host routes");
    }
    if (effective.layers.filter((l) => l.draft).length !== 1) throw new Error("exactly one layer must be the draft");
    if (effective.layers.some((l) => l.draft === Object.hasOwn(l, "config"))) throw new Error("only non-draft layers carry config");
  }
  const digest = digestOf(s);
  const proposal = structuredClone(s.existingConfig);
  const blockName = s.nativeContract.block;
  const present = blockIn(proposal);
  if (blockName !== "root" && present && present !== blockName) throw new Error(`existingConfig uses ${present}, not ${blockName}`);
  const layers = (effective?.layers ?? [{ draft: true }]).map((l) => l.draft ? { ...l, config: proposal } : l);
  const scopes = scopesLowestFirst(layers);
  const view = { scopes, catalog: catalogOf(scopes), legacyFields: s.nativeContract.legacyModelFields,
    profiles: layers.flatMap(({ config }) => Object.entries(section(config, "profiles")))
      .filter(([name]) => !effective || name === effective.configProfile)
      .flatMap(([, p]) => [p, ...BLOCKS.map((b) => section(p, b))]),
    host: effective && new Map(effective.routes.map((r) => [r.targetId, r])) };
  const now = Date.parse(s.capturedAt);
  const fresh = (date, age) => {
    const elapsed = now - Date.parse(date);
    return elapsed >= 0 && elapsed <= age;
  };
  const p = s.policy;
  const recommendations = [];
  for (const target of s.nativeContract.targets) {
    const { group, home, incumbents, report, ...route } = routeOf(target, view);
    const before = home ? section(section(home.config, group), target.name) : {};
    const excluded = [];
    const eligible = [];
    for (const c of s.candidates) {
      const a = c.access;
      const e = c.evaluations.find((v) => v.targetId === target.id);
      const reasons = [];
      if (a.providerStatus !== "ready" || a.modelStatus !== "ready") reasons.push("access-unverified");
      if (a.authMethod === "unknown" || !p.allowedBillingModes.includes(a.billingMode)) reasons.push("auth-or-billing-excluded");
      if (!fresh(a.providerCheckedAt, p.maxAccessAgeMs) || !fresh(a.modelCheckedAt, p.maxAccessAgeMs)) reasons.push("access-stale");
      if (a.billingMode === "paid_api" && (a.balanceStatus !== "sufficient" || !fresh(a.balanceCheckedAt, p.maxAccessAgeMs))) reasons.push("balance-unverified");
      if (target.requires.some((name) => !c.capabilities.some((v) => v.name === name && v.status === "supported"))) reasons.push("capability-unverified");
      if ((target.minContextWindowTokens && (c.contextWindowTokens ?? 0) < target.minContextWindowTokens)
        || (target.minOutputTokens && (c.maxOutputTokens ?? 0) < target.minOutputTokens)) reasons.push("token-capacity-insufficient");
      if (!e || e.comparisonSet !== target.comparisonSet || e.trials < p.minimumTrials
        || e.score < p.minimumQualityScore || !fresh(e.observedAt, p.maxEvidenceAgeMs)) reasons.push("evaluation-insufficient");
      if (!e || typeof e.usdPerRun !== "number" || !e.costSourceRef || !fresh(e.costObservedAt, p.maxEvidenceAgeMs)) reasons.push("cost-unverified");
      else if (p.maxCostUsdPerRun !== undefined && e.usdPerRun > p.maxCostUsdPerRun) reasons.push("cost-over-budget");
      if (reasons.length) excluded.push({ ref: c.ref, reasons });
      else eligible.push({ ref: c.ref, score: e.score, usdPerRun: e.usdPerRun, authMethod: a.authMethod,
        billingMode: a.billingMode, evidence: e, accessSourceRef: a.sourceRef, modelFactsSourceRef: c.modelFactsSourceRef });
    }
    const ranked = [];
    const remaining = [...eligible];
    while (remaining.length) {
      const best = Math.max(...remaining.map((v) => v.score));
      const incumbent = incumbents[ranked.length]?.ref;
      const band = remaining.filter((v) => v.score >= best - p.qualityTolerance);
      band.sort((a, b) => a.usdPerRun - b.usdPerRun
        || Number(b.ref === incumbent) - Number(a.ref === incumbent)
        || b.score - a.score || lexical(a.ref, b.ref));
      const chosen = band[0];
      ranked.push(chosen);
      remaining.splice(remaining.indexOf(chosen), 1);
    }
    const chain = ranked.slice(0, p.modelsPerTarget);
    const selected = chain.map((v) => v.ref);
    const blocked = route.blocked ?? (!effective && !report.owner && blockName === "root" ? "ambiguous-ownership" : null)
      ?? (incumbents.some((v) => v.effort !== undefined)
      && chain.some((v) => v.evidence.effort === undefined) ? "effort-unverified" : null);
    let after = before;
    if (!blocked && chain.length) {
      after = { ...before, models: chain.map(({ ref, evidence }) => {
        const effort = effortOf(evidence.effort);
        return incumbents.find((v) => v.ref === ref && v.effort === effort)?.entry
          ?? (effort === undefined ? ref : { model: ref, reasoning: effort });
      }) };
      const destination = home?.config ?? (blockName === "root" ? proposal : proposal[blockName] ??= {});
      (destination[group] ??= {})[target.name] = after;
    }
    recommendations.push({ targetId: target.id, status: blocked ? "needs-review" : selected.length ? "proposed" : "needs-evidence",
      reason: blocked, route: report, selected, ranking: ranked, excluded, before, after });
  }
  return { schemaVersion: 1, policyVersion: p.version, snapshotSha256: digest,
    status: recommendations.every((r) => r.status === "proposed") ? "proposal" : "incomplete",
    validation: "snapshot-and-routing-only; native-full-config-validation-and-independent-review-required",
    changedTargets: recommendations.filter((r) => !same(r.before, r.after)).map((r) => r.targetId),
    recommendations, proposedConfig: proposal };
}

const invokedPath = process.argv[1] ? await realpath(process.argv[1]).catch(() => null) : null;
if (invokedPath === await realpath(fileURLToPath(import.meta.url))) {
  const [file, ...extra] = process.argv.slice(2);
  try {
    if (!file || extra.length) throw new Error("usage: node plan.mjs SNAPSHOT.json");
    const limit = 2 * 1024 * 1024;
    const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
    let bytes;
    try {
      const info = fstatSync(fd);
      if (!info.isFile()) throw new Error("snapshot must be a regular file");
      if (info.size > limit) throw new Error("snapshot exceeds 2 MiB");
      const buffer = Buffer.alloc(limit + 1);
      let count = 0;
      while (count < buffer.length) {
        const received = readSync(fd, buffer, count, buffer.length - count, count);
        if (!received) break;
        count += received;
      }
      if (count > limit) throw new Error("snapshot exceeds 2 MiB");
      bytes = buffer.subarray(0, count);
    } finally {
      closeSync(fd);
    }
    const result = plan(JSON.parse(bytes.toString("utf8")));
    console.log(canonical(result));
    process.exitCode = result.status === "proposal" ? 0 : 1;
  } catch (error) {
    console.error(JSON.stringify({ status: "invalid-input", message: error.message }));
    process.exitCode = 2;
  }
}
