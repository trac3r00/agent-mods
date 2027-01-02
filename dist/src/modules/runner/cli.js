import { join } from "node:path";
import { extensionDataDir, resolveAgentDir } from "../../shared/paths.js";
import { assertDispatchable, configPath, findRunner, readRunnerConfig, RUNNER_DISABLED, userHome } from "./config.js";
import { writeStatusCache } from "./handoffs.js";
import { decideDelivery } from "./delivery.js";
import { collectJob } from "./jobs.js";
import { jumpToSession, resumeOnRunner, runOnRunner, spacesPath } from "./launch.js";
import { describeRunnerPolicy } from "./policy.js";
import { defaultExec, probeAll, rankRunners } from "./remote.js";
import { runRunnerSetup } from "./setup.js";
import { pullRepo, pushRepo, quote } from "./sync.js";
import { switcherPane } from "./switch.js";
export const RUNNER_HELP = `agent-mods runner - heavy OmO work on remote runners (config: ${configPath(extensionDataDir(resolveAgentDir()))})
  runner policy                                Show the execution-only worker chain and coordinator responsibilities
  runner status [--json]                       Each runner: reachable, load, memory, omo version, live sessions and their workflow
  runner run <repo> <prompt...> [--to NAME] [--name LABEL] [--check FILE] [--retry-of ID]
                                               Collect an isolated job; optionally freeze a local evaluator before launch
  runner verify <repo> --job ID --check FILE   Run that external .mjs evaluator on the exact manually integrated result
  runner accept <repo> --job ID [--corrections N [--lead-rewrite]]
                                               Accept verified work; optionally record task-level human intervention
  runner reopen <repo> --job ID                Record a regression on an accepted result
  runner outcomes <repo>                       Report attempts, attribution and acceptance metrics as JSON
  runner resume <repo> <session.jsonl> [--to NAME] [--check FILE] [--retry-of ID]
                                               Continue a transcript in its own sandbox; collect when the session exits
  runner push <repo> [--to NAME]               Sync only (HEAD, unpushed commits, diff, untracked files, .omo/)
  runner pull <repo> --to NAME --job ID        Recover an ended job; retain remote files if verification fails
  runner pull <repo> [--to NAME]               Legacy shared checkout only: bring back .omo/ and stage changes
  runner switch                                Pane: every runner and session; Enter jumps to its space or opens one
  runner setup wizard                          Choose local only (default), hc worker or an existing PVE guest
  runner setup connect ssh|pve ALIAS           Register the first trusted hc machine without probing it
  runner setup provider pve|ssh                Write the provider into config-omo-runner.json
  runner setup add NAME [host=H] [ip=IP] [user=U] [vmid=N] [cores=N] [memGb=N] [hcVia=MACHINE|computeVia=ALIAS]
  runner setup remove NAME | setup show | setup check
                                               Register, drop, print or verify runners (check = hc, omo, bun, gh on each)`;
