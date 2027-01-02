import type { ExtensionAPI } from "@code-yeongyu/senpi";
import { existsSync, readdirSync, unlinkSync, watch } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { hcMachines, type HcMachine, loginShell, runAgentMods, runProcess, type Runner, type RunResult, shortHost } from "../../shared/process.ts";
import { safeInterval } from "../../shared/timers.ts";
import { errorMessage, isRecord, readJson, writeJsonAtomic } from "../../shared/data.ts";
import { configPath, findRunner, readRunnerConfig } from "../runner/config.ts";
import { remoteArgv } from "../runner/remote.ts";
import { dashboardDir } from "./config.ts";
import { MAX_PANEL_TEXT } from "./requests.ts";

/**
 * A Session Ref (`omo://<host>[/<runner>]/session/<id>`, copied from the OmO panel) names the route the panel
 * used: the Herdr machine `<host>` (or this computer), then optionally a runner reached from there over hc.
 * Sending follows that route with `hc exec`, never OmO's account relay, and
 * hands the text to the session through its panel request channel (`dashboard/requests/<pane>`).
 */
export interface SessionRef { host: string; runner?: string; kind: "session" | "job"; id: string }

export const SEND_EXIT = { delivered: 0, unresolved: 2, unreachable: 3, not_found: 4, not_running: 5, refused: 6 } as const;
export type SendStatus = keyof typeof SEND_EXIT;
export type SendOutcome = { readonly message: string; readonly host?: string; readonly pane?: string } & (
	| { readonly status: "delivered"; readonly queued?: boolean }
	| { readonly status: Exclude<SendStatus, "delivered">; readonly queued?: never }
);
const SAFE_ID = /^[\w.-]{1,200}$/;

export function parseSessionRef(text: string): SessionRef {
	const match = /^omo:\/\/([^/\s]+)(?:\/([^/\s]+))?\/(session|job)\/([^/\s]+)\/?$/.exec(text.trim());
	if (!match) throw new Error(`Not a Session Ref: ${text.trim() || "(empty)"}. Expected omo://<host>[/<runner>]/session/<id>`);
	const decode = (part: string): string => {
		try { return decodeURIComponent(part); } catch { throw new Error(`Session Ref has a malformed part: ${part}`); }
	};
	const [, host = "", runner, kind, id = ""] = match;
	const ref: SessionRef = { host: decode(host), kind: kind === "job" ? "job" : "session", id: decode(id) };
	if (runner) ref.runner = decode(runner);
	if (!SAFE_ID.test(ref.id)) throw new Error(`Session Ref has an unsafe id: ${ref.id}`);
	return ref;
}

export type Route = { kind: "here"; runner?: string } | { kind: "machine"; machine: string; runner?: string };

export function resolveRoute(ref: SessionRef, localHost: string, machines: readonly HcMachine[] | undefined): Route | SendOutcome {
	const key = shortHost(ref.host);
	const runner = ref.runner ? { runner: ref.runner } : {};
	if (key === shortHost(localHost)) return { kind: "here", ...runner };
	const found = machines?.find((m) => shortHost(m.name) === key) ?? machines?.find((m) => m.host && shortHost(m.host) === key);
	if (found) return { kind: "machine", machine: found.name, ...runner };
	const known = machines === undefined
		? "hc (herdr-core) is not available here, so its machines cannot be checked"
		: `Herdr machines here: ${machines.map((m) => m.name).join(", ") || "none"}`;
	return {
		status: "unresolved", host: ref.host,
		message: `Cannot route to host "${ref.host}": it is not this computer (${localHost}) and not a Herdr machine here (${known}). Add it with \`hc machine add\`. The only other route is OmO's account relay (thread_send), which needs \`omo account\` sign-in on both machines.`,
	};
}

function pickPane(dataDir: string, sessionId: string): { pane: string; running: boolean } | undefined {
	const base = dashboardDir(dataDir);
	let names: string[];
	try { names = readdirSync(join(base, "hud")).filter((name) => name.endsWith(".json")); } catch { return undefined; }
	const panes = names.flatMap((name) => {
		const hud = readJson<unknown>(join(base, "hud", name), undefined);
		if (!isRecord(hud) || hud.sessionId !== sessionId) return [];
		const pane = name.slice(0, -5);
		return [{ pane, running: existsSync(join(base, "requests", pane)), at: typeof hud.updatedAt === "number" ? hud.updatedAt : 0 }];
	});
	panes.sort((a, b) => Number(b.running) - Number(a.running) || b.at - a.at);
	return panes[0];
}

