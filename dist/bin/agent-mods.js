#!/usr/bin/env node
var __rewriteRelativeImportExtension = (this && this.__rewriteRelativeImportExtension) || function (path, preserveJsx, extraExtensions, ignoreCase) {
    if (typeof path === "string" && /^\.\.?\//.test(path)) {
        if (extraExtensions) {
            for (var extension in extraExtensions) {
                var suffix = path.slice(-extension.length);
                if (suffix === extension || ignoreCase && suffix.toLowerCase() === extension.toLowerCase()) {
                    var output = extraExtensions[extension];
                    return output === extension ? path : path.slice(0, -extension.length) + output;
                }
            }
        }
        return path.replace(/\.(tsx)$|((?:\.d)?)((?:\.[^./]+?)?)\.([cm]?)ts$/i, function (m, tsx, d, ext, cm) {
            return tsx ? preserveJsx ? ".jsx" : ".js" : d && (!ext || !cm) ? m : (d + ext + "." + cm.toLowerCase() + "js");
        });
    }
    return path;
};
import { homedir } from "node:os";
import { join, resolve } from "node:path";
const views = ["runner", "usage", "activity", "dashboard", "timer", "herdr", "web"];
delete process.env.BUN_BE_BUN; // slop-ok: Bun's own flag, set by scriptCommand; an `omo` that inherited it would run as Bun
const [command = "help", ...args] = process.argv.slice(2);
const commands = new Map([
    ["status", async () => (await import("../src/modules/status.js")).statusCommand(args)],
    ["verify", async () => {
            const { extensionPackageRoot } = await import("../src/shared/paths.js");
            const { pathToFileURL } = await import("node:url");
            const { verifyChange } = await import(__rewriteRelativeImportExtension(pathToFileURL(join(extensionPackageRoot(), "bin/verify.mjs")).href));
            return verifyChange(args);
        }],
    ["doctor", async () => (await import("../src/modules/doctor.js")).doctorCommand(args)],
    ["graph", async () => (await import("../src/modules/harness/graph.js")).graphCommand(args)],
    ["skills", async () => args[0] === "usage"
            ? (await import("../src/modules/manager/skill-usage.js")).skillUsageCommand(args.slice(1))
            : (await import("../src/modules/manager/skill-health.js")).skillsCommand(args)],
    ["repair", async () => (await import("../src/modules/repair/index.js")).repairCommand(args)],
    ["upgrade", async () => (await import("../src/modules/repair/upgrade.js")).upgradeCommand(args)],
    ["update", async () => (await import("../src/modules/update-cli.js")).updateCommand(args)],
    ["setup", async () => (await import("../src/modules/setup.js")).setupCommand(args)],
    ["export-setup", () => setupBundleCommand("export-setup", args)],
    ["import-setup", () => setupBundleCommand("import-setup", args)],
    ["slack", async () => (await import("../src/modules/messaging/index.js")).messagingCommand("slack", args)],
    ["discord", async () => (await import("../src/modules/messaging/index.js")).messagingCommand("discord", args)],
    ["sync", async () => (await import("../src/modules/sync/cli.js")).syncCommand(args)],
    ["session", async () => (await import("../src/modules/dashboard/session-cli.js")).sessionCommand(args)],
    ["proxy", async () => (await import("../src/modules/proxy/cli.js")).proxyCommand(args)],
    ["runner", async () => args[0] === "switch" ? dashboardMain() : (await import("../src/modules/runner/cli.js")).runnerCommand(args)],
    ["herdr", async () => args[0] === "link-handler" ? (await import("../src/modules/herdr/link-handler.js")).linkHandlerCommand(args.slice(1)) : dashboardMain()],
    ["usage", async () => ["pin", "auto", "pins"].includes(args[0] ?? "") ? (await import("../src/modules/usage/account-routing.js")).accountRoutingCommand(args) : dashboardMain()],
    ["hotfix", async () => {
            const [{ hotfixCommand }, { locateRepairEngine }, { installedStandaloneOmo, resolveAgentDir }] = await Promise.all([
                import("../src/modules/repair/hotfix.js"), import("../src/modules/repair/engine.js"), import("../src/shared/paths.js"),
            ]);
            return hotfixCommand(args, () => locateRepairEngine(), resolveAgentDir(), installedStandaloneOmo());
        }],
]);
if (["--version", "-v", "version"].includes(command)) {
    const { packageVersion } = await import("../src/modules/status.js");
    process.stdout.write(`agent-mods ${packageVersion()}\n`);
}
else if (command === "aside-mcp") {
    const { serveAsideMcp } = await import("../src/modules/aside/mcp.js");
    await serveAsideMcp();
}
else {
    process.exitCode = await (commands.get(command) ?? dashboardMain)();
}
async function setupBundleCommand(command, args) {
    const { exportSetup, importSetup } = await import("../src/modules/console/bundle.js");
    const { resolveAgentDir } = await import("../src/shared/paths.js");
    const { writeFileSync } = await import("node:fs");
    const withCredentials = args.includes("--with-credentials");
    try {
        if (command === "export-setup") {
            const flag = args.indexOf("-o");
            const bundle = await exportSetup({ agentDir: resolveAgentDir(), home: homedir(), withCredentials });
            const target = resolve((flag >= 0 && args[flag + 1]) || bundle.filename);
            writeFileSync(target, bundle.data, { mode: withCredentials ? 0o600 : 0o644 });
            process.stdout.write(`${target}\n${bundle.files.map((file) => `  ${file}`).join("\n")}\n`);
            if (withCredentials)
                process.stdout.write("WARNING: this bundle contains your credentials (auth.json). Keep it private and delete it after use.\n");
            return 0;
        }
        const source = args.find((arg) => !arg.startsWith("-"));
        if (!source) {
            process.stdout.write("usage: agent-mods import-setup <FILE|DIR> [--dry-run] [--with-credentials]\n");
            return 1;
        }
        const dryRun = args.includes("--dry-run");
        const result = await importSetup(resolve(source), { agentDir: resolveAgentDir(), home: homedir(), dryRun, withCredentials });
        process.stdout.write(`${result.actions.map((line) => `  ${line}`).join("\n")}\n${result.applied ? "Applied." : "Dry run: nothing was written."}\n`);
        return 0;
    }
    catch (error) {
        process.stderr.write(`${command}: ${error instanceof Error ? error.message : String(error)}\n`);
        return 1;
    }
}
async function dashboardMain() {
    const view = views.find((name) => name === command);
    if (!view) {
        printHelp();
        return command === "help" || command === "--help" ? 0 : 1;
    }
    const { runView } = await import("./views.js");
    return runView(view, [view, ...args], printHelp);
}
function printHelp() {
    process.stdout.write(`agent-mods - add-ons for OmO

  agent-mods --version                                    Print this extension's version
  agent-mods status [--json] [--offline]                  Version, OmO registration, update check, installed OmO and its repair state; exit 1 if something needs attention
  agent-mods verify [--project DIR] [--runner PATH] [--json]  Check the change, run affected tests and request skill evidence
  agent-mods doctor [--json] [--engine-root PATH]         Read-only registration, repair and engine-contract diagnostics, including unreviewed builds
  agent-mods graph [--json] [FILE ...]                    Working-tree dependencies, tests, directory boundaries and formal coverage
  agent-mods skills health [--json]                       Read-only skill check: active vs shadowed copies and routing references to skills that are not installed
  agent-mods skills usage [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--sessions DIR]... [--json]  Read-only counts from session files: how each bundled skill was recommended, invoked, loaded, delegated and run (last 30 days)
  agent-mods doctor --fleet [--json]                      Compare OmO, agent-mods, hotfixes, PATH and Herdr reporters across every machine hc reaches
  agent-mods web [usage|skills|activity|setup]            Open the dashboard in your browser (chat needs a running OmO: /mods chat)
  agent-mods usage [status|json]                          Usage, quota and token stats from stored data
  agent-mods usage pin <provider> <name> | auto <provider>  Select a subscription account or resume automatic routing
  agent-mods usage pins --json                            Live subscription pins and account names (no secrets)
  agent-mods usage snapshot [--write path]                Versioned machine-readable snapshot; exit 0 ok, 3 stale, 4 all exhausted, 5 spend cap reached
  agent-mods activity [--watch]                           Background tasks and Herdr agents
  agent-mods dashboard agent --owner PANE               A subagent or background job's live tab view
  agent-mods timer [--watch]                              The running OmO timer
  agent-mods herdr doctor|recover|watch                   Check a Herdr window for a freeze, end a frozen one, or watch continuously
  agent-mods herdr install                                Install the OmO, Quota and Agents panels and the omo-main layout into Herdr.app
  agent-mods herdr link-handler install|uninstall|status   Register or remove the omo-open file handler
  agent-mods runner status|run|resume|push|pull|switch|setup  Heavy work on remote omo-runner hosts; switch = pane over every runner session (agent-mods runner help)
  agent-mods session send <omo://ref> [text|-] [--json]   Message the session a Session Ref names over its SSH/Herdr route (no OmO account relay); session resolve <ref> shows the route
  agent-mods sync preview|fetch|once|watch|status|apply-settings   Share selected OmO project context via a private hub (see docs/sync.md)
  agent-mods setup                                        Register this npm install with OmO (once, after npm i -g agent-mods)
  agent-mods update [--ref BRANCH|TAG]                     Update agent-mods through the public installer (not OmO itself)
  agent-mods export-setup [-o FILE] [--with-credentials]  Pack your models, roles, providers and skills into one .tar.gz for another machine (secrets redacted unless --with-credentials)
  agent-mods import-setup <FILE|DIR> [--dry-run] [--with-credentials]  Apply such a bundle: backs up what it changes, never overwrites your skills or providers
  agent-mods upgrade [version|latest|beta|installed|reviewed] [--no-wait|--force|--when-idle] [--allow-unreviewed]  Update OmO and apply reviewed repairs; explicit --allow-unreviewed permits stock OmO without repairs
  agent-mods repair status|apply|recover|revert [--engine-root PATH]   Offline runtime repairs (stop OmO first)
  agent-mods hotfix status [--json] [--engine-root PATH]    Inspect engine fixes and runtime copies without applying changes
  agent-mods hotfix apply|revert [--engine-root PATH]       Manage engine fixes; applied automatically at session start and after OmO updates
  agent-mods slack chats|unread|open [CHAT]|read|draft|send|clear|status-set|status-clear|dnd|login|logout|status [--json] Slack API + desktop control; sends/status/DND changes need approval
  agent-mods discord chats|read|draft|send|clear|login|logout|status [--json]   Discord: bot API, desktop app as fallback; sends only an approved draft
  agent-mods proxy start|stop|status --provider opencode-go [--port N]  OpenCode Go gateway with bounded pre-output retries
  agent-mods aside-mcp                                    Read-only MCP server Aside starts itself (set up with /aside mcp install)

Inside OmO: /mods, /usage, /skills, /activity. Live quota refresh and account routing run inside OmO.\n`);
}
