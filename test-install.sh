#!/bin/sh
set -eu
root=$(cd "$(dirname "$0")" && pwd -P)
sandbox=$(mktemp -d "${TMPDIR:-/tmp}/agent-mods.XXXXXXXX")
trap 'rm -rf "$sandbox"' EXIT
trap 'exit 1' INT TERM
mkdir "$sandbox/bundle"
cp "$root/agent-mods" "$root/agent-mods.mjs" "$root/install.sh" "$sandbox/bundle/"
ln -s "$root/claude" "$sandbox/bundle/claude"
mkdir -p "$sandbox/bundle/dist/bin"
ln -s "$root/dist/src" "$sandbox/bundle/dist/src"
cp "$root/package.json" "$sandbox/bundle/"
cat > "$sandbox/bundle/dist/bin/agent-mods.js" <<'CLI'
import { appendFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
const [action, ...argv] = process.argv.slice(2);
if (action === "setup" && argv[0] === "--replace") {
  const root = resolve(import.meta.dirname, "../..");
  writeFileSync(join(process.env.HOME, ".omo/agent/settings.json"), JSON.stringify({ packages: [root] }));
  appendFileSync(join(process.env.HOME, "events"), "omo\n");
} else if (action === "doctor" && argv[0] === "--json") process.exitCode = Number(process.env.DOCTOR_EXIT || 0);
else if (action === "echo") console.log(argv.join("\n"));
else if (action === "reject") process.exitCode = 17;
else process.exitCode = 2;
CLI
root=$sandbox/bundle
real_bun=$(command -v bun)
export real_bun
unset CLAUDE_CONFIG_DIR AGENT_MODS_BIN_DIR AGENT_MODS_DIR
unset OMO_HOME OMO_CODING_AGENT_DIR SENPI_CODING_AGENT_DIR OMO_CODING_AGENT_SESSION_DIR
mkdir "$sandbox/bin"
export PATH="$sandbox/bin:$PATH"
for name in bun omo claude; do
	cat > "$sandbox/bin/$name" <<'STUB'
#!/bin/sh
set -eu
case "${0##*/}:$1" in
	bun:install) exit 0 ;;
	bun:*) exec "$real_bun" "$@" ;;
	omo:--version|claude:--version) echo '1.2.3' ;;
	omo:whoami) echo 'private-device-name' ;;
	claude:auth) echo '{"loggedIn":true,"email":"private-account-name"}' ;;
	claude:plugin)
		echo claude >> "$HOME/events"
		echo '[{"id":"mods@skills-dir","enabled":true,"errors":[]}]' ;;
	*) exit 1 ;;
esac
STUB
	chmod +x "$sandbox/bin/$name"
done
for choice in 1 2 3; do
	export HOME="$sandbox/home $choice"
	mkdir -p "$HOME/.omo/agent/sessions"
	export PATH="$HOME/.local/bin:$sandbox/bin:$PATH"
	[ "$("$root/agent-mods" status)" = none ]
	if "$root/agent-mods" doctor --json; then exit 1; fi
	"$root/agent-mods" update
	[ ! -e "$HOME/events" ]
	printf '%s\n' "$choice" | "$root/install.sh"
	case $choice in 1) expected=omo ;; 2) expected=claude ;; 3) expected=both ;; esac
	cli=$HOME/.local/bin/agent-mods
	[ "$("$cli" status)" = "$expected" ]
	mv "$HOME/events" "$HOME/installed"
	"$cli" update
	cmp "$HOME/installed" "$HOME/events"
	[ "$("$cli" status)" = "$expected" ]
	report=$("$cli" doctor --json)
	case "$report" in *private-*) exit 1 ;; esac
	if [ "$choice" != 2 ]; then
		literal="x;\$HOME"
		[ "$("$cli" omo echo 'one two' "$literal" --flag)" = "$(printf '%s\n' 'one two' "$literal" --flag)" ]
		code=0
		"$cli" omo reject || code=$?
		[ "$code" = 17 ]
		if DOCTOR_EXIT=1 "$cli" doctor --json; then exit 1; fi
	else
		if "$cli" omo --version; then exit 1; fi
	fi
	if [ "$choice" != 1 ]; then
		"$cli" claude status
	else
		if "$cli" claude status; then exit 1; fi
	fi
	case $choice in
		1) [ ! -e "$HOME/.claude/skills/mods" ] ;;
		2) [ ! -e "$HOME/.omo/agent/settings.json" ] ;;
		3) [ -x "$HOME/.local/bin/agent-mods" ] && [ -L "$HOME/.claude/skills/mods" ] ;;
	esac
	[ "$(ls -A "$HOME/.local/bin")" = agent-mods ]
	if [ "$choice" = 3 ]; then
		"$cli" claude uninstall
		[ "$("$cli" status)" = omo ]
		[ "$("$cli" omo echo kept)" = kept ]
	fi
done
export HOME="$sandbox/standalone"
mkdir -p "$HOME/.omo/agent" "$sandbox/relative"
cat > "$sandbox/bin/git" <<'STUB'
#!/bin/sh
set -eu
case "$1" in
	clone) cp -R "$5" "$6" ;;
	describe) echo fixture ;;
	*) exit 1 ;;
esac
STUB
chmod +x "$sandbox/bin/git"
(cd "$sandbox/relative" && sh "$root/install.sh" --repo "$root" --dir "./local copy")
[ "$("$HOME/.local/bin/agent-mods" status)" = omo ]
[ "$("$HOME/.local/bin/agent-mods" omo echo relative)" = relative ]
if "$root/install.sh" unknown; then exit 1; fi
echo 'Install and update checks passed.'
