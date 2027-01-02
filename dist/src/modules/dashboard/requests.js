import { mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, watch } from "node:fs";
import { dirname, join } from "node:path";
import { guarded, safeInterval } from "../../shared/timers.js";
import { errorMessage, isRecord, readJson, writeJsonAtomic } from "../../shared/data.js";
import { dashboardDir } from "./config.js";
import { isPanelMessage, isPanelRequestId, MAX_PANEL_TEXT } from "./panel-input.js";
import { parseMcpRequest } from "./mcp.js";
import { parseAgentRequest } from "./agent-requests.js";
import { parseAutomationRequest } from "./automations.js";
import { parseRunnerRequest } from "./runner-requests.js";
import { parseBotRequest } from "../bots/index.js";
// core/defaults.js THINKING_LEVEL_OPTIONS; the public setter type checks this list.
export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
export { MAX_PANEL_TEXT };
export async function handlePanelRequest(raw, pi, ctx, actions = {}) {
    if (!isRecord(raw) || !isPanelRequestId(raw.id))
        throw new Error("Request needs a safe string id (at most 200 characters)");
    const { id, sessionId } = raw;
    function checkSession() {
        if (sessionId !== undefined && (typeof sessionId !== "string" || !sessionId || sessionId !== ctx.sessionManager?.getSessionId()))
            throw new Error("The plugin session has changed");
    }
    function dispatch(request, handler, label) {
        if (!handler)
            throw new Error(`${label} unavailable`);
        return handler.call(actions, request);
    }
    switch (raw.action) {
        case "model": {
            const { provider, model: name } = raw;
            if (typeof provider !== "string" || typeof name !== "string")
                throw new Error("Model request needs string provider and model");
            const model = ctx.modelRegistry.getAvailable().find((model) => model.provider === provider && model.id === name);
            if (!model)
                throw new Error("Model is not available or authenticated");
            if (!await pi.setModel(model))
                throw new Error("Model selection failed");
            return;
        }
        case "thinking": {
            const level = THINKING_LEVELS.find((level) => level === raw.level);
            if (!level)
                throw new Error("Invalid thinking level");
            pi.setThinkingLevel(level);
            return;
        }
        case "paste":
            if (typeof raw.text !== "string" || raw.text.length > MAX_PANEL_TEXT)
                throw new Error(`Paste text must be a string of at most ${MAX_PANEL_TEXT} characters`);
            checkSession();
            ctx.ui.pasteToEditor(raw.text);
            return;
        case "skill": {
            if (typeof raw.name !== "string" || !/^(?:skill:)?[A-Za-z][A-Za-z0-9:_-]*$/.test(raw.name))
                throw new Error("Invalid skill name");
            checkSession();
            const name = `skill:${raw.name.replace(/^skill:/, "")}`;
            if (!pi.getCommands?.().some((command) => command.source === "skill" && command.name === name))
                throw new Error("Skill is not available");
            ctx.ui.setEditorText(`/${name} ${ctx.ui.getEditorText()}`);
            return;
        }
        case "mcp": {
            const request = parseMcpRequest(raw);
            checkSession();
            return dispatch({ ...request, id }, actions.mcp, "MCP actions");
        }
        case "agent": return dispatch({ ...parseAgentRequest(raw), id }, actions.agent, "Agent actions");
        case "automation": return dispatch({ ...parseAutomationRequest(raw), id }, actions.automation, "Automation actions");
        case "runner": return dispatch({ ...parseRunnerRequest(raw), id }, actions.runner, "Runner actions");
        case "bot": return dispatch({ ...parseBotRequest(raw), id }, actions.bot, "Bot actions");
        case "message":
            if (!isPanelMessage(raw.text))
                throw new Error(`Message text must be a non-empty string of at most ${MAX_PANEL_TEXT} characters`);
            if (sessionId !== undefined && typeof sessionId !== "string")
                throw new Error("Message sessionId must be a string");
            return dispatch({ id, action: "message", text: raw.text, ...(sessionId !== undefined ? { sessionId } : {}) }, actions.message, "Message delivery");
        default: throw new Error("Unknown panel action");
    }
}
const scheduler = {
    watch: (path, changed) => watch(path, changed),
    interval: (tick) => {
        const timer = safeInterval("dashboard panel requests", tick, 1_000);
        return () => clearInterval(timer);
    },
};
/** One serial drain for both watch events and the fallback poll. stop() waits out a running action. */
export class PanelRequests {
    stopped = false;
    pending;
    dirty = false;
    now;
    stopWatch;
    stopPoll;
    resultPath;
    handle;
    afterReceipts = [];
    dir;
    constructor(dataDir, pane, handle, schedule = scheduler) {
        this.handle = handle;
        this.now = schedule.now ?? Date.now;
        const safe = pane.replace(/[^\w.-]/g, "_");
        this.dir = join(dashboardDir(dataDir), "requests", safe);
        this.resultPath = join(dirname(this.dir), `${safe}.result.json`);
        mkdirSync(this.dir, { recursive: true });
        const changed = guarded("dashboard panel requests", () => this.drain());
        let watcher;
        guarded("dashboard panel request watch", () => {
            watcher = schedule.watch(this.dir, changed);
            watcher.on("error", (error) => guarded("dashboard panel request watch", () => { watcher?.close(); throw error; })());
        })();
        this.stopWatch = () => watcher?.close();
        this.stopPoll = schedule.interval(changed);
        changed();
    }
    drain() {
        if (this.stopped)
            return Promise.resolve();
        this.dirty = true;
        if (this.pending)
            return this.pending;
        this.pending = (async () => {
            do {
                this.dirty = false;
                await this.consume();
            } while (this.dirty && !this.stopped);
        })().finally(() => {
            this.pending = undefined;
            if (this.dirty && !this.stopped)
                void guarded("dashboard panel request follow-up", () => this.drain())();
            // Reload tears this extension down; never await it inside the drain shutdown waits for.
            for (const effect of this.afterReceipts.splice(0)) {
                guarded("dashboard panel lifecycle", async () => {
                    try {
                        await effect.run();
                    }
                    catch (error) {
                        this.publish({ id: effect.id, ok: false, error: error instanceof Error ? error.message : "Panel lifecycle failed", at: this.now() });
                    }
                })();
            }
        });
        return this.pending;
    }
    async consume() {
        for (const name of readdirSync(this.dir).filter((name) => name.endsWith(".json")).sort()) {
            if (this.stopped)
                return;
            const path = join(this.dir, name);
            let id = name.slice(0, -5);
            let result;
            try {
                let raw;
                try {
                    raw = JSON.parse(readFileSync(path, "utf8"));
                }
                catch {
                    // Herdr writeTextFile creates a new file before filling it. A create event can
                    // precede the write; leave it in order for the change event or fallback tick.
                    const file = statSync(path, { throwIfNoEntry: false });
                    if (!file)
                        continue;
                    if (/^\d+-[\da-z]+\.json$/.test(name) && Math.abs(this.now() - file.mtimeMs) < 2_000)
                        return;
                    throw new Error("Invalid request JSON");
                }
                if (isRecord(raw) && typeof raw.id === "string")
                    id = raw.id;
                const outcome = await this.handle(raw);
                const { data, after } = typeof outcome === "function" ? { after: outcome, data: undefined } : outcome ?? {};
                if (after)
                    this.afterReceipts.push({ id, run: after });
                result = { id, ok: true, ...(data !== undefined ? { data } : {}), at: this.now() };
            }
            catch (error) {
                result = { id, ok: false, error: errorMessage(error), at: this.now() };
            }
            // Consume before publishing a receipt, so another tick cannot replay a completed action.
            unlinkSync(path);
            this.publish(result);
        }
    }
    /** A later answer to a request already receipted (a queued MCP change that ran or failed). */
    report(outcome) {
        this.publish({ ...outcome, at: this.now() });
    }
    /**
     * The latest answers ride along in every write (`recent`), read back from the file each time: a reload runs the
     * retiring channel and its replacement side by side, and either one's answers must survive the other's next write.
     */
    publish({ recent: _, ...entry }) {
        const raw = readJson(this.resultPath, undefined);
        const previous = isRecord(raw) && Array.isArray(raw.recent) ? raw.recent : [];
        const recent = previous.filter((r) => isRecord(r) && typeof r.id === "string" && typeof r.ok === "boolean" && typeof r.at === "number");
        writeJsonAtomic(this.resultPath, { ...entry, recent: [...recent, entry].slice(-20) });
    }
    async stop() {
        this.stopped = true;
        this.stopWatch();
        this.stopPoll();
        await this.pending;
    }
}
