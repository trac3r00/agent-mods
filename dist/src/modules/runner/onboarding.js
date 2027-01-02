import { lstatSync } from "node:fs";
import { hostname } from "node:os";
import { createInterface } from "node:readline";
import { createRunnerConfig, DEFAULT_CONFIG, readRunnerConfig, RUNNER_DISABLED } from "./config.js";
const existing = "Kept the existing runner config. Review `agent-mods runner setup show`; use `agent-mods runner setup add NAME` for another host.";
export function registerFirstRunner(path, args, out) {
    const [provider, alias] = args;
    if (args.length !== 2 || (provider !== "ssh" && provider !== "pve") || !alias) {
        out("usage: agent-mods runner setup connect ssh|pve ALIAS");
        return 2;
    }
    const local = hostname().toLowerCase();
    if (!/^[a-z0-9_][a-z0-9_-]*(?:\.[a-z0-9_-]+)*$/i.test(alias) ||
        /^(?:local|skip|localhost|.*\.localhost|(?:0x[\da-f]+|\d+)(?:\.(?:0x[\da-f]+|\d+))*)$/i.test(alias) ||
        [local, local.split(".")[0], "localhost.localdomain"].includes(alias.toLowerCase())) {
        out("Use the registered hc name of a separate worker, not a local name, address, user@host or SSH options.");
        return 2;
    }
    if (!createRunnerConfig(path, { ...DEFAULT_CONFIG, provider, runners: [{ name: alias, host: alias }] })) {
        const current = readRunnerConfig(path);
        if (current.runners.length)
            out(existing);
        else {
            out("Kept the empty runner file. Review its settings, then run:");
            if (current.provider !== provider)
                out(`agent-mods runner setup provider ${provider}`);
            out(`agent-mods runner setup add ${alias} host=${alias}`);
        }
        return 1;
    }
    out(`Registered ${alias} (${provider}) in ${path}. No connection made. Verify with \`agent-mods runner setup check\` before use. Run /mods reload; for lite, enable /mods modules on runner first.`);
    return 0;
}
export async function wizard(path, out, automatic = false) {
    if (lstatSync(path, { throwIfNoEntry: false })) {
        if (automatic)
            return 0;
        if (readRunnerConfig(path).runners.length) {
            out(existing);
            return 1;
        }
        out("An empty runner file exists. This wizard will show commands for review, not replace the file.");
    }
    if (!process.stdin.isTTY || !process.stdout.isTTY || process.env.AGENT_MODS_NONINTERACTIVE === "1") {
        out(automatic ? RUNNER_DISABLED : "Use a terminal or run: agent-mods runner setup connect ssh|pve ALIAS");
        return automatic ? 0 : 2;
    }
    const lines = createInterface({ input: process.stdin, terminal: false });
    try {
        const answers = lines[Symbol.asyncIterator]();
        out("Optional OmO runner: [1] local only (default), [2] hc worker, [3] existing PVE guest:");
        const choice = (await answers.next()).value?.trim().toLowerCase();
        const provider = choice === "2" ? "ssh" : choice === "3" ? "pve" : choice;
        if (provider === "ssh" || provider === "pve") {
            out("Registered hc worker name (not the PVE host; blank to skip). No connection will be made:");
            const alias = (await answers.next()).value?.trim();
            if (alias)
                return registerFirstRunner(path, [provider, alias], out);
        }
        out(RUNNER_DISABLED);
        return 0;
    }
    finally {
        lines.close();
    }
}
