#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const root = realpathSync(import.meta.dirname);
const entry = join(root, "dist", "bin", "agent-mods.js");
const plugin = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "skills", "mods");
const names = ["omo", "claude"];

async function adapter(name) {
	if (name === "claude") {
		const manifest = join(plugin, "package.json");
		if (!lstatSync(plugin, { throwIfNoEntry: false })?.isSymbolicLink() || !existsSync(manifest)) return null;
		const pkg = JSON.parse(readFileSync(manifest, "utf8"));
		if (pkg?.name !== "@agent-mods/claude" && pkg?.name !== "claude-mods") return null;
		return [process.execPath, join(plugin, "src", "cli.ts")];
	}
	if (!existsSync(entry)) return null;
	const { registeredCopies } = await import("./dist/src/modules/setup.js");
	const { resolveAgentDir } = await import("./dist/src/shared/paths.js");
	return registeredCopies(resolveAgentDir()).includes(root) ? [process.execPath, entry] : null;
}

function probe([command, ...args]) {
	const result = spawnSync(command, args, { encoding: "utf8", timeout: 15000, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
	const code = result.error?.code;
	const state = code === "ENOENT" ? "missing" : code === "ETIMEDOUT" ? "timeout" :
		!result.error && result.status === 0 ? "ok" : "failed";
	return { state, stdout: result.stdout || "", stderr: result.stderr || "" };
}

function signIn(name) {
	const result = probe(name === "omo" ? ["omo", "whoami"] : ["claude", "auth", "status", "--json"]);
	if (name === "omo") {
		const text = `${result.stdout}\n${result.stderr}`;
		if (/not signed in/i.test(text)) return "signed out";
		if (/cannot access linux secret service/i.test(text)) return "Secret Service unavailable";
		if (/keychain is locked/i.test(text)) return "keychain locked";
		return result.state;
	}
	if (result.stdout.trim()) {
		try {
			const auth = JSON.parse(result.stdout);
			if (auth?.loggedIn === false) return "signed out";
			if (auth?.loggedIn === true) return result.state;
		} catch (error) {
			if (!(error instanceof SyntaxError)) throw error;
			return "invalid auth response";
		}
	}
	return result.state === "ok" ? "unknown" : result.state;
}

async function diagnose(name) {
	const host = probe([name, "--version"]);
	const auth = host.state === "ok" ? signIn(name) : "not checked";
	const checks = name === "omo" ? ["doctor", "--json"] : ["status"];
	let mods;
	try {
		const cmd = await adapter(name);
		mods = cmd ? probe([...cmd, ...checks]).state : "not installed";
	} catch (error) {
		if (!(error instanceof SyntaxError) && !error.code) throw error;
		mods = "invalid registration";
	}
	const version = host.state === "ok" ? host.stdout.match(/\b\d+\.\d+\.\d+\b/)?.[0] : undefined;
	return { name, cli: host.state, version, auth, mods };
}

async function main([action, ...args]) {
	if (!action || ["help", "-h", "--help"].includes(action)) {
		console.log("Usage: agent-mods install [omo|claude|both] | update | status | doctor [--json] | verify [--project DIR] [--runner PATH] [--json] | omo <args...> | claude <args...> | <OmO command>");
		return 0;
	}
	if (action === "verify") {
		const { verifyChange } = await import("./bin/verify.mjs");
		return verifyChange(args);
	}
	if (action === "install" || (action === "update" && !args.length)) {
		if (process.platform === "win32") {
			if (action === "install" && args.length === 1 && args[0] === "claude") {
				return spawnSync("powershell.exe", ["-NoProfile", "-File", join(root, "install.ps1"), "-ClaudeOnly"], { stdio: "inherit" }).status ?? 1;
			}
			console.error("Use install.ps1 to install or update on Windows.");
			return 2;
		}
		return spawnSync(join(root, "agent-mods"), [action, ...args], { stdio: "inherit" }).status ?? 1;
	}
	if (action === "doctor" && (!args.length || (args.length === 1 && args[0] === "--json"))) {
		const services = await Promise.all(names.map(diagnose));
		const enabled = services.filter(s => s.mods !== "not installed");
		const ok = enabled.length > 0 && enabled.every(s => s.cli === "ok" && s.auth === "ok" && s.mods === "ok");
		if (args.length) console.log(JSON.stringify({ ok, services }));
		else for (const s of services) console.log(`${s.name}: CLI ${s.version ?? s.cli} | sign-in: ${s.auth} | mods: ${s.mods}`);
		return ok ? 0 : 1;
	}
	if (action === "status" && !args.length) {
		const installed = await Promise.all(names.map(adapter));
		const active = names.filter((_, i) => installed[i]);
		console.log(active.length === 2 ? "both" : active[0] ?? "none");
		return 0;
	}
	const explicit = names.includes(action);
	const cmd = explicit ? await adapter(action) : [process.execPath, entry];
	if (!cmd) {
		console.error(`agent-mods: ${action} adapter is not installed.`);
		return 1;
	}
	const [runtime, file] = cmd;
	if (!existsSync(file)) {
		console.error(`agent-mods: missing entry ${file}. Build this checkout first.`);
		return 1;
	}
	process.argv = [runtime, file, ...(explicit ? [] : [action]), ...args];
	await import(pathToFileURL(file).href);
	return process.exitCode ?? 0;
}

try {
	process.exitCode = await main(process.argv.slice(2));
} catch (error) {
	if (!(error instanceof SyntaxError) && !error.code) throw error;
	console.error(`agent-mods: Cannot read component registration (${error.code || "invalid JSON"}).`);
	process.exitCode = 1;
}
