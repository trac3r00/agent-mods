#!/usr/bin/env node
/**
 * Runs a tap/expect/screenshot flow against a mobile app's OpenPeach web preview in headless Chrome.
 *
 *   node mobile.mjs run <project> <flow.json> --out <dir> [--device <preset>]
 *
 * Exit: 0 every expectation met, 1 a step failed, 2 usage or not a mobile project, 3 not run (a tool is missing),
 * 4 the build or the browser failed. 3 and 4 say nothing about the app. See ../references/mobile.md.
 */
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, extname, join, resolve, sep } from "node:path";

const USAGE = "usage: node mobile.mjs run <project> <flow.json> --out <dir> [--device <preset>]";
const windows = process.platform === "win32";
const BUILD_MS = 180_000;
const BROWSER_MS = 120_000;
const STEP_MS = 4_000;
const LARGER_THAN_ANY_DEVICE = { width: 2200, height: 2000 };
/** How long the scene must stay unchanged after a tap before it is read: a read right after a tap is stale. */
const QUIET_MS = 300;

class Stop extends Error {
	constructor(code, message) {
		super(message);
		this.code = code;
	}
}

const children = new Set();

function killTree(child) {
	if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
	try {
		if (windows) spawnSync("taskkill", ["/T", "/F", "/PID", String(child.pid)], { stdio: "ignore" });
		else process.kill(-child.pid, "SIGKILL");
	} catch {
		child.kill("SIGKILL");
	}
}

/** Its own process group on POSIX, so that stopping it also stops what it started. */
function start(command, args, options) {
	const batch = windows && /\.(cmd|bat)$/i.test(command);
	const quoted = [command, ...args].map(part => `"${part.replaceAll('"', '""')}"`).join(" ");
	const child = batch
		? spawn(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", `"${quoted}"`], { ...options, windowsVerbatimArguments: true })
		: spawn(command, args, { ...options, detached: !windows });
	children.add(child);
	child.once("close", () => children.delete(child));
	return child;
}

/** Runs to the end or the deadline, keeping the last few kilobytes of output. */
async function run(command, args, timeoutMs) {
	const child = command.endsWith(".mjs") ? start(process.execPath, [command, ...args], {}) : start(command, args, {});
	let tail = "";
	for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { tail = (tail + chunk).slice(-4000); });
	const timer = setTimeout(() => { tail += `\nstopped after ${timeoutMs} ms`; killTree(child); }, timeoutMs);
	try {
		const [code] = await once(child, "close");
		return { code, tail };
	} catch (error) {
		return { code: null, tail: error.message };
	} finally {
		clearTimeout(timer);
	}
}

const readText = path => {
	try {
		return readFileSync(path, "utf8");
	} catch (error) {
		if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined;
		throw error;
	}
};

/** Decided from project files alone, before anything is started. */
function detect(project) {
	const manifest = readText(join(project, "package.json"));
	if (manifest !== undefined) {
		let parsed;
		try {
			parsed = JSON.parse(manifest);
		} catch {
			throw new Stop(2, "package.json is not valid JSON");
		}
		const dependencies = { ...parsed?.dependencies, ...parsed?.devDependencies };
		if (dependencies["react-native"] || dependencies.expo) return { platform: "react-native", verified: true };
	}
	const swiftPackage = readText(join(project, "Package.swift"));
	const xcode = existsSync(project) && statSync(project).isDirectory() && readdirSync(project).some(name => name.endsWith(".xcodeproj"));
	if (xcode || /SwiftUI|\.iOS\(/.test(swiftPackage ?? "")) return { platform: "swiftui", verified: false };
	return undefined;
}

function onPath(name) {
	const extensions = windows ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";") : [""];
	for (const dir of (process.env.PATH ?? process.env.Path ?? "").split(delimiter).filter(Boolean)) {
		for (const extension of extensions) {
			const candidate = join(dir, name + extension);
			if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
		}
	}
	return undefined;
}

