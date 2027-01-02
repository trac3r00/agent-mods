import { mkdirSync, readdirSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { posixShell, quoteRemotePath, shellQuote } from "../../shared/shell.ts";
import { assertDispatchable, type RunnerEntry, remoteHome, remoteSrcDir } from "./config.ts";
import { type Exec, defaultExec, runRemote } from "./remote.ts";
import { transfers } from "./transfer.ts";

export interface RepoInfo {
	cwd: string;
	name: string;
	origin: string;
	branch: string;
	head: string;
	upstream?: string;
	remoteDir: string;
}

export function bash(exec: Exec, script: string, options: { cwd?: string; input?: string; timeoutMs?: number } = {}) {
	const cd = options.cwd ? `cd ${quote(options.cwd)} && ` : "";
	return exec([posixShell("bash"), "-o", "pipefail", "-c", cd + script], options);
}

export async function must(promise: ReturnType<Exec>, what: string): Promise<string> {
	const result = await promise;
	if (result.code !== 0) throw new Error(`${what} failed (${result.code}): ${result.stderr.trim().split("\n").slice(-6).join("\n")}`);
	return result.stdout;
}

export async function repoInfo(repo: string, runner: RunnerEntry, exec: Exec = defaultExec): Promise<RepoInfo> {
	const cwd = resolve(repo);
	const git = (args: string) => bash(exec, `git ${args}`, { cwd });
	const origin = (await git("remote get-url origin")).stdout.trim();
	const branch = (await must(git("rev-parse --abbrev-ref HEAD"), "git rev-parse")).trim();
	const head = (await must(git("rev-parse HEAD"), "git rev-parse HEAD")).trim();
	const upstream = (await git("rev-parse --abbrev-ref --symbolic-full-name @{u}")).stdout.trim();
	const name = basename(cwd);
	return { cwd, name, origin, branch, head, ...(upstream ? { upstream } : {}), remoteDir: `${remoteSrcDir(runner)}/${name}` };
}

export interface PushResult extends RepoInfo {
	diffBytes: number;
	bundled: boolean;
}

export async function pushRepo(repo: string, runner: RunnerEntry, exec: Exec = defaultExec, log: (line: string) => void = () => undefined): Promise<PushResult> {
	assertDispatchable(runner);
	const r = await repoInfo(repo, runner, exec);
	if (!r.origin) throw new Error(`${r.cwd} has no origin remote; the runner needs a clone source`);
	log(`push ${r.name} (${r.branch} @ ${r.head.slice(0, 7)}) -> ${runner.name}:${r.remoteDir}`);
	const srcDir = quoteRemotePath(remoteSrcDir(runner));
	const remoteDir = quoteRemotePath(r.remoteDir);
	await must(
		runRemote(runner, `set -e; mkdir -p ${srcDir}; if [ ! -d ${remoteDir}/.git ]; then gh auth setup-git >/dev/null 2>&1 || true; git clone -q ${quote(r.origin)} ${remoteDir}; fi; cd ${remoteDir}; git remote set-url origin ${quote(r.origin)}; git fetch -q origin || true`, exec, { timeoutMs: 600_000 }),
		"remote clone/fetch",
	);
	const have = (await must(runRemote(runner, `cd ${remoteDir} && git cat-file -e ${quote(`${r.head}^{commit}`)} 2>/dev/null && echo yes || echo no`, exec), "check remote HEAD")).trim();
	const { send } = transfers(runner, exec);
	const cwd = `cd ${quote(r.cwd)};`;
	let bundled = false;
	if (have !== "yes") {
		const range = r.upstream ? quote(`${r.upstream}..HEAD`) : "HEAD";
		const receive = `set -e; b=$(mktemp); trap 'rm -f "$b"' EXIT; cat > "$b"; cd ${remoteDir}; git fetch -q "$b" HEAD`;
		await send({
			label: "git bundle",
			source: `${cwd} b=$(mktemp); trap 'rm -f "$b"' EXIT; git bundle create -q "$b" ${range} 2>/dev/null || git bundle create -q "$b" --all; cat "$b"`,
			consume: receive,
		});
		bundled = true;
	}
	await must(runRemote(runner, `cd ${remoteDir} && git checkout -q -f -B ${quote(r.branch)} ${r.head} && git clean -qfd -e .omo`, exec), "remote checkout");
	const diffBytes = await send({
		label: "apply diff",
		source: `${cwd} git diff --binary HEAD`,
		consume: `cd ${remoteDir}; git apply --allow-empty --whitespace=nowarn`,
	});
	await send({
		label: "copy untracked files",
		source: `${cwd} { git ls-files --others --exclude-standard -z && if [ -d .omo ]; then printf '.omo\\0'; fi; } | COPYFILE_DISABLE=1 tar -czf - --null -T -`,
		consume: `cd ${remoteDir}; tar -xzf -; find . -name '._*' -not -path './node_modules/*' -delete`,
	});
	await runRemote(runner, `cd ${remoteDir} && export PATH=${quoteRemotePath(`${remoteHome(runner)}/.bun/bin`)}:$PATH && if [ -f bun.lock ] || [ -f bun.lockb ]; then bun install --frozen-lockfile >/dev/null 2>&1 || bun install >/dev/null 2>&1 || true; fi`, exec, { timeoutMs: 600_000 });
	log(`pushed: HEAD${bundled ? " (bundled unpushed commits)" : ""}, tracked diff ${diffBytes} bytes, untracked files, .omo/ state`);
	return { ...r, diffBytes, bundled };
}

export interface PullResult {
	stagingDir: string;
	patchBytes: number;
	newCommits: number;
	sessions: number;
}

export async function pullRepo(repo: string, runner: RunnerEntry, stagingRoot: string, exec: Exec = defaultExec, now = () => new Date()): Promise<PullResult> {
	assertDispatchable(runner);
	const r = await repoInfo(repo, runner, exec);
	const stamp = now().toISOString().replace(/[:.]/g, "-");
	const dir = join(stagingRoot, `${r.name}-${stamp}`);
	mkdirSync(dir, { recursive: true });
	const { receive } = transfers(runner, exec);
	const remoteDir = quoteRemotePath(r.remoteDir);
	const save = (name: string, script: string) => receive({
		label: `receive ${name}`,
		source: `cd ${remoteDir}; ${script}`,
		consume: `cat > ${quote(join(dir, name))}`,
	});
	await receive({
		label: "receive .omo",
		source: `cd ${remoteDir}; if [ -d .omo ]; then tar -czf - .omo; else tar -czf - -T /dev/null; fi`,
		consume: `tar -xzf - -C ${quote(r.cwd)}`,
	});
	const patchBytes = await save("changes.patch", `git diff --binary ${r.head}`);
	await save("untracked.tgz", "git ls-files --others --exclude-standard -z | tar -czf - --null -T -");
	await save("new-commits.txt", `git log --oneline ${r.head}..HEAD`);
	const newCommits = Number(await must(bash(exec, `wc -l < ${quote(join(dir, "new-commits.txt"))}`), "count commits"));
	const sessionsDir = quoteRemotePath(`${remoteHome(runner)}/.omo/agent/sessions/${sessionKey(r.remoteDir)}`);
	await receive({
		label: "receive sessions",
		source: `if [ -d ${sessionsDir} ]; then cd ${sessionsDir}; tar -czf - .; else tar -czf - -T /dev/null; fi`,
		consume: `tar -xzf - -C ${quote(dir)}`,
	});
	const sessions = readdirSync(dir).filter(name => name.endsWith(".jsonl")).length;
	return { stagingDir: dir, patchBytes, newCommits, sessions };
}

export function sessionKey(absoluteDir: string): string {
	return `--${absoluteDir.replace(/^\//, "").replace(/\//g, "-")}--`;
}

export const quote = shellQuote;
