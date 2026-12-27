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
cat > "$sandbox/bundle/dist/bin/agent-mods.js" <<'STUB'
const [action, ...args] = process.argv.slice(2);
if (action === "doctor") process.exit(args[0] === "--json" ? Number(process.env.DOCTOR_EXIT ?? 0) : 1);
if (action === "echo") console.log(args.join("\n"));
else process.exit(17);
STUB
root=$sandbox/bundle
real_bun=$(command -v bun)
export real_bun
unset CLAUDE_CONFIG_DIR AGENT_MODS_BIN_DIR CLAUDE_MODS_BIN_DIR AGENT_MODS_DIR
unset OMO_HOME OMO_CODING_AGENT_DIR SENPI_CODING_AGENT_DIR OMO_CODING_AGENT_SESSION_DIR
mkdir "$sandbox/bin"
export PATH="$sandbox/bin:$PATH"
for name in bun omo claude; do
	cat > "$sandbox/bin/$name" <<'STUB'
#!/bin/sh
set -eu
case "${0##*/}:$1" in
	bun:install) exit 0 ;;
	bun:*/dist/bin/agent-mods.js)
		cli=$1
		shift
		[ "$1 $2" = "setup --replace" ]
		printf '{"packages":["%s"]}' "${cli%/dist/bin/agent-mods.js}" > "$HOME/.omo/agent/settings.json"
		echo omo >> "$HOME/events" ;;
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
	mkdir -p "$HOME/.local/bin"
	ln -s "$HOME/.omo/mods/omo-mods/agent-mods" "$HOME/.local/bin/agent-mods"
	printf '#!/bin/sh\nexec bun "/x/dist/bin/omo-mods.js" "$@"\n' > "$HOME/.local/bin/omo-mods"
	printf '%s\n' "$choice" | "$root/install.sh"
	[ "$choice" = 2 ] || [ ! -e "$HOME/.local/bin/omo-mods" ]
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
		[ "$("$cli" echo direct)" = direct ]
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
		2) [ "$("$cli" status)" = claude ] && [ ! -e "$HOME/.omo/agent/settings.json" ] ;;
		3) [ -x "$HOME/.local/bin/agent-mods" ] && [ -L "$HOME/.claude/skills/mods" ] ;;
	esac
done
if "$root/install.sh" unknown; then exit 1; fi
echo 'Install and update checks passed.'
