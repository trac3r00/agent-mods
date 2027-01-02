import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { defaultExec } from "../src/modules/runner/remote.ts";
import { transfers } from "../src/modules/runner/transfer.ts";

const fake = `#!/bin/bash
set -eu
test "$1" = exec
input=no
while [ "$1" != -- ]; do
  if [ "$1" = -i ]; then input=yes; fi
  shift
done
shift
in=$(mktemp)
out=$(mktemp)
trap 'rm -f "$in" "$out"' EXIT
if [ "$input" = yes ]; then cat > "$in"; fi
test "$(wc -c < "$in")" -le 8388608
if [ "$FAULT" = send ] && [ -s "$in" ]; then printf xxxx > "$in"; fi
"$@" < "$in" > "$out"
if [ "$FAULT" = receive ] && [ "$input" = yes ]; then exit 0; fi
head -c 8388608 "$out"
`;

function fixture(t, fault = "") {
	const root = mkdtempSync(join(tmpdir(), "hc-test-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const home = join(root, "host's home");
	mkdirSync(home);
	writeFileSync(join(root, "hc"), fake, { mode: 0o700 });
	writeFileSync(join(root, "ssh"), "#!/bin/sh\nexit 99\n", { mode: 0o700 });
	const env = { HOME: home, PATH: `${root}:/bin:/usr/bin`, TMPDIR: root, FAULT: fault };
	const exec = (argv, options) => defaultExec(argv, { ...options, env });
	return { home, ...transfers({ name: "fixture" }, exec) };
}

if (process.platform !== "win32") {
	test("binary data larger than hc's request and response limits round-trips intact", async t => {
		const { home, send, receive } = fixture(t);
		const bytes = randomBytes(9 * 1024 * 1024 + 1);
		writeFileSync(join(home, "input"), bytes);
		await send({ label: "upload", source: 'cat "$HOME/input"', consume: 'cat > "$HOME/remote"' });
		await receive({ label: "download", source: 'cat "$HOME/remote"', consume: 'cat > "$HOME/output"' });
		assert.deepEqual(readFileSync(join(home, "output")), bytes);
		assert.deepEqual(readdirSync(home).sort(), ["input", "output", "remote"]);
	});

	for (const fault of ["send", "receive"]) {
		test(`${fault}: silent damage prevents consumption and releases staging`, async t => {
			const transport = fixture(t, fault);
			await assert.rejects(transport[fault]({
				label: fault,
				source: "printf data",
				consume: 'cat > "$HOME/published"',
			}), fault === "send" ? /checksum/ : /chunk size/);
			assert.deepEqual(readdirSync(transport.home), []);
		});
	}
}
