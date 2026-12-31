#!/usr/bin/env node
import { homedir } from "node:os";
import { resolve } from "node:path";
const views = ["runner", "usage", "activity", "dashboard", "timer", "herdr", "web"];
delete process.env.BUN_BE_BUN; // slop-ok: Bun's own flag, set by scriptCommand; an `omo` that inherited it would run as Bun
if (process.argv[2] === "--version" || process.argv[2] === "-v" || process.argv[2] === "version") {
    const { packageVersion } = await import("../src/modules/status.js");
    process.stdout.write(`agent-mods ${packageVersion()}\n`);
}
else if (process.argv[2] === "status") {
    const { statusCommand } = await import("../src/modules/status.js");
    process.exitCode = await statusCommand(process.argv.slice(3));
}
else if (process.argv[2] === "doctor") {
    const { doctorCommand } = await import("../src/modules/doctor.js");
    process.exitCode = await doctorCommand(process.argv.slice(3));
}
else if (process.argv[2] === "graph") {
    const { graphCommand } = await import("../src/modules/harness/graph.js");
    process.exitCode = await graphCommand(process.argv.slice(3));
}
else if (process.argv[2] === "skills") {
    const { skillsCommand } = await import("../src/modules/manager/skill-health.js");
    process.exitCode = skillsCommand(process.argv.slice(3));
}
else if (process.argv[2] === "repair") {
    const { repairCommand } = await import("../src/modules/repair/index.js");
    process.exitCode = await repairCommand(process.argv.slice(3));
}
else if (process.argv[2] === "hotfix") {
    const [{ hotfixCommand }, { locateRepairEngine }, { installedStandaloneOmo, resolveAgentDir }] = await Promise.all([import("../src/modules/repair/hotfix.js"), import("../src/modules/repair/engine.js"), import("../src/shared/paths.js")]);
    process.exitCode = await hotfixCommand(process.argv.slice(3), () => locateRepairEngine(), resolveAgentDir(), installedStandaloneOmo());
}
else if (process.argv[2] === "upgrade") {
    const { upgradeCommand } = await import("../src/modules/repair/upgrade.js");
    process.exitCode = await upgradeCommand(process.argv.slice(3));
}
else if (process.argv[2] === "update") {
    const { updateCommand } = await import("../src/modules/update-cli.js");
    process.exitCode = await updateCommand(process.argv.slice(3));
}
else if (process.argv[2] === "setup") {
    const { setupCommand } = await import("../src/modules/setup.js");
    process.exitCode = await setupCommand(process.argv.slice(3));
}
else if (process.argv[2] === "export-setup" || process.argv[2] === "import-setup") {
    process.exitCode = await setupBundleCommand(process.argv[2], process.argv.slice(3));
}
else if (process.argv[2] === "aside-mcp") {
    const { serveAsideMcp } = await import("../src/modules/aside/mcp.js");
    await serveAsideMcp();
}
else if (process.argv[2] === "slack" || process.argv[2] === "discord") {
    const service = process.argv[2];
    const { messagingCommand } = await import("../src/modules/messaging/index.js");
    process.exitCode = await messagingCommand(service, process.argv.slice(3));
}
else if (process.argv[2] === "runner" && process.argv[3] !== "switch") {
    const { runnerCommand } = await import("../src/modules/runner/cli.js");
    process.exitCode = await runnerCommand(process.argv.slice(3));
}
else if (process.argv[2] === "sync") {
    const { syncCommand } = await import("../src/modules/sync/cli.js");
    process.exitCode = await syncCommand(process.argv.slice(3));
}
else if (process.argv[2] === "session") {
    const { sessionCommand } = await import("../src/modules/dashboard/session-cli.js");
    process.exitCode = await sessionCommand(process.argv.slice(3));
}
else if (process.argv[2] === "proxy") {
    const { proxyCommand } = await import("../src/modules/proxy/cli.js");
    process.exitCode = await proxyCommand(process.argv.slice(3));
}
else if (process.argv[2] === "herdr" && process.argv[3] === "link-handler") {
    const { linkHandlerCommand } = await import("../src/modules/herdr/link-handler.js");
    process.exitCode = await linkHandlerCommand(process.argv.slice(4));
}
else if (process.argv[2] === "usage" && ["pin", "auto", "pins"].includes(process.argv[3] ?? "")) {
    const { accountRoutingCommand } = await import("../src/modules/usage/account-routing.js");
    process.exitCode = await accountRoutingCommand(process.argv.slice(3));
}
else {
    process.exitCode = await dashboardMain();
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
    const requested = process.argv[2];
    const view = views.find((name) => name === requested);
    if (!view) {
        printHelp();
        return requested === undefined || requested === "help" || requested === "--help" ? 0 : 1;
    }
    const { runView } = await import("./views.js");
    return runView(view, process.argv.slice(2), printHelp);
}
function printHelp() {
    process.stdout.write(`agent-mods - add-ons for OmO

  agent-mods --version                                    Print this extension's version
  agent-mods status [--json] [--offline]                  Version, OmO registration, update check, installed OmO and its repair state; exit 1 if something needs attention
  agent-mods doctor [--json] [--engine-root PATH]         Read-only registration, repair and engine-contract diagnostics, including unreviewed builds
  agent-mods graph [--json] [FILE ...]                    Working-tree dependencies, tests, directory boundaries and formal coverage
  agent-mods skills health [--json]                       Read-only skill check: active vs shadowed copies and routing references to skills that are not installed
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
