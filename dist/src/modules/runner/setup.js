import { quoteRemotePath } from "../../shared/shell.js";
import { DEFAULT_CONFIG, normalize, remoteOmo, RUNNER_DISABLED, writeRunnerConfig } from "./config.js";
import { registerFirstRunner, wizard } from "./onboarding.js";
import { runnerPolicy } from "./policy.js";
import { probeRunner, runRemote } from "./remote.js";
export async function runRunnerSetup(argv, pool, io) {
    const { path, config } = pool;
    const { out } = io;
    const [action, ...rest] = argv;
    switch (action) {
        case "wizard":
            if (rest.length)
                break;
            return wizard(path, out);
        case "connect":
            return registerFirstRunner(path, rest, out);
        case "provider": {
            const provider = rest[0];
            if (provider !== "pve" && provider !== "ssh") {
                out("usage: agent-mods runner setup provider pve|ssh");
                return 2;
            }
            writeRunnerConfig(path, { ...config, provider });
            out(`provider = ${provider} (${path})`);
            return 0;
        }
        case "add": {
            const [name, ...pairs] = rest;
            if (!name) {
                out("usage: agent-mods runner setup add NAME [host=H] [ip=IP] [user=U] [vmid=N] [cores=N] [memGb=N] [omo=PATH] [srcDir=PATH] [hcVia=MACHINE|computeVia=ALIAS]");
                return 2;
            }
            const entry = { name };
            for (const pair of pairs) {
                const [key, value] = pair.split("=", 2);
                if (value === undefined)
                    continue;
                if (key === "vmid" || key === "cores" || key === "memGb")
                    entry[key] = Number(value);
                else if (key === "host" || key === "ip" || key === "user" || key === "omo" || key === "srcDir" || key === "hcVia" || key === "computeVia")
                    entry[key] = value;
            }
            const runners = config.runners.filter((r) => r.name !== name).concat(entry);
            writeRunnerConfig(path, normalize({ ...config, runners }, path));
            out(`${config.runners.some((r) => r.name === name) ? "updated" : "added"} ${name} (${runners.length} runner${runners.length === 1 ? "" : "s"}) in ${path}`);
            return 0;
        }
        case "remove": {
            const name = rest[0];
            if (!name) {
                out("usage: agent-mods runner setup remove NAME");
                return 2;
            }
            writeRunnerConfig(path, { ...config, runners: config.runners.filter((r) => r.name !== name) });
            out(`removed ${name}`);
            return 0;
        }
        case "show":
        case undefined:
            out(JSON.stringify(config, null, 2));
            return 0;
        case "check":
            return check(pool, io);
        case "init":
            writeRunnerConfig(path, structuredClone(DEFAULT_CONFIG));
            out(`wrote defaults to ${path}`);
            return 0;
    }
    out("usage: agent-mods runner setup wizard|connect|provider|add|remove|show|check|init");
    return 2;
}
async function check({ config, path }, { exec, out }) {
    if (!config.runners.length) {
        out(RUNNER_DISABLED);
        return 1;
    }
    const { runnerCheck } = await runnerPolicy();
    let failures = 0;
    for (const runner of config.runners) {
        if (runner.computeVia) {
            const status = await probeRunner(runner, exec, Date.now, undefined, path);
            if (!status.up)
                failures++;
            out(`${runner.name}: ${status.up ? `${status.hostname} | compute only via ${runner.computeVia}` : status.error}`);
            continue;
        }
        const result = await runRemote(runner, `hostname; export PATH=$HOME/.local/bin:$HOME/.bun/bin:$PATH; omo=${quoteRemotePath(remoteOmo(runner))}
"$omo" --version 2>/dev/null || echo "omo missing"
bun --version 2>/dev/null || echo "bun missing"
gh auth status >/dev/null 2>&1 && echo "gh ok" || echo "gh not logged in"
${runnerCheck} 2>&1 || echo "runner policy missing prerequisites"`, exec, { timeoutMs: 30_000 });
        if (result.code !== 0) {
            failures++;
            out(`${runner.name}: unreachable (${result.stderr.trim().split("\n")[0] || `hc exit ${result.code}`})`);
            continue;
        }
        const lines = result.stdout.trim().split("\n");
        if (lines.some((l) => /missing|not logged/.test(l)))
            failures++;
        out(`${runner.name}: ${lines.join(" | ")}`);
    }
    return failures === 0 ? 0 : 1;
}
