import { execFile } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { isRecord, readJson } from "../../shared/data.ts";
import { parseAssistant } from "./analytics.ts";

const run = promisify(execFile);
const modelPart = (value: unknown): value is string => typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(value);
const amount = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
interface Observation {
	readonly resolved: readonly string[];
	readonly served: readonly string[];
	readonly tokens: number | null;
	readonly reportedUsd: number | null;
	readonly costSource: "session.usage.cost.total" | "unknown";
}

const empty: Observation = { resolved: [], served: [], tokens: null, reportedUsd: null, costSource: "unknown" };

function observations(text: string, since: number): Observation {
	const resolved = new Set<string>();
	const served = new Set<string>();
	const seen = new Set<string>();
	let tokens: number | null = 0;
	let reportedUsd: number | null = 0;
	for (const line of text.split("\n")) {
		if (!line.trim()) continue;
		const entry: unknown = JSON.parse(line);
		if (!isRecord(entry)) continue;
		if (entry.type === "model_change" && modelPart(entry.provider) && modelPart(entry.modelId)) {
			if (!since || (typeof entry.timestamp === "string" && Date.parse(entry.timestamp) >= since)) {
				resolved.add(`${entry.provider}/${entry.modelId}`);
			}
			continue;
		}
		const sample = parseAssistant(entry, undefined);
		if (!sample && isRecord(entry.message) && entry.message.role === "assistant") return empty;
		if (!sample || sample.at < since || !isRecord(entry.message)) continue;
		const key = typeof entry.id === "string" ? entry.id : sample.key;
		if (seen.has(key)) continue;
		seen.add(key);
		if (modelPart(sample.provider) && modelPart(sample.model) && sample.provider !== "unknown" && sample.model !== "unknown"
			&& !sample.perf.errors && !sample.perf.aborted) served.add(`${sample.provider}/${sample.model}`);
		const usage = isRecord(entry.message.usage) ? entry.message.usage : {};
		const cost = isRecord(usage.cost) ? usage.cost.total : undefined;
		reportedUsd = reportedUsd !== null && usage.costUnknown !== true && amount(cost) ? reportedUsd + cost : null;
		tokens = tokens !== null && amount(usage.totalTokens) && Number.isSafeInteger(usage.totalTokens)
			? tokens + usage.totalTokens : null;
	}
	if (!seen.size) return { ...empty, resolved: [...resolved] };
	return { resolved: [...resolved], served: [...served], tokens, reportedUsd, costSource: reportedUsd === null ? "unknown" : "session.usage.cost.total" };
}

/** Read only the collected transcripts, never extract worker paths or persist message content. */
export async function collectedUsage(archive: string, since: number) {
	const options = { timeout: 10_000, maxBuffer: 16 * 1024 * 1024, encoding: "utf8" } as const;
	try {
		const list = await run("tar", ["-tzf", archive], options);
		const files = list.stdout.split("\n").filter(s => /^sessions\/(?:[\w.-]+\/)*[\w.-]+\.jsonl$/.test(s));
		if (!files.length || files.length > 128) return empty;
		const rows = await run("tar", ["-xOzf", archive, ...files], options);
		return observations(rows.stdout, since);
	} catch (error) {
		if (error instanceof SyntaxError || (isRecord(error) && "code" in error)) return empty;
		throw error;
	}
}

function readUsage(dir: string): Observation {
	const raw: unknown = readJson(join(dir, "result", "usage.json"), null);
	const models = (refs: unknown): refs is string[] => Array.isArray(refs) && refs.every(ref =>
		typeof ref === "string" && ref.split("/").length === 2 && ref.split("/").every(modelPart));
	if (!isRecord(raw) || !models(raw.resolved) || !models(raw.served)) return empty;
	const reportedUsd = raw.costSource === "session.usage.cost.total" && amount(raw.reportedUsd) ? raw.reportedUsd : null;
	return {
		resolved: raw.resolved, served: raw.served, tokens: amount(raw.tokens) ? raw.tokens : null, reportedUsd,
		costSource: reportedUsd === null ? "unknown" : "session.usage.cost.total",
	};
}

