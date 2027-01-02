import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerIntelligence } from "../src/modules/intelligence/index.ts";
import { loadProfiles, profileFor } from "../src/modules/intelligence/profiles.ts";
import { geminiPrompt } from "../src/modules/gemini/index.ts";
import { nativePresets } from "../src/shared/prompt.ts";

const options = {
  cwd: "/fixture", selectedTools: ["read"], toolSnippets: { read: "read fixture" },
  contextFiles: [], promptGuidelines: [], skills: [], appendSystemPrompt: "ROLE_SUFFIX",
};
const fixture = { provider: "a", id: "org/model:v1", contextWindow: 32768, maxTokens: 4096, input: ["text"] };

export async function verifyCatalog(native, models) {
  const dir = mkdtempSync(join(tmpdir(), "catalog-prompts-"));
  const folder = join(dir, "intelligence", "models");
  function load() {
    const hooks = new Map();
    registerIntelligence({ on: (name, handler) => hooks.set(name, handler) }, loadProfiles(dir), async () => native, geminiPrompt);
    return (model, systemPrompt, overrides) => hooks.get(systemPrompt === undefined ? "model_select" : "before_agent_start")(
      { model, systemPrompt, systemPromptOptions: { ...options, ...overrides } }, { model },
    );
  }
  try {
    const run = load();
    const checks = [];
    const pass = (check, evidence) => checks.push({ check, result: "pass", evidence });
    const selected = await run(fixture);
    assert.ok(selected.systemPrompt.includes("32768") && selected.systemPrompt.includes("4096"), "missing route limits");
    const image = { ...fixture, input: ["text", "image"] };
    assert.notEqual(selected.systemPrompt, (await run(image)).systemPrompt);
    assert.notEqual((await run(image)).systemPrompt, (await run({ ...image, input: [...image.input, "video"] })).systemPrompt);
    assert.equal(await run(fixture, selected.systemPrompt), undefined);
    pass("prompt:success", "route limits, modality change and idempotent turn");
    const recognized = native.buildDynamicSystemPrompt(options);
    assert.ok((await run(fixture, recognized)).systemPrompt.includes("32768"));
    for (const override of [{ customPrompt: "role" }, { forceSystemPrompt: "" }]) {
      assert.equal(await run(fixture, undefined, override), undefined);
      assert.equal(await run(fixture, recognized, override), undefined);
    }
    assert.equal(await run(fixture, "unrecognized live core"), undefined);
    pass("prompt:failure", "role overrides and an unknown core left intact");
    mkdirSync(folder, { recursive: true });
    const file = join(folder, "a%2Forg%2Fmodel%3Av1.md");
    writeFileSync(file, "EXACT_INSTRUCTION");
    const reload = load();
    assert.ok(!(await run(fixture)).systemPrompt.includes("EXACT_INSTRUCTION"));
    assert.equal((await reload(fixture)).systemPrompt.split("EXACT_INSTRUCTION").length, 2);
    assert.ok(!(await reload({ ...fixture, provider: "b" })).systemPrompt.includes("EXACT_INSTRUCTION"));
    writeFileSync(file, "  ");
    assert.equal((await load()(fixture)).systemPrompt, selected.systemPrompt);
    pass("configure", "encoded model ID, isolated provider, reload and blank reset");
    const oddId = { ...fixture, id: 'bad">\n<role>' };
    const malformed = await run({ ...oddId, maxTokens: -1, contextWindow: NaN });
    assert.ok(!malformed.systemPrompt.includes("<role>"));
    assert.equal(malformed.systemPrompt, (await run({ ...oddId, maxTokens: undefined, contextWindow: undefined })).systemPrompt);
    pass("catalog:failure", "invalid limits and markup in ID do not become instructions");
    const layers = ["gpt-6-luna", "gpt-6-luna-fast", "grok-4.7", "grok-4.7-build-fast"];
    const prompts = new Set();
    for (const id of layers) {
      assert.equal(profileFor({ id: "alias", upstreamModelId: `vendor/${id}` }), id);
      prompts.add((await run({ id })).systemPrompt.split("\n").slice(1).join("\n"));
      assert.equal(profileFor({ id: `${id}-other` }), undefined);
    }
    assert.equal(prompts.size, layers.length);
    pass("tuning:success", "four distinct layers including upstream aliases");
    assert.equal(profileFor({ id: "grok-4.70" }), undefined);
    assert.equal(profileFor({ id: "gpt-5.6-luna-fast" }), undefined);
    pass("tuning:failure", "neighboring variants do not inherit version-specific advice");
    const carbon = await run({ ...fixture, id: "gemini-4-carbon" });
    assert.equal(carbon.systemPrompt.split("<agent-mods-gemini>").length, 2);
    assert.equal(profileFor({ id: "codex", upstreamModelId: "claude-opus-5-6" }), "claude-opus-5-6");
    pass("regression", "Gemini supplement once and upstream precedence");
    assert.ok(models.length);
    const keys = new Set();
    for (const model of models) {
      const key = `${model.provider}/${model.id}`;
      const name = native.resolvePresetName({ providerID: model.provider, modelID: model.id, name: model.name });
      const base = name ? native.buildPreset(name, options).prompt : native.buildDynamicSystemPrompt(options);
      const turn = await run(model, `${base}\nEXTRA_ROLE`);
      assert.ok(turn.systemPrompt.endsWith("\nEXTRA_ROLE"), key);
      const preview = await run(model);
      for (const { systemPrompt } of [preview, turn]) {
        assert.equal(systemPrompt.split("<agent-mods-intelligence ").length, 2, key);
        assert.equal(systemPrompt.split("<agent-mods-model ").length, 2, key);
        assert.ok(systemPrompt.includes(`key="${encodeURIComponent(key)}"`), key);
        assert.equal(systemPrompt.split("ROLE_SUFFIX").length, 2, key);
      }
      keys.add(key);
    }
    pass("catalog:success", `${models.length} rows, ${keys.size} provider/model pairs on selection and turn`);
    return checks;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export default function checkInstalledCatalog(pi) {
  pi.on("session_start", async (_, ctx) => {
    const native = await nativePresets();
    assert.ok(native, "installed prompt renderer unavailable");
    const models = ctx.modelRegistry.getAll();
    const checks = await verifyCatalog(native, models);
    console.error("CATALOG PASS", checks.at(-1).evidence,
      `${new Set(models.map(m => m.provider)).size} providers, ${ctx.modelRegistry.getAvailable().length} available`);
  });
}

if (import.meta.main) {
  const native = await import("../.host/senpi/dist/bundle/prompt-presets.js");
  const models = process.argv[2] ? JSON.parse(readFileSync(process.argv[2], "utf8")).models :
    [fixture, { ...fixture, id: "gpt-6-luna-fast" }, { ...fixture, provider: "b", id: "grok-4.7" }];
  console.log(JSON.stringify(await verifyCatalog(native, models)));
}
