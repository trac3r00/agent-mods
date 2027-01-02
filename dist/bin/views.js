import { homedir } from "node:os";
import { join } from "node:path";
import { modelWindowLookup } from "../src/modules/usage/model-catalog.js";
import { controlRoom, watch } from "./pane.js";
const [{ Hub }, { collectActivity }, { renderActivity }, { activitySection }, { readTimer, renderTimer, timerPath }, { createManagers, managerSections }, { Ledger }, { renderDashboard }, { UsageStore }, { buildDashboard }, { inHerdrCore, ownPaneId }, { FreezeDetector, freezeSummary }, { doctorReport }, { handleFreeze, probeClients, readHerdrConfig, sampleProcess }, { Analytics }, { ExternalUsage }, { publicSnapshot }, { writeJsonAtomic }, { openInBrowser }, { extensionDataDir, resolveAgentDir }, { leaveWhenOwnerGone },] = await Promise.all([
    import("../src/hub/hub.js"), import("../src/modules/activity/collect.js"),
    import("../src/modules/activity/render.js"), import("../src/modules/activity/section.js"),
    import("../src/modules/control/timer.js"), import("../src/modules/manager/section.js"),
    import("../src/modules/usage/ledger.js"), import("../src/modules/usage/render.js"),
    import("../src/modules/usage/store.js"), import("../src/modules/usage/view.js"),
    import("../src/shared/herdr.js"),
    import("../src/modules/herdr/freeze.js"), import("../src/modules/herdr/index.js"),
    import("../src/modules/herdr/runtime.js"), import("../src/modules/usage/analytics.js"),
    import("../src/modules/usage/external.js"), import("../src/modules/usage/insights.js"),
    import("../src/shared/data.js"), import("../src/shared/open.js"), import("../src/shared/paths.js"),
    import("../src/modules/dashboard/teardown.js"),
]);
const color = {
    fg: (c, text) => {
        const codes = { accent: "38;5;141", success: "32", warning: "33", error: "31", muted: "90", dim: "2", borderMuted: "90" };
        const code = codes[c];
        return code && process.stdout.isTTY ? `\x1b[${code}m${text}\x1b[0m` : text;
    },
    bold: (text) => (process.stdout.isTTY ? `\x1b[1m${text}\x1b[0m` : text),
};
function usageState(store, ledger, agentDir = resolveAgentDir()) {
    ledger.scan();
    const analytics = new Analytics(join(agentDir, "sessions"), store.path("analytics.json"));
    analytics.scan();
    const external = new ExternalUsage(store.path("external.json"));
    external.scan();
    return buildDashboard({ store, ledgerDays: ledger.days(), steeringAvailable: false, analytics: analytics.data(), externalDays: external.days(), now: Date.now() });
}
export async function runView(command, argv, printHelp) {
    const arg = argv[1];
    const paneView = command === "dashboard" || command === "timer" || command === "activity" || command === "runner";
    const agentDirFlag = paneView ? argv.indexOf("--agent-dir") : -1;
    const agentDir = (agentDirFlag >= 0 ? argv[agentDirFlag + 1] : undefined) ?? resolveAgentDir();
    const ownerFlag = paneView ? argv.indexOf("--owner") : -1;
    const ownerArg = ownerFlag >= 0 ? argv[ownerFlag + 1] : undefined;
    const ownPane = ownPaneId();
    const selfPane = ownPane ? { selfPane: ownPane } : {};
    const leave = (ownerPane = ownerArg) => ownerPane ? leaveWhenOwnerGone({ dataDir: extensionDataDir(agentDir), ownerPane, ...selfPane }) : async () => false;
    const store = new UsageStore(agentDir);
    let ledgerOnce;
    const ledger = () => (ledgerOnce ??= new Ledger(join(agentDir, "sessions"), store.path("ledger.json")));
    switch (command) {
        case "runner": {
            const { runnerCommand } = await import("../src/modules/runner/cli.js");
            const { PANE_IDLE_MS } = await import("../src/modules/dashboard/watch.js");
            return runnerCommand(argv.slice(1), {
                dataDir: extensionDataDir(agentDir),
                watch: (pane) => watch(pane.render, leave(), pane.onKey, pane.mouse ?? false, () => pane.intervalMs?.() ?? PANE_IDLE_MS),
            });
        }
        case "usage": {
            const state = usageState(store, ledger(), agentDir);
            if (arg === "snapshot") {
                const accounts = state.providers.flatMap((provider) => provider.accounts);
                const snapshot = publicSnapshot({ accounts, config: state.config, spend: state.spend, ...(state.insights ? { insights: state.insights } : {}), now: state.generatedAt });
                const target = argv[2] === "--write" ? (argv[3] ?? store.path("state.json")) : undefined;
                if (target)
                    writeJsonAtomic(target, snapshot);
                else
                    process.stdout.write(`${JSON.stringify(snapshot, null, 2)}\n`);
                return snapshot.exitCode;
            }
            if (arg === "json")
                process.stdout.write(`${JSON.stringify(state, null, 2)}\n`);
            else
                process.stdout.write(`${renderDashboard(state, process.stdout.columns || 110, color, { keyHints: false, steeringNote: false }).join("\n")}\n`);
            return 0;
        }
        case "activity":
            if (arg === "--watch" || arg === "-w") {
                const room = controlRoom(store, agentDir);
                await watch(room.render, leave(), room.onKey);
                return 0;
            }
            process.stdout.write(`${renderActivity(await collectActivity(), process.stdout.columns || 100).join("\n")}\n`);
            return 0;
        case "dashboard": {
            const ownerIndex = argv.indexOf("--owner");
            const ownerPane = ownerIndex >= 0 ? argv[ownerIndex + 1] : ownPane;
            if (arg !== "agent" || !ownerPane) {
                process.stdout.write("usage: agent-mods dashboard agent --owner <herdr pane id of the OmO session>\n");
                return 1;
            }
            const { agentPaneRenderer, mtimeCache, PANE_IDLE_MS } = await import("../src/modules/dashboard/watch.js");
            const { readDashboardConfig } = await import("../src/modules/dashboard/config.js");
            const models = mtimeCache(() => modelWindowLookup(store));
            const options = {
                dataDir: extensionDataDir(agentDir),
                ownerPane,
                sessionsDir: join(agentDir, "sessions"),
                contextWindow: (key) => (key ? models(store.path("models.json"))(key) : undefined),
                rows: () => process.stdout.rows || 40,
                ...selfPane,
            };
            const pane = agentPaneRenderer(options);
            await watch(pane.render, leave(ownerPane), pane.onKey, () => readDashboardConfig(options.dataDir).mouse ? pane.mouse ?? false : false, () => pane.intervalMs?.() ?? PANE_IDLE_MS);
            return 0;
        }
        case "timer": {
            const path = timerPath(extensionDataDir(agentDir));
            if (arg === "--watch" || arg === "-w") {
                let seen = false;
                const ownerGone = leave();
                await watch((width) => renderTimer(readTimer(path), Date.now(), width), async () => {
                    const timer = readTimer(path);
                    seen ||= timer !== undefined;
                    return (seen && timer === undefined) || (await ownerGone());
                });
                return 0;
            }
            process.stdout.write(`${renderTimer(readTimer(path), Date.now(), process.stdout.columns || 80).join("\n")}\n`);
            return 0;
        }
        case "herdr": {
            const dataDir = extensionDataDir(agentDir);
            if (arg === "install") {
                const { herdrAppHome, installAppMods } = await import("../src/modules/herdr/app-mods.js");
                const written = installAppMods(dataDir);
                process.stdout.write(written.length ? `Updated in ${herdrAppHome()}:\n${written.map((path) => `  ${path}`).join("\n")}\n` : `Herdr.app panels are up to date (${herdrAppHome()})\n`);
                return 0;
            }
            if (arg === "doctor" || arg === undefined) {
                process.stdout.write(`${await doctorReport()}\n`);
                return 0;
            }
            if ((arg === "recover" || arg === "watch") && inHerdrCore()) {
                process.stdout.write("Herdr.app (herdr-core) draws its own window; the freeze watchdog only applies to the terminal herdr client. agent-mods herdr doctor checks herdr-core.\n");
                return 0;
            }
            if (arg === "recover" || arg === "watch") {
                const detector = new FreezeDetector({ clients: () => probeClients(), sample: (pid) => sampleProcess(pid), now: Date.now, spotCheckMs: arg === "recover" ? 0 : 120_000 });
                const rounds = arg === "recover" ? 2 : Number.POSITIVE_INFINITY;
                let found = 0;
                for (let round = 0; round < rounds; round++) {
                    for (const event of await detector.step()) {
                        found++;
                        const handled = await handleFreeze(dataDir, event, arg === "recover" ? "recover" : readHerdrConfig(dataDir).freeze, arg === "recover");
                        process.stdout.write(`${freezeSummary(event)}\n  ${handled.freed ? "freed (stuck notification helper ended; window kept)" : handled.reattached ? "re-attached" : handled.ended ? "ended; run herdr to re-attach" : "left running"} · evidence: ${handled.evidence}\n`);
                    }
                    if (round + 1 < rounds)
                        await new Promise((resolve) => setTimeout(resolve, arg === "recover" ? 2_000 : 10_000));
                }
                if (arg === "recover" && found === 0)
                    process.stdout.write("No frozen Herdr window found.\n");
                return 0;
            }
            printHelp();
            return 1;
        }
        case "web": {
            const dataDir = extensionDataDir(agentDir);
            const hub = new Hub();
            hub.configure(dataDir);
            hub.register({
                id: "usage",
                title: "Usage",
                state: async () => usageState(store, ledger()),
                action: async (name, body) => {
                    if (name === "paid")
                        store.saveConfig({ paidPolicy: body.value === "never" ? "never" : "last-resort" });
                    else if (name !== "refresh")
                        throw new Error("account routing changes need a running OmO session: use /usage there");
                    return usageState(store, ledger());
                },
            });
            const managers = createManagers(agentDir, process.cwd());
            for (const section of managerSections(() => managers))
                hub.register(section);
            hub.register(activitySection(() => dataDir));
            const { consoleSection } = await import("../src/modules/console/section.js");
            const { MODULE_INFO } = await import("../src/modules/registry.js");
            const { exportSetup, importSetup } = await import("../src/modules/console/bundle.js");
            hub.register(consoleSection({
                agentDir, dataDir, home: homedir(), moduleInfo: () => MODULE_INFO,
                exportSetup: (o) => exportSetup({ agentDir, home: homedir(), ...o }),
                importSetup: (d, o) => importSetup(d, { agentDir, home: homedir(), ...o }),
            }));
            const url = await hub.open(arg ?? "usage");
            openInBrowser(url);
            process.stdout.write(`Agent Mods dashboard: ${url}\n(ctrl+c to stop)\n`);
            const keepAlive = setInterval(() => undefined, 60_000);
            try {
                await new Promise((resolve) => process.once("SIGINT", resolve));
            }
            finally {
                clearInterval(keepAlive);
                await hub.close();
            }
            return 0;
        }
    }
}