function readAttempt(dir: string, jobId: string, cwd: string) {
	const job: unknown = readJson(join(dir, "job.json"), null);
	if (!isRecord(job) || job.cwd !== cwd || job.jobId !== jobId || !amount(job.assignedAt) || typeof job.taskId !== "string") return;
	const end: unknown = readJson(join(dir, "result", "handoff.json"), null);
	const usage = readUsage(dir);
	const decision: unknown = readJson(join(dir, "delivery.json"), null);
	const collected = isRecord(end) && end.id === jobId && end.cwd === job.remoteDir && end.state === "ended" && Number.isInteger(end.exitCode);
	const bound = collected && end.exitCode === 0 && typeof job.checkDigest === "string" && typeof job.input === "string" &&
		isRecord(decision) && decision.jobId === jobId &&
		decision.taskId === job.taskId && decision.head === job.head && decision.input === job.input &&
		decision.verifier === job.checkDigest && typeof end.result === "string" && decision.result === end.result;
	const accepted = bound && (decision.state === "accepted" || decision.state === "reopened") &&
		decision.checkExit === 0 && decision.passed === true && amount(decision.acceptedAt) && decision.acceptedAt >= job.assignedAt;
	const state = !collected ? "unconfirmed" : end.exitCode !== 0 ? "failed"
		: bound && typeof decision.state === "string" && (accepted || ["verified", "rejected", "inconclusive", "stale"].includes(decision.state))
			? decision.state : "collected";
	return {
		jobId, taskId: job.taskId, assignedAt: job.assignedAt, state, requested: typeof job.requested === "string" ? job.requested : null,
		...usage,
		acceptedAt: accepted && amount(decision.acceptedAt) ? decision.acceptedAt : null,
		reopenedAt: accepted && amount(decision.reopenedAt) ? decision.reopenedAt : null,
		corrections: accepted && amount(decision.corrections) ? decision.corrections : null,
		leadRewrite: accepted && typeof decision.leadRewrite === "boolean" ? decision.leadRewrite : null,
	};
}

type Attempt = NonNullable<ReturnType<typeof readAttempt>>;
const week = 7 * 86_400_000;

function summary(rows: readonly Attempt[], now: number) {
	const tasks = new Map<string, Attempt[]>();
	let unknownCostAttempts = 0, unknownTokenAttempts = 0, tokens = 0, reportedUsd = 0;
	for (const row of rows) {
		const group = tasks.get(row.taskId) ?? [];
		group.push(row);
		tasks.set(row.taskId, group);
		if (amount(row.reportedUsd)) reportedUsd += row.reportedUsd;
		else unknownCostAttempts++;
		if (amount(row.tokens)) tokens += row.tokens;
		else unknownTokenAttempts++;
	}
	const times: number[] = [];
	let firstPass = 0, mature = 0, reopened = 0, regressed = 0, open = 0;
	let leadRewrites = 0, corrections = 0, unreported = 0;
	for (const attempts of tasks.values()) {
		const first = attempts[0];
		const decisions = attempts.filter(a => a.acceptedAt !== null)
			.sort((a, b) => (a.acceptedAt ?? 0) - (b.acceptedAt ?? 0));
		const success = decisions[0];
		const latest = decisions.at(-1);
		if (!latest || latest.reopenedAt !== null) open++;
		if (!first || !success || success.acceptedAt === null) continue;
		times.push(success.acceptedAt - first.assignedAt);
		if (success === first) firstPass++;
		if (decisions.some(a => a.leadRewrite === null || a.corrections === null)) unreported++;
		if (decisions.some(a => a.leadRewrite)) leadRewrites++;
		for (const decision of decisions) corrections += decision.corrections ?? 0;
		if (success.reopenedAt !== null) reopened++;
		if (now - success.acceptedAt >= week) {
			mature++;
			if (success.reopenedAt !== null && success.reopenedAt - success.acceptedAt <= week) regressed++;
		}
	}
	times.sort((a, b) => a - b);
	const accepted = times.length;
	const low = times[Math.floor((accepted - 1) / 2)], high = times[Math.floor(accepted / 2)];
	return {
		assigned: tasks.size, attempts: rows.length, accepted, firstPass, open, reopened, immature: accepted - mature,
		acceptanceRate: tasks.size ? accepted / tasks.size : null, firstPassRate: tasks.size ? firstPass / tasks.size : null,
		reopenRate: mature ? regressed / mature : null, corrections, leadRewrites, unreported,
		leadRewriteRate: accepted && !unreported ? leadRewrites / accepted : null,
		correctionsPerTask: tasks.size && !unreported && !open ? corrections / tasks.size : null,
		medianMs: low !== undefined && high !== undefined ? (low + high) / 2 : null, p95Ms: times[Math.ceil(accepted * 0.95) - 1] ?? null,
		unknownTokenAttempts, unknownCostAttempts,
		tokensPerAcceptance: accepted && !unknownTokenAttempts ? tokens / accepted : null,
		reportedUsdPerAcceptance: accepted && !unknownCostAttempts ? reportedUsd / accepted : null,
	};
}

export function deliveryReport(dataDir: string, repo: string, now = Date.now()) {
	const root = join(dataDir, "runner", "jobs");
	const cwd = resolve(repo);
	const attempts: Attempt[] = [];
	if (existsSync(root)) for (const dir of readdirSync(root, { withFileTypes: true })) {
		if (!dir.isDirectory() || !/^[0-9a-f-]{36}$/.test(dir.name)) continue;
		const row = readAttempt(join(root, dir.name), dir.name, cwd);
		if (row) attempts.push(row);
	}
	attempts.sort((a, b) => a.assignedAt - b.assignedAt || a.jobId.localeCompare(b.jobId));
	return { summary: summary(attempts, now), attempts };
}
