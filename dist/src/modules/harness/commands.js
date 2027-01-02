import { writeSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
const TURN_START_MS = 30_000;
const headless = (ctx) => ctx.mode === "print" || ctx.mode === "json";
/** `omo -p` shows no notifications and keeps process.stdout for the model's answer, so this writes to the stream itself; a warning fails the run. */
function tell(ctx, text, level, stream = 2) {
    if (!headless(ctx))
        return ctx.ui.notify(text, level);
    writeSync(stream, `${text}\n`);
    if (level === "warning")
        process.exitCode = 1;
}
export function registerCommands(pi, run) {
    let turnStarted = Promise.withResolvers();
    pi.on("agent_start", () => turnStarted.resolve(true));
    /** `omo -p` exits once its commands return and nothing runs, and a sent message counts as running only when its turn starts. */
    const send = async (text, ctx) => {
        turnStarted = Promise.withResolvers();
        pi.sendUserMessage(text, { expandPromptTemplates: true, ...(ctx.isIdle() ? {} : { deliverAs: "followUp" }) });
        if (!headless(ctx))
            return;
        const waiting = new AbortController();
        const started = await Promise.race([turnStarted.promise, delay(TURN_START_MS, false, { signal: waiting.signal })]);
        waiting.abort();
        if (started)
            await ctx.waitForIdle();
        else
            tell(ctx, `The model did not start within ${TURN_START_MS / 1_000} seconds, so nothing was done.`, "warning");
    };
    const startSkill = async (skill, args, ctx) => {
        if (pi.getCommands().some((c) => c.source === "skill" && c.name.replace(/^skill:/, "") === skill))
            await send(`/skill:${skill} ${args}`, ctx);
        else
            tell(ctx, `The ${skill} skill is not installed or its group is off (/skills groups).`, "warning");
    };
    pi.registerCommand("harness", {
        description: "Inspect the project graph or check direction, tests, stale parts, first-day questions, commit or PR (agent-mods)",
        argumentHint: "[status|init|start <request>|graph [file]]",
        getArgumentCompletions: (prefix) => ["status", "init", "start", "graph"].filter((c) => c.startsWith(prefix.trim())).map((c) => ({ value: c, label: c })),
        handler: async (args, ctx) => {
            const mode = args.trim();
            const graph = /^graph(?:\s+(.+))?$/.exec(mode);
            if (graph) {
                if (!ctx.isProjectTrusted?.())
                    return tell(ctx, "Graph inspection requires a trusted checkout.", "warning");
                try {
                    const { graphOutput } = await import("./graph.js");
                    const text = await graphOutput({ cwd: ctx.cwd, paths: graph[1] ? [graph[1]] : [], run, signal: ctx.signal });
                    if (!ctx.signal?.aborted && ctx.isProjectTrusted())
                        tell(ctx, text, "info", 1);
                }
                catch (error) {
                    if (!ctx.signal?.aborted && ctx.isProjectTrusted())
                        tell(ctx, error instanceof Error ? error.message : String(error), "warning");
                }
                return;
            }
            const request = /^start\s+([\s\S]+)$/.exec(mode)?.[1];
            if (mode === "status" || request) {
                const { code, stdout, stderr } = await run(request ? ["start", "--", request] : ["check"], ctx.cwd);
                tell(ctx, [stderr.trim(), stdout.trim()].filter(Boolean).join("\n"), code === 0 ? "info" : "warning", ctx.mode === "print" ? 1 : 2);
                return;
            }
            if (mode && mode !== "init")
                return tell(ctx, "Use /harness, /harness status, /harness init, /harness graph [file] or /harness start <request>", "warning");
            await startSkill("max-build", mode === "init" ? "harness init" : "harness", ctx);
        },
    });
    pi.registerCommand("swarm", {
        description: "This model plans and judges; small models do the parts in parallel (agent-mods)",
        argumentHint: "<task>",
        handler: async (args, ctx) => {
            if (!args.trim())
                return tell(ctx, "Use /swarm <task>", "warning");
            await startSkill("swarm", args.trim(), ctx);
        },
    });
}
