import { createReadStream, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, posix } from "node:path";
import { createInterface } from "node:readline";
import { isRecord } from "../../shared/data.js";
import { extensionPackageRoot, resolveAgentDir } from "../../shared/paths.js";
import { toolFailed } from "../dashboard/log.js";
import { shellParts } from "../harness/shell-words.js";
import { visibleText } from "../tx/context.js";
import { SKILL_BLOCK } from "../tx/skills.js";
import { findSkillDirs, parseFrontmatter } from "./skill-discovery.js";
import { SkillManager } from "./skills.js";
/** Evidence classes are never added together: each one proves something different about a skill. */
export const CLASSES = ["recommendedModel", "recommendedRules", "recommendedExplicit", "recommendedUnknown", "direct", "autoPick", "autoRead", "unknownOrigin", "delegated", "executed"];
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
function completedCommands(source) {
    const command = source.trim();
    if (/[;|\r\n`$()<>&]/.test(command.replaceAll("&&", "")) || command.endsWith("&&"))
        return [];
    const commands = [];
    for (const part of shellParts(command)) {
        if (typeof part === "string" || part.inner.length)
            return [];
        const words = part.words.map(word => slashed(word.text));
        if (/^(?:exit|exec|return|break|continue|throw|!)$/i.test(words[0] ?? ""))
            break;
        commands.push(words);
    }
    return commands;
}
const slashed = (path) => path.replaceAll("\\", "/");
const windowsPath = /^(?:[a-z]:\/|\/\/)/i;
const loggedPath = (path) => {
    const value = slashed(path);
    return windowsPath.test(value) ? value.toLowerCase() : value;
};
const skillRoot = (path) => posix.normalize(`${loggedPath(path)}/`);
function skillReads(path) {
    const value = loggedPath(path);
    return (windowsPath.test(value) ? value.replace(/\/skill\.md$/, "/SKILL.md") : value).matchAll(SKILL_MD);
}
function incomplete(result) {
    return toolFailed(result) || (isRecord(result.details) && result.details.background === true);
}
function sessionFiles(directories, missing) {
    const files = new Set();
    const walk = (dir) => {
        let entries;
        try {
            entries = readdirSync(dir, { withFileTypes: true });
        }
        catch {
            missing.unreadableDirectories++;
            return;
        }
        for (const entry of entries) {
            const full = join(dir, entry.name);
            if (entry.isDirectory())
                walk(full);
            else if (entry.isFile() && entry.name.endsWith(".jsonl"))
                files.add(full);
        }
    };
    for (const dir of directories)
        walk(dir);
    return [...files].sort();
}
/** Skill blocks the engine expanded at the start of a user message, and whatever followed them. */
function expansions(text) {
    const names = [];
    let at = 0;
    for (const pattern of [SKILL_BLOCK, LEGACY_BLOCK]) {
        pattern.lastIndex = at;
        for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
            names.push(match[1]);
            at = pattern.lastIndex;
        }
    }
    return { names, rest: text.slice(at) };
}
function txTag(rest) {
    const at = rest.lastIndexOf("<tx-mode ");
    const match = at < 0 ? null : TX_TAG.exec(rest.slice(at));
    if (!match)
        return;
    return { route: match[1] === "no skill" ? [] : match[1].split("+"), via: /\svia="(model|rules|explicit)"/.exec(match[2])?.[1] };
}
function loadedSkills(args) {
    if (!isRecord(args))
        return [];
    const names = (value) => Array.isArray(value) ? [...new Set(value.filter((v) => typeof v === "string"))] : [];
    if (!Array.isArray(args.tasks) || !args.tasks.length)
        return names(args.load_skills);
    return args.tasks.flatMap(item => names(isRecord(item) && item.load_skills !== undefined ? item.load_skills : args.load_skills));
}
export async function collectSkillUsage(options) {
    const { since, until } = options;
    const bundled = new Set(options.bundled);
    const roots = options.roots.filter(Boolean).map(skillRoot);
    const installedPath = (root) => {
        const path = skillRoot(root);
        return roots.some(known => path.startsWith(known)) || INSTALLED_LAYOUT.test(path);
    };
    const missing = { unreadableFiles: 0, unreadableDirectories: 0, badLines: 0, recordsWithoutTimestamp: 0, filesOutsideWindow: 0, duplicateRecords: 0, nestedCallsWithoutArguments: 0, callsWithoutResult: 0 };
    const scanned = { files: 0, sessions: 0, childSessions: 0, userMessages: 0 };
    const counts = new Map();
    const seen = new Set();
    for (const file of sessionFiles(options.directories, missing)) {
        let child = slashed(file).includes("/senpi-task/children/");
        let inWindow = false, spoke = false;
        const invoked = new Set();
        const pending = new Map();
        const count = (skill, kind) => {
            const key = bundled.has(skill) ? skill : "other";
            let row = counts.get(key);
            if (!row)
                counts.set(key, row = Object.fromEntries(CLASSES.map(c => [c, { calls: 0, sessions: new Set() }])));
            row[kind].calls++;
            row[kind].sessions.add(file);
        };
        const read = (root, skill, counted) => {
            if (!installedPath(root) || invoked.has(skill))
                return;
            invoked.add(skill);
            if (counted)
                count(skill, "autoRead");
        };
        const toolUse = ({ name, args, failed }, counted) => {
            if (failed)
                return;
            const input = isRecord(args) ? args : {};
            if (TASK_TOOL.test(name)) {
                if (counted)
                    for (const skill of loadedSkills(input))
                        count(skill, "delegated");
                return;
            }
            const path = input.path ?? input.file_path;
            if (READ_TOOL.test(name) && typeof path === "string") {
                for (const match of skillReads(path))
                    read(match[1], match[2], counted);
                return;
            }
            if (input.run_in_background === true)
                return;
            const shell = SHELL_TOOL.test(name) && typeof input.command === "string" ? input.command
                : EVAL_TOOL.test(name) && typeof input.code === "string" ? BUN_SHELL.exec(input.code)?.[1] : undefined;
            if (!shell)
                return;
            for (const [command, ...words] of completedCommands(shell)) {
                if (!command || /^[A-Za-z_]\w*=/.test(command))
                    continue;
                if (SHELL_READ.test(command) || (name.endsWith("powershell") && POWERSHELL_READ.test(command))) {
                    for (const arg of words)
                        for (const match of skillReads(arg))
                            read(match[1], match[2], counted);
                    continue;
                }
                const run = (command === "bun" || command === "deno") && words[0] === "run";
                const script = INTERPRETER.test(command) ? words[run ? 1 : 0] : command;
                const match = script && !script.startsWith("-") && SCRIPT_RUN.exec(posix.normalize(loggedPath(script)));
                if (counted && match && installedPath(match[1]))
                    count(match[2], "executed");
            }
        };
        const userMessage = (entry, text, counted) => {
            if (!spoke && CHILD_PROMPT.test(text))
                child = true;
            const { names, rest } = expansions(text);
            const inline = new Set(Array.from(rest.matchAll(INLINE), match => match[1]));
            for (const name of [...names, ...inline])
                invoked.add(name);
            const typedByUser = !child && (!entry.inputSource || entry.inputSource === "interactive" || entry.inputSource === "rpc");
            if (!counted)
                return;
            if (child || typedByUser)
                spoke = true;
            if (!typedByUser)
                return;
            scanned.userMessages++;
            const tag = txTag(rest);
            const recommended = tag?.via === "model" ? "recommendedModel" : tag?.via === "rules" ? "recommendedRules" : tag?.via === "explicit" ? "recommendedExplicit" : "recommendedUnknown";
            for (const name of new Set(tag?.route))
                count(name, recommended);
            for (const name of new Set([...names, ...inline])) {
                if (inline.has(name) || !tag || tag.via === "explicit")
                    count(name, "direct");
                else if (!tag.via)
                    count(name, "unknownOrigin");
                else
                    count(name, tag.route.includes(name) ? "autoPick" : "direct");
            }
        };
        const record = (line) => {
            let entry;
            try {
                entry = JSON.parse(line);
            }
            catch {
                entry = undefined;
            }
            if (!isRecord(entry)) {
                missing.badLines++;
                return;
            }
            const at = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : entry.timestamp;
            if (typeof at !== "number" || !Number.isFinite(at)) {
                missing.recordsWithoutTimestamp++;
                return;
            }
            const id = typeof entry.id === "string" ? `${entry.id} ${at}` : undefined;
            const duplicate = id !== undefined && seen.has(id);
            if (id !== undefined)
                seen.add(id);
            const within = at >= since.getTime() && at < until.getTime();
            if (within)
                inWindow = true;
            if (within && duplicate)
                missing.duplicateRecords++;
            const counted = within && !duplicate;
            const message = entry.type === "message" && isRecord(entry.message) ? entry.message : undefined;
            if (!message)
                return;
            if (message.role === "user")
                userMessage(entry, visibleText(message.content), counted);
            else if (message.role === "assistant" && !duplicate && Array.isArray(message.content)) {
                for (const part of message.content) {
                    if (isRecord(part) && part.type === "toolCall" && typeof part.id === "string" && typeof part.name === "string")
                        pending.set(part.id, { name: part.name, args: part.arguments, failed: false, counted });
                }
            }
            else if (message.role === "toolResult") {
                const call = typeof message.toolCallId === "string" ? pending.get(message.toolCallId) : undefined;
                if (call) {
                    pending.delete(message.toolCallId);
                    toolUse({ ...call, failed: incomplete(message) }, call.counted);
                }
                const nested = isRecord(message.nestedCalls) && Array.isArray(message.nestedCalls.calls) ? message.nestedCalls.calls : [];
                for (const inner of nested) {
                    if (!isRecord(inner) || typeof inner.name !== "string")
                        continue;
                    if (inner.arguments === undefined && counted)
                        missing.nestedCallsWithoutArguments++;
                    toolUse({ name: inner.name, args: inner.arguments, failed: inner.status !== "ok" || incomplete(inner) }, counted);
                }
                const events = !incomplete(message) && isRecord(message.details) && Array.isArray(message.details.statusEvents) ? message.details.statusEvents : []; // slop-ok: the engine records the eval kernel's read() only here, not as a tool call
                for (const event of events)
                    if (isRecord(event) && event.op === "read")
                        toolUse({ name: "read", args: event, failed: false }, counted);
            }
        };
        try {
            for await (const line of createInterface({ input: createReadStream(file, "utf8"), crlfDelay: Number.POSITIVE_INFINITY }))
                if (line.trim())
                    record(line);
        }
        catch {
            missing.unreadableFiles++;
            continue;
        }
        scanned.files++;
        missing.callsWithoutResult += [...pending.values()].filter(call => call.counted).length;
        if (!inWindow)
            missing.filesOutsideWindow++;
        else if (spoke)
            scanned[child ? "childSessions" : "sessions"]++;
    }
    const row = (name) => Object.fromEntries(CLASSES.map(c => {
        const found = counts.get(name)?.[c];
        return [c, { calls: found?.calls ?? 0, sessions: found?.sessions.size ?? 0 }];
    }));
    const lastDay = new Date(until.getTime() - 1);
    return {
        window: { since: day(since), until: day(lastDay) },
        scanned,
        missing,
        skills: [...bundled].sort().map(name => ({ name, installed: options.installed.has(name), ...row(name) })),
        other: row("other"),
    };
}
function day(date) {
    const pad = (n) => String(n).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
/** Local midnight of `YYYY-MM-DD`, or undefined when that is no calendar day. */
function localDay(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!match)
        return;
    const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    return day(date) === value ? date : undefined;
}
const COLUMNS = [
    ["recommendedModel", "rec:model"], ["recommendedRules", "rec:rules"], ["recommendedExplicit", "rec:explicit"], ["recommendedUnknown", "rec:?"],
    ["direct", "direct"], ["autoPick", "auto:pick"], ["autoRead", "auto:read"], ["unknownOrigin", "unknown"], ["delegated", "delegated"], ["executed", "executed"],
];
export function renderSkillUsage(usage) {
    const { window, scanned, missing } = usage;
    const cell = (count) => count.calls ? `${count.calls}/${count.sessions}` : "-";
    const rows = [...usage.skills, { name: "other", installed: undefined, ...usage.other }];
    const table = [["skill", "installed", ...COLUMNS.map(([, title]) => title)], ...rows.map(row => [row.name, row.installed === undefined ? "" : row.installed ? "yes" : "no", ...COLUMNS.map(([key]) => cell(row[key]))])];
    const widths = table[0].map((_, i) => Math.max(...table.map(cells => cells[i].length)));
    return [
        `Skill usage ${window.since}..${window.until} (local days). Cells are calls/sessions; classes are not additive.`,
        `Scanned ${scanned.files} files: ${scanned.sessions} sessions and ${scanned.childSessions} child sessions with a message in the window, ${scanned.userMessages} user messages.`,
        `Missing data: ${Object.entries(missing).map(([name, n]) => `${name}=${n}`).join(", ")}.`,
        "Not covered: other machines and runners, deleted sessions, sessions outside the scanned directories, skills a script or program read on its own.",
        "installed is a snapshot of the skill roots now.",
        "",
        ...table.map(cells => cells.map((text, i) => text.padEnd(widths[i])).join("  ").trimEnd()),
    ];
}
const USAGE = "agent-mods skills usage [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--sessions DIR]... [--json]";
/** Read-only. Prints bundled skill names, counts and dates, never session content, ids or paths. */
export async function skillUsageCommand(argv, now = new Date(), agentDir = resolveAgentDir(), packageRoot = extensionPackageRoot()) {
    const directories = [];
    let since, until, json = false;
    for (let i = 0; i < argv.length; i++) {
        const flag = argv[i], value = argv[i + 1];
        if (flag === "--json") {
            json = true;
            continue;
        }
        const date = value === undefined ? undefined : localDay(value);
        if (flag === "--sessions" && value !== undefined && !value.startsWith("--"))
            directories.push(value);
        else if (flag === "--since" && date)
            since = date;
        else if (flag === "--until" && date)
            until = date;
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