function flag(argv, name) {
    const index = argv.indexOf(name);
    return index >= 0 ? argv[index + 1] : undefined;
}
function positional(argv) {
    const out = [];
    for (let i = 0; i < argv.length; i++) {
        if (["--to", "--name", "--job", "--data-dir", "--check", "--retry-of", "--corrections"].includes(argv[i] ?? "")) {
            i++;
            continue;
        }
        if (argv[i]?.startsWith("--"))
            continue;
        out.push(argv[i]);
    }
    return out;
}
export function statusLines(statuses, now = Date.now()) {
    const lines = [];
    for (const s of statuses) {
        if (!s.up) {
            lines.push(`${s.runner.name}: DOWN${s.error ? ` (${s.error})` : ""}`);
            continue;
        }
        if (s.error) {
            lines.push(`${s.runner.name}: reachable, status unknown (${s.error})`);
            continue;
        }
        const live = s.sessions.filter((x) => x.live);
        const work = s.runner.computeVia ? `compute only via ${s.runner.computeVia}` : `${s.omoVersion ?? "omo not found"}, ${live.length} live session${live.length === 1 ? "" : "s"}`;
        lines.push(`${s.runner.name}: up, load ${s.load1?.toFixed(1) ?? "?"}/${s.cores ?? "?"} cores, ${s.availMb !== undefined ? `${(s.availMb / 1024).toFixed(0)} GB free` : "memory ?"}, ${work}`);
        for (const session of s.sessions.slice(0, 6)) {
            const repo = session.cwd.split("/").pop() ?? session.cwd;
            const age = Math.max(0, Math.round((now - session.lastAt) / 60000));
            lines.push(`  ${session.live ? "running" : "idle   "} ${repo}${session.workflow ? ` [${session.workflow}]` : ""} ${session.id.slice(0, 8)} "${session.title.slice(0, 60)}" (${age}m ago)${session.last ? `\n           ${session.last.slice(0, 110)}` : ""}`);
        }
    }
    return lines;
}
async function choose(config, to, exec) {
    if (!config.runners.length)
        throw new RangeError(RUNNER_DISABLED);
    if (to) {
        const named = findRunner(config, to);
        assertDispatchable(named);
        return named;
    }
    const runners = config.runners.filter((r) => !r.computeVia);
    if (!runners.length)
        throw new RangeError("Only compute hosts configured; add an OmO worker with `agent-mods runner setup add NAME`.");
    const ranked = rankRunners(await probeAll(runners, exec));
    const best = ranked[0];
    if (!best || !best.up)
        throw new Error(`no runner reachable (${runners.map((r) => r.name).join(", ")})`);
    return best.runner;
}
export async function runnerCommand(argv, deps = {}) {
    const exec = deps.exec ?? defaultExec;
    const out = deps.out ?? ((text) => process.stdout.write(`${text}\n`));
    const dataDir = deps.dataDir ?? (argv[0] === "pull" ? flag(argv, "--data-dir") : undefined) ?? extensionDataDir(resolveAgentDir());
    const path = configPath(dataDir);
    const [command, ...rest] = argv;
    try {
        const config = readRunnerConfig(path);
        switch (command) {
            case "outcomes": {
                const [repo] = positional(rest);
                if (!repo)
                    throw new Error("runner outcomes needs <repo>");
                const { deliveryReport } = await import("../usage/delivery.js");
                out(JSON.stringify(deliveryReport(dataDir, repo)));
                return 0;
            }
            case "verify":
            case "accept":
            case "reopen": {
                const [repo] = positional(rest);
                const id = flag(rest, "--job");
                if (!repo || !id)
                    throw new Error(`runner ${command} needs <repo> --job ID`);
                const n = flag(rest, "--corrections");
                const leadRewrite = rest.includes("--lead-rewrite");
                if ((leadRewrite || rest.includes("--corrections")) && (command !== "accept" || !n || !/^\d{1,8}$/.test(n))) {
                    throw new Error("Use runner accept with --corrections N [--lead-rewrite]");
                }
                const receipt = await decideDelivery(dataDir, repo, id, command, flag(rest, "--check"), n === undefined ? undefined : { corrections: Number(n), leadRewrite });
                out(JSON.stringify(receipt));
                return receipt.state === "verified" || receipt.state === "accepted" || receipt.state === "reopened" ? 0 : 1;
            }
            case "policy": {
                out(await describeRunnerPolicy());
                return 0;
            }
            case "status": {
                const observed = await probeAll(config.runners, exec, Date.now, path);
                const statuses = observed.length ? writeStatusCache(dataDir, observed) : observed;
                if (statuses.length !== observed.length)
                    throw new Error("Runner configuration changed during the probe; refresh status");
                if (argv.includes("--json"))
                    out(JSON.stringify(statuses, null, 2));
                else if (statuses.length === 0)
                    out(RUNNER_DISABLED);
                else
                    out(statusLines(statuses).join("\n"));
                return statuses.every((s) => s.up && !s.error) ? 0 : 1;
            }
            case "run": {
                const [repo, ...words] = positional(rest);
                const prompt = words.join(" ");
                if (!repo || !prompt) {
                    out(RUNNER_HELP);
                    return 2;
                }
                const runner = await choose(config, flag(rest, "--to"), exec);
                const name = flag(rest, "--name");
                const result = await runOnRunner({ repo, prompt, runner, ...(name ? { name } : {}), exec, log: out, spaces: spacesPath(dataDir),
                    check: flag(rest, "--check"), retryOf: flag(rest, "--retry-of") });
                out(`started on ${runner.name} in ${result.core ? "hc terminal" : "Herdr pane"} ${result.paneId} (space "${result.label}")`);
                out(`watch: ${result.core ? `hc read ${result.paneId}` : `herdr pane read ${result.paneId}`} | tail -20   automatic collection; recovery: agent-mods runner pull ${quote(result.cwd)} --to ${runner.name} --job ${result.jobId}`);
                return 0;
            }
            case "resume": {
                const [repo, sessionFile] = positional(rest);
                if (!repo || !sessionFile) {
                    out(RUNNER_HELP);
                    return 2;
                }
                const runner = await choose(config, flag(rest, "--to"), exec);
                const result = await resumeOnRunner({ repo, sessionFile, runner, exec, log: out, spaces: spacesPath(dataDir),
                    check: flag(rest, "--check"), retryOf: flag(rest, "--retry-of") });
                out(`resumed on ${runner.name} in ${result.core ? "hc terminal" : "Herdr pane"} ${result.paneId} (space "${result.label}")`);
                out(`automatic collection on exit; recovery: agent-mods runner pull ${quote(result.cwd)} --to ${runner.name} --job ${result.jobId}`);
                return 0;
            }
            case "push": {
                const [repo] = positional(rest);
                if (!repo) {
                    out(RUNNER_HELP);
                    return 2;
                }
                await pushRepo(repo, await choose(config, flag(rest, "--to"), exec), exec, out);
                return 0;
            }
            case "pull": {
                const [repo] = positional(rest);
                if (!repo) {
                    out(RUNNER_HELP);
                    return 2;
                }
                if (rest.includes("--job")) {
                    const id = flag(rest, "--job");
                    const to = flag(rest, "--to");
                    if (!id || !to)
                        throw new Error("Job recovery needs --to NAME --job ID");
                    const result = await collectJob(dataDir, findRunner(config, to), repo, id, exec);
                    out(`job ${id} exited ${result.exitCode}; collected ${result.result} (checksums verified, work not accepted); remote sandbox removed`);
                    return 0;
                }
                const runner = await choose(config, flag(rest, "--to"), exec);
                const result = await pullRepo(repo, runner, join(userHome(), ".omo", "mods", "runner-staging"), exec);
                out(`pulled .omo/ from ${runner.name}; staged in ${result.stagingDir}:`);
                out(`  changes.patch (${result.patchBytes} bytes) -> git apply; untracked.tgz -> tar -xzf ... -C <repo>; new-commits.txt (${result.newCommits}); ${result.sessions} session transcript(s) -> omo --rebind <file>`);
                return 0;
            }
            case "switch": {
                if (config.runners.length === 0) {
                    out(RUNNER_DISABLED);
                    return 1;
                }
                const pane = switcherPane({
                    refresh: () => probeAll(config.runners, exec, Date.now, path),
                    jump: async (row) => {
                        if (!row.session)
                            return "nothing selected";
                        const result = await jumpToSession({ runner: row.runner, session: row.session, localCwd: userHome(), spaces: spacesPath(dataDir) });
                        return result.action === "focused" ? `focused pane ${result.paneId}` : `opened pane ${result.paneId} with omo --session ${row.session.id.slice(0, 8)}${result.attach ? `; show it with: ${result.attach}` : ""}`;
                    },
                });
                if (!deps.watch)
                    throw new Error("switch needs a terminal pane (run inside Herdr: agent-mods runner switch)");
                await deps.watch(pane);
                return 0;
            }
            case "setup":
                return await runRunnerSetup(rest, { config, path }, { exec, out });
            default:
                out(RUNNER_HELP);
                return command === undefined || command === "help" || command === "--help" ? 0 : 2;
        }
    }
    catch (error) {
        out(String(error instanceof Error ? error.message : error));
        return 1;
    }
}
