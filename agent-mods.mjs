import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const windows = process.platform === "win32";
const root = realpathSync(fileURLToPath(new URL(".", import.meta.url)));
const agentDir = process.env.OMO_CODING_AGENT_DIR || process.env.SENPI_CODING_AGENT_DIR || join(process.env.OMO_HOME || join(homedir(), ".omo"), "agent");
const plugin = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "skills", "mods");
const names = ["omo", "claude"];

/** Whether OmO loads the mods from this folder. */
function registered() {
	const settings = join(agentDir, "settings.json");
	if (!existsSync(settings)) return false;
	return (JSON.parse(readFileSync(settings, "utf8")).packages ?? []).some((entry) => {
		const source = typeof entry === "string" ? entry : entry?.source;
		if (!source || /^(npm|git|https?|ssh):/.test(source)) return false;
		const path = resolve(agentDir, source);
		return existsSync(path) && realpathSync(path) === root;
	});
}

function adapter(name) {
	if (name === "claude") {
		const manifest = join(plugin, "package.json");
		if (!lstatSync(plugin, { throwIfNoEntry: false })?.isSymbolicLink() || !existsSync(manifest)) return null;
		const pkg = JSON.parse(readFileSync(manifest, "utf8"));
		if (pkg?.name !== "claude-mods") return null;
		return windows ? [process.execPath, join(plugin, "src", "cli.ts")] : [join(plugin, "bin", "claude-mods")];
	}
	return registered() ? [process.execPath, join(root, "dist", "bin", "agent-mods.js")] : null;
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

function diagnose(name) {
	const host = probe([name, "--version"]);
	const auth = host.state === "ok" ? signIn(name) : "not checked";
	const checks = name === "omo" ? ["doctor", "--json"] : ["status"];
	let mods;
	try {
		const cmd = adapter(name);
		mods = cmd ? probe([...cmd, ...checks]).state : "not installed";
	} catch (error) {
		if (!(error instanceof SyntaxError) && !error.code) throw error;
		mods = "invalid registration";
	}
	const version = host.state === "ok" ? host.stdout.match(/\b\d+\.\d+\.\d+\b/)?.[0] : undefined;
	return { name, cli: host.state, version, auth, mods };
}

function forward(name, args) {
	const cmd = adapter(name);
	if (!cmd) {
		console.error(`agent-mods: ${name} mods are not installed.`);
		return 1;
	}
	const [command, ...prefix] = cmd;
	const child = spawnSync(command, [...prefix, ...args], { stdio: "inherit" });
	if (child.error) {
		console.error(`agent-mods: ${name} launcher failed (${child.error.code}).`);
		return 1;
	}
	return child.status ?? 1;
}

async function main([action, ...args]) {
	if (action === "verify") {
		const { verifyChange } = await import("./bin/verify.mjs");
		return verifyChange(args);
	}
	if (action === "doctor" && (!args.length || (args.length === 1 && args[0] === "--json"))) {
		const services = names.map(diagnose);
		const enabled = services.filter(s => s.mods !== "not installed");
		const ok = enabled.length > 0 && enabled.every(s => s.cli === "ok" && s.auth === "ok" && s.mods === "ok");
		if (args.length) console.log(JSON.stringify({ ok, services }));
		else for (const s of services) console.log(`${s.name}: CLI ${s.version ?? s.cli} | sign-in: ${s.auth} | mods: ${s.mods}`);
		return ok ? 0 : 1;
	}
	if (action === "status" && !args.length) {
		const active = names.filter(adapter);
		console.log(active.length === 2 ? "both" : active[0] ?? "none");
		return 0;
	}
	if (names.includes(action)) return forward(action, args);
	if (action) return forward("omo", [action, ...args]);
	console.error("Usage: agent-mods status | doctor [--json] | verify [--json] | claude <args...> | <OmO mods command...>");
	return 2;
}

try {
	process.exitCode = await main(process.argv.slice(2));
} catch (error) {
	if (!(error instanceof SyntaxError) && !error.code) throw error;
	console.error(`agent-mods: Cannot read component registration (${error.code || "invalid JSON"}).`);
	process.exitCode = 1;
}
