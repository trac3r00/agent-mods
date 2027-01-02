import { createHash, randomUUID } from "node:crypto";
import { createReadStream, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { posixShell, shellQuote as quote } from "../../shared/shell.ts";
import type { RunnerEntry } from "./config.ts";
import { type Exec, remoteArgv, runRemote } from "./remote.ts";

const block = 4 * 1024 * 1024;
const timeoutMs = 600_000;

interface Transfer {
	readonly label: string;
	readonly source: string;
	readonly consume: string;
}

class TransferError extends Error {
	constructor(label: string, detail: string) {
		super(`${label} failed: ${detail}`);
	}
}

async function digest(path: string) {
	const hash = createHash("sha256");
	for await (const chunk of createReadStream(path)) hash.update(chunk);
	return hash.digest("hex");
}

export function transfers(runner: RunnerEntry, exec: Exec) {
	async function copy(direction: "send" | "receive", { label, source, consume }: Transfer) {
		const checked = async (pending: ReturnType<Exec>) => {
			const result = await pending;
			if (result.code !== 0) throw new TransferError(label, `exit ${result.code}: ${result.stderr.trim()}`);
			return result.stdout;
		};
		const local = (script: string) => checked(exec([posixShell("bash"), "-eo", "pipefail", "-c", script], { timeoutMs }));
		const remote = (script: string) => checked(runRemote(runner, `set -eu; umask 077; ${script}`, exec, { timeoutMs }));
		const hc = (script: string) => remoteArgv(runner, script, { input: "", timeoutMs }).map(quote).join(" ");
		const dir = mkdtempSync(join(tmpdir(), "runner-transfer-"));
		const path = join(dir, "data");
		const file = quote(path);
		const stage = `"$HOME"/.omo-transfer-${randomUUID()}`;
		const data = `${stage}/data`;
		const checksum = `if command -v sha256sum >/dev/null; then sha256sum < ${data}; else shasum -a 256 < ${data}; fi`;
		try {
			if (direction === "send") await local(`( ${source} ) > ${file}`);
			else writeFileSync(path, "", { mode: 0o600 });
			try {
				if (direction === "send") {
					const size = statSync(path).size;
					await remote(`mkdir ${stage}; : > ${data}`);
					const append = hc(`cat >> ${data}`);
					for (let i = 0; i * block < size; i++) {
						await local(`dd if=${file} bs=${block} skip=${i} count=1 | ${append}`);
					}
					const hash = await digest(path);
					await remote(`sum=$(${checksum}); test "\${sum%% *}" = ${hash} || { echo 'checksum mismatch' >&2; exit 1; }; ( ${consume} ) < ${data}`);
					return size;
				}
				const metadata = await remote(`mkdir ${stage}; bash -eo pipefail -c ${quote(source)} > ${data}; wc -c < ${data}; ${checksum}`);
				const match = /^\s*(\d+)\s+([a-f0-9]{64})\s+\*?-\s*$/.exec(metadata);
				const size = Number(match?.[1]);
				if (!match || !Number.isSafeInteger(size)) throw new TransferError(label, "invalid size or checksum");
				for (let i = 0; i * block < size; i++) {
					const read = hc(`dd if=${data} bs=${block} skip=${i} count=1`);
					await local(`${read} >> ${file}`);
					if (statSync(path).size !== Math.min(size, (i + 1) * block)) throw new TransferError(label, "incorrect chunk size");
				}
				if (await digest(path) !== match[2]) throw new TransferError(label, "checksum mismatch");
				await local(`( ${consume} ) < ${file}`);
				return size;
			} finally {
				await remote(`rm -rf -- ${stage}`);
			}
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}
	return {
		send: (transfer: Transfer) => copy("send", transfer),
		receive: (transfer: Transfer) => copy("receive", transfer),
	};
}
