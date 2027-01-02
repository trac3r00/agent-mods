import { spawn } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { extensionDataDir, extensionPackageRoot, omoCommand, PACKAGE_NAME, PREVIOUS_NAME, resolveAgentDir } from "../shared/paths.js";
import { moveOldData } from "../shared/previous-name.js";
import { configPath } from "./runner/config.js";
import { wizard } from "./runner/onboarding.js";
/** Local-path package entries in OmO's settings that point at some copy of agent-mods, resolved like OmO resolves them. */
export function registeredCopies(agentDir) {
    return registeredEntries(agentDir).flatMap((entry) => entry.real ? [entry.real] : []);
}
/** Each registered copy as OmO resolves its entry (`path`, what `omo remove` matches) and its real path (for comparing copies). */
export function registeredEntries(agentDir) {
    const settingsPath = join(agentDir, "settings.json");
    if (!existsSync(settingsPath))
        return [];
    const packages = JSON.parse(readFileSync(settingsPath, "utf8")).packages ?? [];
    const copies = [];
    for (const entry of packages) {
        const source = typeof entry === "string" ? entry : entry.source;
        if (!source)
            continue;
        if (/^npm:(?:agent|omo)-mods(?:@[^/]+)?$/.test(source)) {
            copies.push({ path: source });
            continue;
        }
        if (/^(npm|git|https?|ssh):/.test(source))
            continue;
        const path = isAbsolute(source) ? source : resolve(dirname(settingsPath), source);
        const manifest = join(path, "package.json");
        if (!existsSync(manifest))
            continue;
        try {
            const name = JSON.parse(readFileSync(manifest, "utf8")).name;
            if (name === PACKAGE_NAME || name === PREVIOUS_NAME)
                copies.push({ path, real: realpathSync(path) });
        }
        catch {
            // Not a readable package manifest; OmO would refuse it too.
        }
    }
    return copies;
}
const USAGE = "agent-mods setup [--replace]";
/**
 * Registers this installed copy with OmO (`omo install <root>`). The installer runs it, and
 * `agent-mods update` (or `/mods update`) runs the installer again.
 */
export async function setupAgentMods(argv, deps) {
    if (argv.includes("--help") || argv.includes("-h")) {
        deps.write(`${USAGE}\nRegisters this installed copy with OmO (omo install <its root>) so /mods, /usage and the bundled skills load from it.\n--replace unregisters other registered copies (omo remove; their files stay) so only this one loads.\n`);
        return 0;
    }
    const replace = argv.includes("--replace");
    if (argv.some((arg) => arg !== "--replace"))
        throw new Error(USAGE);
    const root = realpathSync(deps.root);
    for (const path of moveOldData(deps.agentDir))
        deps.write(`Moved your data to ${path}.\n`);
    const entries = registeredEntries(deps.agentDir);
    if (entries.some((entry) => entry.real === root)) {
        deps.write(`agent-mods is already registered with OmO from ${root}.\n`);
    }
    else {
        const code = await deps.omo(["install", root]);
        if (code !== 0) {
            deps.write(`omo install ${root} exited with ${code}; the extension is not registered.\n`);
            return code;
        }
        deps.write(`Registered ${root} with OmO. Start OmO again to load it; update later with /mods update or agent-mods update\n`);
    }
    const others = [];
    for (const { path: other } of entries.filter((entry) => entry.real !== root)) {
        if (replace) {
            const code = await deps.omo(["remove", other]);
            if (code === 0) {
                deps.write(`Unregistered the other copy at ${other} (its files are untouched).\n`);
                continue;
            }
        }
        others.push(other);
    }
    for (const other of others) {
        deps.write(`Another copy is still registered and would load twice: ${other}\n  Remove it with: omo remove ${other}\n`);
    }
    if (entries.length === 0 && deps.onFirstInstall) {
        try {
            await deps.onFirstInstall();
        }
        catch (error) {
            if (!(error instanceof Error))
                throw error;
            deps.write(`Optional runner setup failed: ${error.message}. Retry with: agent-mods runner setup wizard\n`);
        }
    }
    return others.length ? 3 : 0;
}
export async function setupCommand(argv) {
    try {
        const agentDir = resolveAgentDir();
        return await setupAgentMods(argv, {
            root: extensionPackageRoot(),
            agentDir,
            onFirstInstall: async () => {
                const path = configPath(extensionDataDir(agentDir));
                if (await wizard(path, console.log, true))
                    console.error("Retry with: agent-mods runner setup wizard");
            },
            omo: (args) => new Promise((done, fail) => {
                const { command, args: prefix } = omoCommand();
                const child = spawn(command, [...prefix, ...args], { stdio: "inherit" });
                child.on("error", fail);
                child.on("exit", (code) => done(code ?? 1));
            }),
            write: (text) => process.stdout.write(text),
        });
    }
    catch (error) {
        const missingOmo = error instanceof Error && "code" in error && error.code === "ENOENT";
        process.stderr.write(missingOmo
            ? "Setup refused: the omo command was not found (not on PATH and no omo-ai package beside this install); install OmO first.\n"
            : `Setup refused: ${error instanceof Error ? error.message : String(error)}\n`);
        return 1;
    }
}