/** A variable that names a missing file is an answer, not a reason to fall back to another program. */
const fromEnv = (value, fallback) => value ? (existsSync(value) ? resolve(value) : undefined) : fallback();

/** Linux packages put their browser on PATH; macOS and Windows installers usually do not. */
function findChrome() {
	const programs = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA].filter(Boolean);
	const installed = process.platform === "darwin"
		? ["Google Chrome", "Chromium", "Microsoft Edge"].map(app => `/Applications/${app}.app/Contents/MacOS/${app}`)
		: windows ? programs.flatMap(dir => [join(dir, "Google", "Chrome", "Application", "chrome.exe"), join(dir, "Microsoft", "Edge", "Application", "msedge.exe")])
			: [];
	for (const name of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "chrome", "microsoft-edge", "msedge"]) {
		const found = onPath(name);
		if (found) return found;
	}
	return installed.find(path => existsSync(path));
}

function readFlow(path) {
	const text = readText(path);
	if (text === undefined) throw new Stop(2, `no flow file at ${path}`);
	let steps;
	try {
		steps = JSON.parse(text);
	} catch {
		throw new Stop(2, "the flow file is not valid JSON");
	}
	const filled = value => typeof value === "string" && value !== "";
	const valid = step => step !== null && typeof step === "object" && Object.keys(step).length === 1 && (
		filled(step.tap) ||
		(typeof step.screenshot === "string" && /^[\w-]+$/.test(step.screenshot)) ||
		(step.expect !== null && typeof step.expect === "object" && filled(step.expect.id) && (step.expect.label === undefined || typeof step.expect.label === "string")));
	if (!Array.isArray(steps) || !steps.length || !steps.every(valid)) {
		throw new Stop(2, 'the flow file must be a non-empty array of {"tap":id}, {"expect":{"id":..,"label":..}} or {"screenshot":name}');
	}
	return steps;
}

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".png": "image/png", ".ttf": "font/ttf" };

