#!/usr/bin/env node
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { canonical } from "./plan.mjs";

const record = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const pick = (v, keys) => Object.fromEntries(keys.filter((k) => Object.hasOwn(v, k)).map((k) => [k, v[k]]));
const mapRecord = (v, fn) => record(v) ? Object.fromEntries(Object.entries(v).map(([k, item]) => [k, fn(item, k)])) : v;

const redactPrompts = (v) => Array.isArray(v) ? v.map(redactPrompts)
  : mapRecord(v, (item, k) => (k === "prompt" || k === "prompt_append") && typeof item === "string" ? "redacted" : redactPrompts(item));

const SELECTION = ["model", "models", "fallback_models", "reasoning", "variant", "reasoningEffort", "disable"];
function routingOnly(config) {
  if (!record(config)) return config;
  const kept = pick(config, ["categories", "agents", "models", "profiles", "[native]", "[senpi]"]);
  return mapRecord(kept, (value, key) => key === "models" ? value
    : key === "profiles" ? mapRecord(value, routingOnly)
      : key.startsWith("[") ? routingOnly(value)
        : mapRecord(value, (entry) => mapRecord(entry, (field, name) => SELECTION.includes(name) ? field : "redacted")));
}

export async function routes({ resolver, models, files, profile }) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "omo-routes-")));
  try {
    let cwd = root;
    files.forEach(({ config }, i) => {
      if (i) cwd = join(cwd, "project");
      mkdirSync(join(cwd, ".omo"), { recursive: true });
      writeFileSync(join(cwd, ".omo", "omo.json"), JSON.stringify(redactPrompts(config)), { mode: 0o600 });
    });
    if (files.length === 1) mkdirSync(cwd = join(cwd, "project"));
    const env = { HOME: root, USERPROFILE: root, ...(profile ? { OMO_PROFILE: profile } : {}) };
    const host = await import(pathToFileURL(resolver).href);
    const chains = host.modelChains({ cwd, env, models });
    const findings = host.configDoctorFindings({ cwd, env });
    const draft = files.filter((file) => file.draft);
    if (draft.length !== 1) throw new Error("expected one draft");
    const described = [...chains.categories, ...chains.agents].map((c) => ({
      targetId: `${c.kind}:${c.name}`, status: c.status, runtime: c.runtime,
      configured: c.rungs.filter((r) => r.source === "omo.json").map((r) => r.model) }));
    return {
      status: findings.length ? "needs-review" : "valid",
      findings: findings.map((f) => ({ kind: f.details.kind, message: f.message.replaceAll(root, "~") })),
      effective: {
        validation: findings.length ? "needs-review" : "valid",
        draftSha256: createHash("sha256").update(canonical(draft[0].config)).digest("hex"),
        resolverSha256: createHash("sha256").update(readFileSync(resolver)).digest("hex"),
        configProfile: chains.configProfile ?? null,
        layers: files.map(({ config, draft }, i) => ({ scope: i ? "project" : "user", draft,
          ...(draft ? {} : { config: routingOnly(config) }) })),
        routes: described },
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    const { values, tokens } = parseArgs({ tokens: true, options: {
      resolver: { type: "string" }, models: { type: "string" }, profile: { type: "string" },
      config: { type: "string", multiple: true }, draft: { type: "string" } } });
    const drafts = tokens.filter((t) => t.name === "draft").length;
    if (!values.resolver || !values.models || drafts !== 1) {
      throw new Error("usage: node routes.mjs --resolver INDEX.js --models MODELS.json [--profile NAME] [--config USER.json] --draft FILE.json [--config NEARER.json]");
    }
    const json = (path) => {
      try { return JSON.parse(readFileSync(path, "utf8")); }
      catch (error) { throw new Error(`${path}: ${error instanceof SyntaxError ? "not normalized JSON" : error.message}`); }
    };
    const models = json(values.models);
    if (!Array.isArray(models) || !models.every((m) => typeof m?.provider === "string" && typeof m.id === "string")) {
      throw new Error("models must be an array of {provider, id}");
    }
    const files = tokens.filter((t) => t.name === "config" || t.name === "draft")
      .map((t) => ({ draft: t.name === "draft", config: json(t.value) }));
    const result = await routes({ resolver: resolve(values.resolver), models, files, profile: values.profile });
    console.log(canonical(result));
    process.exitCode = result.status === "valid" ? 0 : 1;
  } catch (error) {
    console.error(JSON.stringify({ status: "invalid-input", message: error.message }));
    process.exitCode = 2;
  }
}
