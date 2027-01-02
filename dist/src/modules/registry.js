import { changeModules, enabledModules, readModulesConfig, writeModulesConfig } from "../shared/modules-config.js";
import { runnerUnavailable } from "./runner/config.js";
const modules = [
    ["guard", () => import("./guard/index.js"), "Checks the engine seams on start and switches off only what an OmO update broke (/mods health)"],
    ["usage", () => import("./usage/index.js"), "Quota-aware account routing, usage tracker, and dashboard (/usage)"],
    ["model-blacklist", () => import("./model-blacklist/index.js"), "Exclude individual models from default and fallback chains without routing overrides (/model-blacklist)"],
    ["gpt-context", () => import("./gpt-context/index.js"), "Use verified 1M-class OpenAI API context capacity without inflating subscription or unsupported model limits"],
    ["daybreak", () => import("./daybreak/index.js"), "Daybreak Blue and Red through native OpenAI API or ChatGPT subscription auth; access requires provider approval"],
    ["tx", () => import("./tx/index.js"), "TX keyword: a smarter ultrawork that applies the right skill and sizes guidance and thinking to the task"],
    ["intelligence", async (enabled) => {
            const { default: intelligence } = await import("./intelligence/index.js");
            const notes = enabled?.has("gemini") ? (await import("./gemini/index.js")).geminiPrompt : undefined;
            return { default: pi => intelligence(pi, notes) };
        }, "Shared system prompt with model-specific guidance, repeated-error hints and unified-TLA checks"],
    ["gemini", async (enabled) => {
            const gemini = await import("./gemini/index.js");
            if (!enabled?.has("intelligence"))
                return gemini;
            const { profileFor } = await import("./intelligence/profiles.js");
            return { default: (pi, hub) => gemini.default(pi, hub, profileFor) };
        }, "Short per-model prompt notes for Gemini 4 Carbon, Neon and Hydrogen, aimed at each model's known failure modes"],
    ["manager", () => import("./manager/index.js"), "Skills, MCP servers and extensions management (/skills, /mods)"],
    ["activity", () => import("./activity/index.js"), "Live background activity in a Herdr pane (/activity)"],
    ["control", () => import("./control/index.js"), "Pause, timers, stuck-turn watchdog and laptop power safety (/pause, /timer, /watchdog)"],
    ["herdr", () => import("./herdr/index.js"), "Task-based Herdr space names and window freeze watchdog with automatic recovery (/herdr)"],
    ["redaction", () => import("./redaction/index.js"), "Hides API keys, tokens and passwords in tool output from the model and the session file, and keeps the markers from being written back"],
    ["eval-errors", () => import("./eval-errors/index.js"), "Reports failed eval runs as tool errors without failing cells that handled a nested error"],
    ["slop", () => import("./slop/index.js"), "Lint-style gate on agent edits: narrating comments, suppressions, skipped tests, empty catches, stubs and a project's .slop.json rules"],
    ["harness", () => import("./harness/index.js"), "Holds edits and pushes to the direction in .harness.json, flags removed exports and says when to commit or open a PR (/harness, /swarm)"],
    ["handoff", () => import("./handoff/index.js"), "Keeps OmO's final report from being written as a quote, which OmO draws in the same grey as thinking"],
    ["artifacts", () => import("./artifacts/index.js"), "Requires task-owned temporary artifacts to be cleaned up or retained in the project before completion"],
    ["media", () => import("./media/index.js"), "OCR and image generation using signed-in Codex or Grok, with generated images retained in the project"],
    ["dashboard", () => import("./dashboard/index.js"), "Herdr subagent tabs and session snapshots for native Herdr.app panels (/dashboard)"],
    ["bots", () => import("./bots/index.js"), "Send context-aware tasks to personal bots and receive their replies (/bot, bot_send)"],
    ["chat", () => import("./chat/index.js"), "OmO chat in the /mods dashboard, on OmO's own session host, and a way into your terminal sessions (/mods chat)"],
    ["aside", () => import("./aside/index.js"), "Hands this session to the Aside browser's chat: Aside runs on the session's model through OmO until you return (ask to continue in Aside; /aside shows or ends it)"],
    ["backlog", () => import("./backlog/index.js"), "Tasks that start as /parallel agents when subscription quota would reset unused (/backlog)"],
    ["notify", () => import("./notify/index.js"), "Phone push (ntfy, Pushover) and shell hooks for OmO events (/notify)"],
    ["companion", () => import("./companion/index.js"), "Opt-in evidence-linked next actions without automatic model calls (/companion)"],
    ["learning", () => import("./learning/index.js"), "Review attributable lessons from explicitly verified task outcomes (/learn)"],
    ["review", () => import("./review/index.js"), "Interactive local document comments sent once to the originating session (/review)"],
    ["worktrees", () => import("./worktrees/index.js"), "Automatic worktree spaces for new sessions and parallel agents with diff review and merge (/parallel)"],
    ["console", () => import("./console/index.js"), "Setup tab in the /mods console: models and roles, providers and accounts, modules, setup export/import (/mods setup)"],
    ["runner", () => import("./runner/index.js"), "Remote jobs and sessions (/runner). Requires a host: agent-mods runner setup wizard"],
];
export const MODULE_INFO = modules.map(([id, , description]) => ({ id, description }));
export const MODULE_LOADERS = Object.fromEntries(modules.map(([id, load]) => [id, load]));
export function activeModules(dataDir, ids, config) {
    const active = enabledModules(ids, config);
    if (active.has("runner") && runnerUnavailable(dataDir))
        active.delete("runner");
    return active;
}
export function saveModuleSelection(dataDir, words, ids) {
    const updated = changeModules(readModulesConfig(dataDir), words, ids);
    if (words[0] === "on" && words.includes("runner")) {
        const reason = runnerUnavailable(dataDir);
        if (reason)
            throw new RangeError(reason);
    }
    return writeModulesConfig(dataDir, updated);
}
