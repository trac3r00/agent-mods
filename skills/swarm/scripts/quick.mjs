import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const SMALL = /(?:^|[-_.])(?:luna-fast|haiku|flash|mini|nano)(?=$|[-_.\d])/i;

export function isQuickModel(id) {
  const name = id.split("/").at(-1).split(":")[0];
  return SMALL.test(name) && !/(?:^|[-_.])(?:astra|fable|mythos|opus|sonnet)(?=$|[-_.\d])/i.test(name);
}

function readConfig(file) {
  const source = readFileSync(file, "utf8");
  if (globalThis.Bun?.JSONC) return Bun.JSONC.parse(source);
  const json = source.replace(/"(?:[^"\\]|\\.)*"|\/\/[^\n\r]*|\/\*[\s\S]*?\*\//g, part => part.startsWith('"') ? part : " ");
  return JSON.parse(json.replace(/"(?:[^"\\]|\\.)*"|,(?=\s*[}\]])/g, part => part === "," ? "" : part));
}

function small(entry, aliases) {
  const candidate = typeof entry === "string" && Object.hasOwn(aliases, entry) ? aliases[entry] : entry;
  const ref = typeof candidate === "string" ? candidate : candidate?.model;
  if (typeof ref !== "string" || !ref.includes("/")) return false;
  return isQuickModel(ref);
}

export function quickChainIssue(home) {
  const file = ["omo.jsonc", "omo.json"].map(name => join(home, name)).find(existsSync);
  if (!file) return "swarm: no OmO config to verify the quick chain; no workers started";
  let config;
  try {
    config = readConfig(file);
  } catch (error) {
    if (!(error instanceof SyntaxError) && !error.code) throw error;
    return `swarm: cannot read the quick chain from ${file}; no workers started`;
  }
  const native = config?.["[native]"] ?? config?.["[senpi]"];
  const quick = native?.categories?.quick ?? config?.categories?.quick;
  if (!quick) return "swarm: no quick category configured; no workers started";
  const chain = quick.models ?? [quick.model];
  const legacy = quick.fallback_models ?? [];
  const aliases = { ...config?.models, ...native?.models };
  if (quick.disable || !Array.isArray(chain) || !chain.length || !Array.isArray(legacy)
    || (quick.models && quick.model !== undefined) || ![...chain, ...legacy].every(entry => small(entry, aliases)))
    return "swarm: quick must resolve entirely to Luna Fast, Haiku, Flash, Mini or Nano, including fallbacks; no workers started";
}