function receipt(path: string, id: string) {
	const raw = readJson<unknown>(path, undefined);
	if (!isRecord(raw)) return undefined;
	const entries: unknown[] = [raw, ...(Array.isArray(raw.recent) ? raw.recent : [])];
	for (const entry of entries) {
		if (!isRecord(entry) || entry.id !== id) continue;
		if (entry.ok === true) return { ok: true, data: entry.data } as const;
		if (entry.ok === false) return { ok: false, error: typeof entry.error === "string" ? entry.error : "refused" } as const;
	}
}

/** Waits for `found()` on changes in `dir`, with a slow re-check for missed events; `undefined` at the deadline. */
function waitFor<T>(dir: string, found: () => T | undefined, timeoutMs: number): Promise<T | undefined> {
	return new Promise((resolve) => {
		let settled = false;
		let watcher: ReturnType<typeof watch> | undefined;
		const finish = (value: T | undefined): void => {
			if (settled) return;
			settled = true;
			watcher?.close(); clearInterval(backstop); clearTimeout(deadline);
			resolve(value);
		};
		const check = (): void => { const value = found(); if (value !== undefined) finish(value); };
		try { watcher = watch(dir, check); watcher.on("error", () => watcher?.close()); } catch { /* the backstop still checks */ }
		const backstop = safeInterval("session send receipt", check, 250);
		const deadline = setTimeout(() => finish(undefined), timeoutMs);
		check();
	});
}

export async function deliverHere(dataDir: string, sessionId: string, text: string, timeoutMs = 15_000): Promise<SendOutcome> {
	if (!SAFE_ID.test(sessionId)) return { status: "refused", message: `Unsafe session id: ${sessionId}` };
	if (!text.trim()) return { status: "refused", message: "Nothing to send: the message is empty" };
	if (text.length > MAX_PANEL_TEXT) return { status: "refused", message: `Message is ${text.length} characters; the limit is ${MAX_PANEL_TEXT}` };
	const found = pickPane(dataDir, sessionId);
	if (!found) {
		return { status: "not_found", message: `No OmO session ${sessionId} on this host: no agent-mods panel snapshot names it (the session must run in Herdr or on a runner with agent-mods enabled)` };
	}
	const { pane } = found;
	if (!found.running) return { status: "not_running", pane, message: `Session ${sessionId} last ran in pane ${pane} but is not running now (its request channel is closed)` };
	const requests = join(dashboardDir(dataDir), "requests");
	const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
	const requestPath = join(requests, pane, `${id}.json`);
	writeJsonAtomic(requestPath, { id, action: "message", text, sessionId });
	const result = await waitFor(requests, () => receipt(join(requests, `${pane}.result.json`), id), timeoutMs);
	if (!result) {
		try {
			unlinkSync(requestPath);
		} catch {
			return { status: "delivered", pane, message: `Session ${sessionId} picked the message up; its receipt did not arrive within ${Math.round(timeoutMs / 1000)}s` };
		}
		return { status: "not_running", pane, message: `Session ${sessionId} in pane ${pane} did not take the message within ${Math.round(timeoutMs / 1000)}s (not running or not answering); it was withdrawn` };
	}
	if (!result.ok) {
		const { error } = result;
		const hint = /unknown panel action/i.test(error) ? "; its agent-mods build predates session send, so restart OmO there on the current build" : "";
		return { status: "refused", pane, message: `Session ${sessionId} refused the message: ${error}${hint}` };
	}
	const queued = isRecord(result.data) && result.data.queued === true;
	return { status: "delivered", pane, queued, message: `Delivered to session ${sessionId} in pane ${pane}${queued ? " (queued as a follow-up: the session is busy)" : ""}` };
}

/** `agent-mods session deliver` arguments; the text goes on stdin and the id is validated, so nothing reaches a shell unquoted. */
const deliverArgs = (id: string, timeoutMs: number, runner?: string): string[] =>
	["session", "deliver", "--json", "--timeout", String(Math.ceil(timeoutMs / 1000)), ...(runner ? ["--runner", runner] : []), id];
const quote = (text: string): string => `'${text.replace(/'/g, "'\\''")}'`;

function lastJson(output: string): unknown {
	try { return JSON.parse(output.trim().split("\n").at(-1) ?? ""); }
	catch { return undefined; }
}

function isOutcome(value: unknown): value is SendOutcome {
	return isRecord(value) && typeof value.status === "string" && Object.hasOwn(SEND_EXIT, value.status)
		&& typeof value.message === "string" && (value.pane === undefined || typeof value.pane === "string")
		&& (value.host === undefined || typeof value.host === "string")
		&& (value.queued === undefined || (value.status === "delivered" && typeof value.queued === "boolean"));
}