async function serve(root) {
	const server = createServer((request, response) => {
		let file = resolve(root, `.${new URL(request.url, "http://preview").pathname}`);
		if (file === root) file = join(root, "index.html");
		if (!file.startsWith(root + sep) || !existsSync(file) || !statSync(file).isFile()) {
			response.writeHead(404).end();
			return;
		}
		response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
		createReadStream(file).pipe(response);
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	return server;
}

/** A DevTools session on a new tab; every request has a deadline and fails once the browser is gone. */
async function connect(chrome, profile, signal) {
	const child = start(chrome, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
	let stderr = "";
	const endpoint = await new Promise((done, fail) => {
		const stop = why => fail(new Stop(4, `${why}\n${stderr}`));
		const timer = setTimeout(() => stop("Chrome did not open its debugging port"), 20_000);
		child.once("error", error => { clearTimeout(timer); stop(error.message); });
		child.once("exit", code => { clearTimeout(timer); stop(`Chrome exited with ${code}`); });
		child.stderr.on("data", chunk => {
			stderr = (stderr + chunk).slice(-4000);
			const found = /DevTools listening on (ws:\S+)/.exec(stderr);
			if (found) { clearTimeout(timer); done(found[1]); }
		});
	});
	const socket = new WebSocket(endpoint);
	await once(socket, "open", { signal });
	const pending = new Map();
	const problems = { appErrors: [], consoleErrors: [] };
	let last = 0;
	const lost = () => {
		for (const { fail } of pending.values()) fail(new Stop(4, "the browser connection closed"));
		pending.clear();
	};
	socket.addEventListener("close", lost);
	signal.addEventListener("abort", lost);
	socket.addEventListener("message", ({ data }) => {
		const message = JSON.parse(data);
		if (message.id) {
			pending.get(message.id)?.done(message);
			pending.delete(message.id);
		} else if (message.method === "Runtime.exceptionThrown") {
			const detail = message.params.exceptionDetails;
			problems.appErrors.push(String(detail.exception?.description ?? detail.text).slice(0, 500));
		} else if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") {
			problems.consoleErrors.push(message.params.args.map(arg => String(arg.value ?? arg.description ?? arg.type)).join(" ").slice(0, 500));
		}
	});
	/** Set once the tab is attached; requests before that go to the browser itself. */
	const attached = {};
	const send = (method, params = {}) => new Promise((done, fail) => {
		const id = ++last;
		const timer = setTimeout(() => { pending.delete(id); fail(new Stop(4, `Chrome did not answer ${method}`)); }, 15_000);
		pending.set(id, {
			done: message => { clearTimeout(timer); message.error ? fail(new Stop(4, `${method}: ${message.error.message}`)) : done(message.result); },
			fail: error => { clearTimeout(timer); fail(error); },
		});
		socket.send(JSON.stringify({ id, method, params, ...attached }));
	});
	const { targetId } = await send("Target.createTarget", { url: "about:blank" });
	Object.assign(attached, await send("Target.attachToTarget", { targetId, flatten: true }));
	const evaluate = async expression => {
		const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
		if (exceptionDetails) throw new Stop(4, `preview script failed: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
		return result.value;
	};
	return { send, evaluate, problems, close: () => socket.close() };
}

/** Polls inside the page, one animation frame at a time, until `condition` holds. False at the deadline. */
const until = (page, condition, ms) => page.evaluate(`new Promise(done => {
	const end = performance.now() + ${ms};
	const look = () => (${condition}) ? done(true) : performance.now() > end ? done(false) : requestAnimationFrame(look);
	look();
})`);

/** Resolves when the scene has not changed for QUIET_MS, or after STEP_MS for an app that never stops animating. */
const settle = page => page.evaluate(`new Promise(done => {
	const scene = () => JSON.stringify(window.__OPENPEACH_STATE__.accessibilityTree);
	const end = performance.now() + ${STEP_MS};
	let seen = scene(), since = performance.now();
	const look = () => {
		const now = scene(), time = performance.now();
		if (now !== seen) { seen = now; since = time; }
		if (time - since >= ${QUIET_MS} || time > end) done(true);
		else requestAnimationFrame(look);
	};
	requestAnimationFrame(look);
})`);

/** Every node a flow id can mean: the testID wins, else the label. */
const matches = id => `(() => {
	const all = [];
	const walk = node => { if (node) { all.push(node); (node.children ?? []).forEach(walk); } };
	walk(window.__OPENPEACH_STATE__.accessibilityTree);
	const byId = all.filter(node => node.testID === ${JSON.stringify(id)});
	const found = byId.length ? byId : all.filter(node => node.label === ${JSON.stringify(id)});
	const pressable = found.filter(node => node.interactive);
	return pressable.length ? pressable : found;
})()`;

async function tap(page, id) {
	if (!await until(page, `${matches(id)}.length`, STEP_MS)) return { ok: false, observed: `no element with testID or label "${id}"` };
	const found = await page.evaluate(`${matches(id)}.map(node => node.bounds)`);
	if (found.length > 1) return { ok: false, observed: `${found.length} elements match "${id}"; give one a unique testID` };
	const view = await page.evaluate(`(() => {
		const canvas = document.querySelector("#sim-canvas").getBoundingClientRect();
		return { x: canvas.x, y: canvas.y, scaleX: canvas.width, scaleY: canvas.height, ...window.__OPENPEACH_STATE__.viewport };
	})()`);
	const [bounds] = found;
	const centre = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
	if (!(bounds.width > 0 && bounds.height > 0 && centre.x >= 0 && centre.y >= 0 && centre.x < view.width && centre.y < view.height)) {
		return { ok: false, observed: `"${id}" is off-screen at ${Math.round(centre.x)},${Math.round(centre.y)} of ${view.width}x${view.height}; flows cannot scroll` };
	}
	const at = { x: view.x + centre.x * view.scaleX / view.width, y: view.y + centre.y * view.scaleY / view.height, button: "left", clickCount: 1 };
	await page.send("Input.dispatchMouseEvent", { type: "mousePressed", ...at });
	const frame = await page.evaluate("window.__OPENPEACH_STATE__.frameNumber");
	await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...at });
	await until(page, `window.__OPENPEACH_STATE__.frameNumber > ${Number(frame)}`, 1_000);
	await settle(page);
	return { ok: true, observed: "tapped" };
}

async function expectation(page, { id, label }) {
	const wanted = label === undefined ? "" : `.filter(node => node.label === ${JSON.stringify(label)})`;
	const ok = await until(page, `${matches(id)}${wanted}.length`, STEP_MS);
	const observed = await page.evaluate(`${matches(id)}.map(node => node.label)`);
	return { ok, observed: observed.length ? observed.join(" | ") : "not on screen" };
}

async function screenshot(page, out, name) {
	await settle(page);
	const { x, y, width, height } = await page.evaluate(`document.querySelector("#sim-canvas").getBoundingClientRect().toJSON()`);
	const { data } = await page.send("Page.captureScreenshot", { format: "png", clip: { x, y, width, height, scale: 1 } });
	writeFileSync(join(out, `${name}.png`), Buffer.from(data, "base64"));
	return `${name}.png`;
}

/** The first poll can land in the blank page that the navigation is replacing, which destroys its context. */
async function waitForPreview(page) {
	const ready = `window.__OPENPEACH_STATE__?.ready && window.__OPENPEACH_STATE__.skiaLoaded && document.querySelector("#sim-canvas")`;
	for (let attempt = 0; attempt < 3; attempt++) {
		try {
			if (await until(page, ready, 10_000)) return;
			break;
		} catch (error) {
			if (!/context was destroyed|Cannot find context/i.test(error.message)) throw error;
		}
	}
	throw new Stop(4, `the preview never became ready\n${[...page.problems.appErrors, ...page.problems.consoleErrors].join("\n")}`);
}

async function drive(page, url, steps, out, evidence) {
	await page.send("Runtime.enable");
	await page.send("Page.enable");
	await page.send("Emulation.setDeviceMetricsOverride", { ...LARGER_THAN_ANY_DEVICE, deviceScaleFactor: 1, mobile: false });
	await page.send("Page.navigate", { url });
	await waitForPreview(page);
	await settle(page);
	evidence.viewport = await page.evaluate("window.__OPENPEACH_STATE__.viewport");
	evidence.device = await page.evaluate("window.__OPENPEACH_STATE__.device");
	for (const [index, step] of evidence.steps.entries()) {
		const source = steps[index];
		if (source.screenshot !== undefined) {
			evidence.screenshots.push(await screenshot(page, out, source.screenshot));
			Object.assign(step, { status: "ok", observed: `${source.screenshot}.png` });
			continue;
		}
		const result = source.tap !== undefined ? await tap(page, source.tap) : await expectation(page, source.expect);
		Object.assign(step, { status: result.ok ? "ok" : "failed", observed: result.observed });
		if (!result.ok) {
			evidence.screenshots.push(await screenshot(page, out, "failure"));
			return 1;
		}
	}
	return 0;
}

const stepRecord = step => ({
	step,
	expected: step.tap !== undefined ? `"${step.tap}" can be tapped`
		: step.screenshot !== undefined ? "screenshot taken"
			: step.expect.label === undefined ? `"${step.expect.id}" on screen` : `"${step.expect.id}" shows "${step.expect.label}"`,
	status: "not run",
});

function parse(argv) {
	const [command, project, flow, ...rest] = argv;
	const flags = {};
	for (let i = 0; i < rest.length; i += 2) {
		if (!["--out", "--device"].includes(rest[i]) || !rest[i + 1]) throw new Stop(2, USAGE);
		flags[rest[i].slice(2)] = rest[i + 1];
	}
	if (command !== "run" || !project || !flow || !flags.out) throw new Stop(2, USAGE);
	return { project: resolve(project), flow: resolve(flow), out: resolve(flags.out), device: flags.device };
}

async function main(argv) {
	const { project, flow, out, device } = parse(argv);
	const app = detect(project);
	if (!app) throw new Stop(2, "not a mobile project (no react-native or expo dependency, no SwiftUI package or Xcode project): this runner does not apply; nothing was run or written");
	const openpeach = fromEnv(process.env.OPENPEACH_BIN, () => onPath("openpeach"));
	if (!openpeach) throw new Stop(3, "not run: OpenPeach was not found. Install it yourself (npm i -g @openpeach/cli, needs Bun) or set OPENPEACH_BIN");
	const chrome = fromEnv(process.env.AGENT_MODS_CHROME, findChrome);
	if (!chrome) throw new Stop(3, "not run: no Chrome, Chromium or Edge was found. Install one or set AGENT_MODS_CHROME to its program");
	const steps = readFlow(flow);
	if (existsSync(out) && (!statSync(out).isDirectory() || readdirSync(out).length)) throw new Stop(2, `--out ${out} is not empty; choose a new directory`);
	const version = await run(openpeach, ["--version"], 30_000);
	if (version.code !== 0) throw new Stop(4, `openpeach --version failed\n${version.tail}`);

	mkdirSync(out, { recursive: true });
	const evidence = {
		surface: "openpeach-web-preview", realDevice: "not run",
		openpeach: version.tail.trim(), platform: app.platform, platformSupport: app.verified ? "verified" : "unverified",
		device: device ?? "default", result: "not run",
		steps: steps.map(stepRecord), appErrors: [], consoleErrors: [], screenshots: [],
		preview: "preview", serve: "openpeach share preview --serve (run in this directory)",
	};
	let server, page, profile;
	const deadline = new AbortController();
	const cleanup = () => {
		page?.close();
		for (const child of children) killTree(child);
		server?.close();
		server?.closeAllConnections();
		if (profile) rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
	};
	const interrupted = signal => {
		cleanup();
		process.stderr.write(`mobile: interrupted by ${signal}\n`);
		process.exit(4);
	};
	for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(signal, interrupted);
	let timer;
	try {
		const built = await run(openpeach, ["build", project, "--out", join(out, "preview"), ...(device ? ["--device", device] : [])], BUILD_MS);
		if (built.code !== 0 || !existsSync(join(out, "preview", "index.html"))) throw new Stop(4, `openpeach build failed (exit ${built.code})\n${built.tail}`);
		server = await serve(join(out, "preview"));
		profile = mkdtempSync(join(tmpdir(), "agent-mods-mobile-"));
		timer = setTimeout(() => {
			deadline.abort();
			for (const child of children) killTree(child);
		}, BROWSER_MS);
		page = await connect(chrome, profile, deadline.signal);
		const code = await drive(page, `http://127.0.0.1:${server.address().port}/`, steps, out, evidence);
		evidence.result = code ? "failed" : "passed";
		return code;
	} catch (error) {
		evidence.result = "tool error";
		evidence.toolError = String(error.message).slice(-4000);
		throw error instanceof Stop ? error : new Stop(4, error.stack);
	} finally {
		clearTimeout(timer);
		Object.assign(evidence, page?.problems);
		cleanup();
		for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.removeListener(signal, interrupted);
		writeFileSync(join(out, "evidence.json"), `${JSON.stringify(evidence, null, 2)}\n`);
		const failed = evidence.steps.find(step => step.status === "failed");
		process.stdout.write(`${evidence.result}${failed ? `: ${failed.expected}; observed ${failed.observed}` : ""}\nevidence: ${join(out, "evidence.json")} (web preview; real device not run)\n`);
	}
}

try {
	process.exitCode = await main(process.argv.slice(2));
} catch (error) {
	process.stderr.write(`mobile: ${error.message}\n`);
	process.exitCode = error instanceof Stop ? error.code : 4;
}
