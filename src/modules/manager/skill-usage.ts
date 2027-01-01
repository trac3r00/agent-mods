import { createReadStream, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, posix } from "node:path";
import { createInterface } from "node:readline";
import { isRecord } from "../../shared/data.ts";
import { extensionPackageRoot, resolveAgentDir } from "../../shared/paths.ts";
import { toolFailed } from "../dashboard/log.ts";
import { shellParts } from "../harness/shell-words.ts";
import { visibleText } from "../tx/context.ts";
import { SKILL_BLOCK } from "../tx/skills.ts";
import { findSkillDirs, parseFrontmatter } from "./skill-discovery.ts";
import { SkillManager } from "./skills.ts";

/** Evidence classes are never added together: each one proves something different about a skill. */
export const CLASSES = ["recommendedModel", "recommendedRules", "recommendedExplicit", "recommendedUnknown", "direct", "autoPick", "autoRead", "unknownOrigin", "delegated", "executed"] as const;
export type EvidenceClass = (typeof CLASSES)[number];
export interface Count { calls: number; sessions: number }
export type SkillCounts = Record<EvidenceClass, Count>;

export interface SkillUsage {
	window: { since: string; until: string };
	scanned: { files: number; sessions: number; childSessions: number; userMessages: number };
	missing: {
		unreadableFiles: number;
		unreadableDirectories: number;
		badLines: number;
		recordsWithoutTimestamp: number;
		filesOutsideWindow: number;
		duplicateRecords: number;
		nestedCallsWithoutArguments: number;
		callsWithoutResult: number;
	};
	/** Bundled skills only; `installed` is what the skill roots hold now, not what they held during the window. */
	skills: Array<{ name: string; installed: boolean } & SkillCounts>;
	/** Every non-bundled name, collapsed so no private skill name leaves the machine. */
	other: SkillCounts;
}

export interface UsageOptions {
	readonly directories: readonly string[];
	readonly since: Date;
	/** Exclusive. */
	readonly until: Date;
	readonly bundled: readonly string[];
	readonly installed: ReadonlySet<string>;
	/** Current skill roots, besides the well-known installed layouts. A repository checkout is never one. */
	readonly roots: readonly string[];
}

interface Call { name: string; args: unknown; failed: boolean }

const CHILD_PROMPT = /You are running as an omo senpi-task child/;
const LEGACY_BLOCK = /<skill name="([\w:-]+)"[^>\n]*>\n[\s\S]*?\n<\/skill>(?:\n\n|$)/y;
const TX_TAG = /^<tx-mode tier="(?:quick|standard|heavy)" route="([^"\n]*)"([^>\n]*)>\n[\s\S]*\n<\/tx-mode>(?:\s*<\/user-request>)?\s*$/;
const INLINE = /\[skill: ([\w:-]+)\]/g;
const SHELL_TOOL = /(?:^|_)(?:bash|powershell)$/;
const READ_TOOL = /(?:^|_)read$/;
const TASK_TOOL = /(?:^|_)task$/;
const EVAL_TOOL = /(?:^|_)eval$/;
const BUN_SHELL = /^\s*await\s+Bun\.\$\s*`([^`]+)`(?:\.(?:text|json|quiet)\(\))?\s*;?\s*(?:\/\/[^\r\n]*)?$/;
/** Layouts a skill is installed into, on any machine: a home folder's roots and an installed package. */
const INSTALLED_LAYOUT = /^(?:~|\/root|\/(?:home|Users)\/[^/]+|[a-z]:\/users\/[^/]+)\/(?:\.agents|\.omo\/agent|\.omo\/mods\/[^/]+)\/skills\/|\/node_modules\/(?:agent-mods|omo-mods|omo-ai\/plugin)\/skills(?:-conditional)?\//;
const SKILL_MD = /([^\s"'`;|&<>()=]*)\/([\w-]+)\/SKILL\.md(?![\w.])/g;
const SHELL_READ = /^(?:cat|sed|head|tail|less|bat|awk|nl)$/;
const POWERSHELL_READ = /^(?:(?:Microsoft\.PowerShell\.Management\/)?Get-Content|gc|type|cat)$/i;
const INTERPRETER = /^(?:node|bun|deno|python3?|sh|bash|zsh|pwsh)$/;
const SCRIPT_RUN = /^(.+)\/([\w-]+)\/scripts\/[^/].*$/;