export function remoteOutcome(where: string, r: RunResult): SendOutcome {
	const parsed = lastJson(r.stdout);
	if (isOutcome(parsed)) return { ...parsed, host: where };
	const said = `${r.stderr}\n${r.stdout}`;
	const hc = lastJson(r.stderr);
	if (isRecord(hc) && isRecord(hc.error) && typeof hc.error.message === "string") {
		return { status: "unreachable", host: where, message: `Host ${where} is unreachable: ${hc.error.message}` };
	}
	if (/agent-mods: (?:command )?not found|agent-mods: No such file/i.test(said)) {
		return { status: "unreachable", host: where, message: `Host ${where} answered but has no agent-mods CLI on its login PATH; install agent-mods there` };
	}
	if (/usage: agent-mods|agent-mods - add-ons for OmO/.test(said)) {
		return { status: "refused", host: where, message: `agent-mods on ${where} is too old for session send; update it there (agent-mods update)` };
	}
	const detail = said.trim().split("\n").slice(-3).join(" ").slice(0, 400) || `exit ${r.code}`;
	return { status: "unreachable", host: where, message: `Could not reach ${where}: ${detail}` };
}

export async function deliverViaRunner(dataDir: string, runnerName: string, sessionId: string, text: string, timeoutMs: number, run: Runner = runProcess): Promise<SendOutcome> {
	const remote = loginShell(deliverArgs(sessionId, timeoutMs)).map(quote).join(" ");
	let argv: string[];
	try { argv = remoteArgv(findRunner(readRunnerConfig(configPath(dataDir)), runnerName), remote, { input: text, timeoutMs: timeoutMs + 20_000 }); }
	catch (error) {
		return { status: "unresolved", host: runnerName, message: `Runner "${runnerName}" is not in this machine's runner config: ${errorMessage(error)}` };
	}
	const r = await run(argv, text, timeoutMs + 20_000);
	return remoteOutcome(runnerName, r);
}

export interface SendDeps { dataDir: string; localHost?: string; machines?: () => Promise<HcMachine[] | undefined>; run?: Runner; timeoutMs?: number }

export async function sendToRef(refText: string, text: string, deps: SendDeps): Promise<SendOutcome> {
	let ref: SessionRef;
	try { ref = parseSessionRef(refText); }
	catch (error) { return { status: "refused", message: errorMessage(error) }; }
	if (ref.kind === "job") return { status: "refused", host: ref.host, message: "A Job Ref names an isolated job with no interactive session to message" };
	const run = deps.run ?? runProcess;
	const timeoutMs = deps.timeoutMs ?? 15_000;
	const localHost = deps.localHost ?? hostname();
	const route = resolveRoute(ref, localHost, shortHost(ref.host) === shortHost(localHost) ? [] : await (deps.machines ?? (() => hcMachines(run)))());
	if ("status" in route) return route;
	const label = ref.runner ? `${ref.host}/${ref.runner}` : ref.host;
	if (route.kind === "here") {
		const outcome = route.runner
			? await deliverViaRunner(deps.dataDir, route.runner, ref.id, text, timeoutMs, run)
			: await deliverHere(deps.dataDir, ref.id, text, timeoutMs);
		return { ...outcome, host: label };
	}
	const r = await runAgentMods(route.machine, deliverArgs(ref.id, timeoutMs, route.runner), text, timeoutMs + 30_000, run);
	return { ...remoteOutcome(route.machine, r), host: label };
}

export function registerSessionSendTool(pi: ExtensionAPI, dataDir: string): void {
	pi.registerTool({
		name: "session_send", label: "Send to Session Ref",
		description: "Send a message to the OmO session an omo:// Session Ref names (omo://<host>[/<runner>]/session/<id>, copied from the OmO panel). It follows the panel's hc route through the machine and optional runner and needs no OmO account sign-in; use it instead of thread_send for omo:// refs. Reports delivered, unresolved, unreachable, not_found, not_running or refused.",
		parameters: { type: "object", properties: {
			ref: { type: "string", description: "The Session Ref, e.g. omo://imac/session/<id>" },
			text: { type: "string", description: `Message for that session (at most ${MAX_PANEL_TEXT} characters)` },
		}, required: ["ref", "text"], additionalProperties: false },
		async execute(_id, params) {
			if (!isRecord(params) || typeof params.ref !== "string" || typeof params.text !== "string") throw new TypeError("Expected a Session Ref and message text");
			const outcome = await sendToRef(params.ref, params.text, { dataDir });
			return { content: [{ type: "text" as const, text: `${outcome.status}: ${outcome.message}` }], details: outcome, ...(outcome.status === "delivered" ? {} : { isError: true }) };
		},
	});
}
