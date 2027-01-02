import type { ExtensionAPI } from "@code-yeongyu/senpi";
import type { Hub } from "../hub/hub.ts";
import { changeModules, enabledModules, type ModulesConfig, readModulesConfig, writeModulesConfig } from "../shared/modules-config.ts";
import { runnerUnavailable } from "./runner/config.ts";

type Loader = (enabled?: ReadonlySet<string>) => Promise<{ default: (pi: ExtensionAPI, hub: Hub) => void | Promise<void> }>;

const modules: readonly [id: string, load: Loader, description: string][] = [
	["guard", () => import("./guard/index.ts"), "Checks the engine seams on start and switches off only what an OmO update broke (/mods health)"],
	["usage", () => import("./usage/index.ts"), "Quota-aware account routing, usage tracker, and dashboard (/usage)"],
	["model-blacklist", () => import("./model-blacklist/index.ts"), "Exclude individual models from default and fallback chains without routing overrides (/model-blacklist)"],
	["gpt-context", () => import("./gpt-context/index.ts"), "Use verified 1M-class OpenAI API context capacity without inflating subscription or unsupported model limits"],
	["daybreak", () => import("./daybreak/index.ts"), "Daybreak Blue and Red through native OpenAI API or ChatGPT subscription auth; access requires provider approval"],
	["tx", () => import("./tx/index.ts"), "TX keyword: a smarter ultrawork that applies the right skill and sizes guidance and thinking to the task"],
	["intelligence", async enabled => {
		const { default: intelligence } = await import("./intelligence/index.ts");
		const notes = enabled?.has("gemini") ? (await import("./gemini/index.ts")).geminiPrompt : undefined;
		return { default: pi => intelligence(pi, notes) };
	}, "Shared system prompt with model-specific guidance, repeated-error hints and unified-TLA checks"],
	["gemini", async enabled => {
		const gemini = await import("./gemini/index.ts");
		if (!enabled?.has("intelligence")) return gemini;
		const { profileFor } = await import("./intelligence/profiles.ts");
		return { default: (pi, hub) => gemini.default(pi, hub, profileFor) };
	}, "Short per-model prompt notes for Gemini 4 Carbon, Neon and Hydrogen, aimed at each model's known failure modes"],
	["manager", () => import("./manager/index.ts"), "Skills, MCP servers and extensions management (/skills, /mods)"],
	["activity", () => import("./activity/index.ts"), "Live background activity in a Herdr pane (/activity)"],
	["control", () => import("./control/index.ts"), "Pause, timers, stuck-turn watchdog and laptop power safety (/pause, /timer, /watchdog)"],
	["herdr", () => import("./herdr/index.ts"), "Task-based Herdr space names and window freeze watchdog with automatic recovery (/herdr)"],
	["redaction", () => import("./redaction/index.ts"), "Hides API keys, tokens and passwords in tool output from the model and the session file, and keeps the markers from being written back"],
	["eval-errors", () => import("./eval-errors/index.ts"), "Reports failed eval runs as tool errors without failing cells that handled a nested error"],
	["slop", () => import("./slop/index.ts"), "Lint-style gate on agent edits: narrating comments, suppressions, skipped tests, empty catches, stubs and a project's .slop.json rules"],
	["harness", () => import("./harness/index.ts"), "Holds edits and pushes to the direction in .harness.json, flags removed exports and says when to commit or open a PR (/harness, /swarm)"],
	["handoff", () => import("./handoff/index.ts"), "Keeps OmO's final report from being written as a quote, which OmO draws in the same grey as thinking"],
	["artifacts", () => import("./artifacts/index.ts"), "Requires task-owned temporary artifacts to be cleaned up or retained in the project before completion"],
	["media", () => import("./media/index.ts"), "OCR and image generation using signed-in Codex or Grok, with generated images retained in the project"],
	["dashboard", () => import("./dashboard/index.ts"), "Herdr subagent tabs and session snapshots for native Herdr.app panels (/dashboard)"],
	["bots", () => import("./bots/index.ts"), "Send context-aware tasks to personal bots and receive their replies (/bot, bot_send)"],
	["chat", () => import("./chat/index.ts"), "OmO chat in the /mods dashboard, on OmO's own session host, and a way into your terminal sessions (/mods chat)"],
	["aside", () => import("./aside/index.ts"), "Hands this session to the Aside browser's chat: Aside runs on the session's model through OmO until you return (ask to continue in Aside; /aside shows or ends it)"],
	["backlog", () => import("./backlog/index.ts"), "Tasks that start as /parallel agents when subscription quota would reset unused (/backlog)"],
	["notify", () => import("./notify/index.ts"), "Phone push (ntfy, Pushover) and shell hooks for OmO events (/notify)"],
	["companion", () => import("./companion/index.ts"), "Opt-in evidence-linked next actions without automatic model calls (/companion)"],
	["learning", () => import("./learning/index.ts"), "Review attributable lessons from explicitly verified task outcomes (/learn)"],
	["review", () => import("./review/index.ts"), "Interactive local document comments sent once to the originating session (/review)"],
	["worktrees", () => import("./worktrees/index.ts"), "Automatic worktree spaces for new sessions and parallel agents with diff review and merge (/parallel)"],
	["console", () => import("./console/index.ts"), "Setup tab in the /mods console: models and roles, providers and accounts, modules, setup export/import (/mods setup)"],
	["runner", () => import("./runner/index.ts"), "Remote jobs and sessions (/runner). Requires a host: agent-mods runner setup wizard"],
];

export const MODULE_INFO: readonly { id: string; description: string }[] = modules.map(([id, , description]) => ({ id, description }));
export const MODULE_LOADERS: Readonly<Record<string, Loader>> = Object.fromEntries(modules.map(([id, load]) => [id, load]));

export function activeModules(dataDir: string, ids: readonly string[], config: ModulesConfig): Set<string> {
	const active = enabledModules(ids, config);
	if (active.has("runner") && runnerUnavailable(dataDir)) active.delete("runner");
	return active;
}

export function saveModuleSelection(dataDir: string, words: readonly string[], ids: readonly string[]): string | undefined {
	const updated = changeModules(readModulesConfig(dataDir), words, ids);
	if (words[0] === "on" && words.includes("runner")) {
		const reason = runnerUnavailable(dataDir);
		if (reason) throw new RangeError(reason);
	}
	return writeModulesConfig(dataDir, updated);
}