function completedCommands(source: string): string[][] {
	const command = source.trim();
	if (/[;|\r\n`$()<>&]/.test(command.replaceAll("&&", "")) || command.endsWith("&&")) return [];
	const commands: string[][] = [];
	for (const part of shellParts(command)) {
		if (typeof part === "string" || part.inner.length) return [];
		const words = part.words.map(word => slashed(word.text));
		if (/^(?:exit|exec|return|break|continue|throw|!)$/i.test(words[0] ?? "")) break;
		commands.push(words);
	}
	return commands;
}

const slashed = (path: string): string => path.replaceAll("\\", "/");
const windowsPath = /^(?:[a-z]:\/|\/\/)/i;
const loggedPath = (path: string): string => {
	const value = slashed(path);
	return windowsPath.test(value) ? value.toLowerCase() : value;
};
const skillRoot = (path: string): string => posix.normalize(`${loggedPath(path)}/`);
function skillReads(path: string): IterableIterator<RegExpMatchArray> {
	const value = loggedPath(path);
	return (windowsPath.test(value) ? value.replace(/\/skill\.md$/, "/SKILL.md") : value).matchAll(SKILL_MD);
}

function incomplete(result: Record<string, unknown>): boolean {
	return toolFailed(result) || (isRecord(result.details) && result.details.background === true);
}

function sessionFiles(directories: readonly string[], missing: SkillUsage["missing"]): string[] {
	const files = new Set<string>();
	const walk = (dir: string): void => {
		let entries;
		try {
			entries = readdirSync(dir, { withFileTypes: true });
		} catch {
			missing.unreadableDirectories++;
			return;
		}
		for (const entry of entries) {
			const full = join(dir, entry.name);
			if (entry.isDirectory()) walk(full);
			else if (entry.isFile() && entry.name.endsWith(".jsonl")) files.add(full);
		}
	};
	for (const dir of directories) walk(dir);
	return [...files].sort();
}

/** Skill blocks the engine expanded at the start of a user message, and whatever followed them. */
function expansions(text: string): { names: string[]; rest: string } {
	const names: string[] = [];
	let at = 0;
	for (const pattern of [SKILL_BLOCK, LEGACY_BLOCK]) {
		pattern.lastIndex = at;
		for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
			names.push(match[1]!);
			at = pattern.lastIndex;
		}
	}
	return { names, rest: text.slice(at) };
}

function txTag(rest: string): { route: string[]; via: string | undefined } | undefined {
	const at = rest.lastIndexOf("<tx-mode ");
	const match = at < 0 ? null : TX_TAG.exec(rest.slice(at));
	if (!match) return;
	return { route: match[1] === "no skill" ? [] : match[1]!.split("+"), via: /\svia="(model|rules|explicit)"/.exec(match[2]!)?.[1] };
}

function loadedSkills(args: unknown): string[] {
	if (!isRecord(args)) return [];
	const names = (value: unknown): string[] => Array.isArray(value) ? [...new Set(value.filter((v): v is string => typeof v === "string"))] : [];
	if (!Array.isArray(args.tasks) || !args.tasks.length) return names(args.load_skills);
	return args.tasks.flatMap(item => names(isRecord(item) && item.load_skills !== undefined ? item.load_skills : args.load_skills));
}

export async function collectSkillUsage(options: UsageOptions): Promise<SkillUsage> {
	const { since, until } = options;
	const bundled = new Set(options.bundled);
	const roots = options.roots.filter(Boolean).map(skillRoot);
	const installedPath = (root: string): boolean => {
		const path = skillRoot(root);
		return roots.some(known => path.startsWith(known)) || INSTALLED_LAYOUT.test(path);
	};
	const missing: SkillUsage["missing"] = { unreadableFiles: 0, unreadableDirectories: 0, badLines: 0, recordsWithoutTimestamp: 0, filesOutsideWindow: 0, duplicateRecords: 0, nestedCallsWithoutArguments: 0, callsWithoutResult: 0 };
	const scanned = { files: 0, sessions: 0, childSessions: 0, userMessages: 0 };
	const counts = new Map<string, Record<EvidenceClass, { calls: number; sessions: Set<string> }>>();
	const seen = new Set<string>();

	for (const file of sessionFiles(options.directories, missing)) {
		let child = slashed(file).includes("/senpi-task/children/");
		let inWindow = false, spoke = false;
		const invoked = new Set<string>();
		const pending = new Map<string, Call & { counted: boolean }>();
		const count = (skill: string, kind: EvidenceClass) => {
			const key = bundled.has(skill) ? skill : "other";
			let row = counts.get(key);
			if (!row) counts.set(key, row = Object.fromEntries(CLASSES.map(c => [c, { calls: 0, sessions: new Set<string>() }])) as NonNullable<typeof row>);
			row[kind].calls++;
			row[kind].sessions.add(file);
		};
		const read = (root: string, skill: string, counted: boolean) => {
			if (!installedPath(root) || invoked.has(skill)) return;
			invoked.add(skill);
			if (counted) count(skill, "autoRead");
		};
		const toolUse = ({ name, args, failed }: Call, counted: boolean) => {
			if (failed) return;
			const input = isRecord(args) ? args : {};
			if (TASK_TOOL.test(name)) {
				if (counted) for (const skill of loadedSkills(input)) count(skill, "delegated");
				return;
			}
			const path = input.path ?? input.file_path;
			if (READ_TOOL.test(name) && typeof path === "string") {
				for (const match of skillReads(path)) read(match[1]!, match[2]!, counted);
				return;
			}
			if (input.run_in_background === true) return;
			const shell = SHELL_TOOL.test(name) && typeof input.command === "string" ? input.command
				: EVAL_TOOL.test(name) && typeof input.code === "string" ? BUN_SHELL.exec(input.code)?.[1] : undefined;
			if (!shell) return;
			for (const [command, ...words] of completedCommands(shell)) {
				if (!command || /^[A-Za-z_]\w*=/.test(command)) continue;
				if (SHELL_READ.test(command) || (name.endsWith("powershell") && POWERSHELL_READ.test(command))) {
					for (const arg of words) for (const match of skillReads(arg)) read(match[1]!, match[2]!, counted);
					continue;
				}
				const run = (command === "bun" || command === "deno") && words[0] === "run";
				const script = INTERPRETER.test(command) ? words[run ? 1 : 0] : command;
				const match = script && !script.startsWith("-") && SCRIPT_RUN.exec(posix.normalize(loggedPath(script)));
				if (counted && match && installedPath(match[1]!)) count(match[2]!, "executed");
			}
		};
		const userMessage = (entry: Record<string, unknown>, text: string, counted: boolean) => {
			if (!spoke && CHILD_PROMPT.test(text)) child = true;
			const { names, rest } = expansions(text);
			const inline = new Set(Array.from(rest.matchAll(INLINE), match => match[1]!));
			for (const name of [...names, ...inline]) invoked.add(name);
			const typedByUser = !child && (!entry.inputSource || entry.inputSource === "interactive" || entry.inputSource === "rpc");
			if (!counted) return;
			if (child || typedByUser) spoke = true;
			if (!typedByUser) return;
			scanned.userMessages++;
			const tag = txTag(rest);
			const recommended = tag?.via === "model" ? "recommendedModel" : tag?.via === "rules" ? "recommendedRules" : tag?.via === "explicit" ? "recommendedExplicit" : "recommendedUnknown";
			for (const name of new Set(tag?.route)) count(name, recommended);
			for (const name of new Set([...names, ...inline])) {
				if (inline.has(name) || !tag || tag.via === "explicit") count(name, "direct");
				else if (!tag.via) count(name, "unknownOrigin");
				else count(name, tag.route.includes(name) ? "autoPick" : "direct");
			}
		};
		const record = (line: string) => {
			let entry: unknown;
			try { entry = JSON.parse(line); } catch { entry = undefined; }
			if (!isRecord(entry)) { missing.badLines++; return; }
			const at = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : entry.timestamp;
			if (typeof at !== "number" || !Number.isFinite(at)) { missing.recordsWithoutTimestamp++; return; }
			const id = typeof entry.id === "string" ? `${entry.id} ${at}` : undefined;
			const duplicate = id !== undefined && seen.has(id);
			if (id !== undefined) seen.add(id);
			const within = at >= since.getTime() && at < until.getTime();
			if (within) inWindow = true;
			if (within && duplicate) missing.duplicateRecords++;
			const counted = within && !duplicate;
			const message = entry.type === "message" && isRecord(entry.message) ? entry.message : undefined;
			if (!message) return;
			if (message.role === "user") userMessage(entry, visibleText(message.content), counted);
			else if (message.role === "assistant" && !duplicate && Array.isArray(message.content)) {
				for (const part of message.content) {
					if (isRecord(part) && part.type === "toolCall" && typeof part.id === "string" && typeof part.name === "string") pending.set(part.id, { name: part.name, args: part.arguments, failed: false, counted });
				}
			} else if (message.role === "toolResult") {
				const call = typeof message.toolCallId === "string" ? pending.get(message.toolCallId) : undefined;
				if (call) {
					pending.delete(message.toolCallId as string);
					toolUse({ ...call, failed: incomplete(message) }, call.counted);
				}
				const nested = isRecord(message.nestedCalls) && Array.isArray(message.nestedCalls.calls) ? message.nestedCalls.calls : [];
				for (const inner of nested) {
					if (!isRecord(inner) || typeof inner.name !== "string") continue;
					if (inner.arguments === undefined && counted) missing.nestedCallsWithoutArguments++;
					toolUse({ name: inner.name, args: inner.arguments, failed: inner.status !== "ok" || incomplete(inner) }, counted);
				}
				const events = !incomplete(message) && isRecord(message.details) && Array.isArray(message.details.statusEvents) ? message.details.statusEvents : []; // slop-ok: the engine records the eval kernel's read() only here, not as a tool call
				for (const event of events) if (isRecord(event) && event.op === "read") toolUse({ name: "read", args: event, failed: false }, counted);
			}
		};
		try {
			for await (const line of createInterface({ input: createReadStream(file, "utf8"), crlfDelay: Number.POSITIVE_INFINITY })) if (line.trim()) record(line);
		} catch {
			missing.unreadableFiles++;
			continue;
		}
		scanned.files++;
		missing.callsWithoutResult += [...pending.values()].filter(call => call.counted).length;
		if (!inWindow) missing.filesOutsideWindow++;
		else if (spoke) scanned[child ? "childSessions" : "sessions"]++;
	}

	const row = (name: string): SkillCounts => Object.fromEntries(CLASSES.map(c => {
		const found = counts.get(name)?.[c];
		return [c, { calls: found?.calls ?? 0, sessions: found?.sessions.size ?? 0 }];
	})) as SkillCounts;
	const lastDay = new Date(until.getTime() - 1);
	return {
		window: { since: day(since), until: day(lastDay) },
		scanned,
		missing,
		skills: [...bundled].sort().map(name => ({ name, installed: options.installed.has(name), ...row(name) })),
		other: row("other"),
	};
}

function day(date: Date): string {
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Local midnight of `YYYY-MM-DD`, or undefined when that is no calendar day. */
function localDay(value: string): Date | undefined {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
	if (!match) return;
	const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
	return day(date) === value ? date : undefined;
}

const COLUMNS: ReadonlyArray<readonly [EvidenceClass, string]> = [
	["recommendedModel", "rec:model"], ["recommendedRules", "rec:rules"], ["recommendedExplicit", "rec:explicit"], ["recommendedUnknown", "rec:?"],
	["direct", "direct"], ["autoPick", "auto:pick"], ["autoRead", "auto:read"], ["unknownOrigin", "unknown"], ["delegated", "delegated"], ["executed", "executed"],
];

export function renderSkillUsage(usage: SkillUsage): string[] {
	const { window, scanned, missing } = usage;
	const cell = (count: Count) => count.calls ? `${count.calls}/${count.sessions}` : "-";
	const rows = [...usage.skills, { name: "other", installed: undefined, ...usage.other }];
	const table = [["skill", "installed", ...COLUMNS.map(([, title]) => title)], ...rows.map(row => [row.name, row.installed === undefined ? "" : row.installed ? "yes" : "no", ...COLUMNS.map(([key]) => cell(row[key]))])];
	const widths = table[0]!.map((_, i) => Math.max(...table.map(cells => cells[i]!.length)));
	return [
		`Skill usage ${window.since}..${window.until} (local days). Cells are calls/sessions; classes are not additive.`,
		`Scanned ${scanned.files} files: ${scanned.sessions} sessions and ${scanned.childSessions} child sessions with a message in the window, ${scanned.userMessages} user messages.`,
		`Missing data: ${Object.entries(missing).map(([name, n]) => `${name}=${n}`).join(", ")}.`,
		"Not covered: other machines and runners, deleted sessions, sessions outside the scanned directories, skills a script or program read on its own.",
		"installed is a snapshot of the skill roots now.",
		"",
		...table.map(cells => cells.map((text, i) => text.padEnd(widths[i]!)).join("  ").trimEnd()),
	];
}

const USAGE = "agent-mods skills usage [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--sessions DIR]... [--json]";

/** Read-only. Prints bundled skill names, counts and dates, never session content, ids or paths. */
export async function skillUsageCommand(argv: readonly string[], now = new Date(), agentDir = resolveAgentDir(), packageRoot = extensionPackageRoot()): Promise<number> {
	const directories: string[] = [];
	let since: Date | undefined, until: Date | undefined, json = false;
	for (let i = 0; i < argv.length; i++) {
		const flag = argv[i], value = argv[i + 1];
		if (flag === "--json") { json = true; continue; }
		const date = value === undefined ? undefined : localDay(value);
		if (flag === "--sessions" && value !== undefined && !value.startsWith("--")) directories.push(value);
		else if (flag === "--since" && date) since = date;
		else if (flag === "--until" && date) until = date;
		else {
			process.stderr.write(`${USAGE}\n`);
			return 2;
		}
		i++;
	}
	const today = until ?? new Date(now.getFullYear(), now.getMonth(), now.getDate());
	if (since && since > today) {
		process.stderr.write(`${USAGE}\n`);
		return 2;
	}
	const bundled = findSkillDirs(join(packageRoot, "skills"), 1).map(dir => parseFrontmatter(readFileSync(join(dir, "SKILL.md"), "utf8")).name ?? basename(dir));
	const manager = new SkillManager(agentDir, process.cwd());
	const usage = await collectSkillUsage({
		directories: directories.length ? directories.map(dir => dir.startsWith("~/") ? join(homedir(), dir.slice(2)) : dir) : [join(agentDir, "sessions")],
		since: since ?? new Date(today.getFullYear(), today.getMonth(), today.getDate() - 29),
		until: new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1),
		bundled,
		installed: new Set(manager.list().filter(entry => entry.enabled && !entry.shadowedBy).map(entry => entry.name)),
		roots: manager.roots().filter(root => root.origin !== "project").map(root => root.path),
	});
	process.stdout.write(json ? `${JSON.stringify(usage, null, 2)}\n` : `${renderSkillUsage(usage).join("\n")}\n`);
	return usage.missing.unreadableDirectories ? 1 : 0;
}
