#!/bin/sh
set -eu
# shellcheck disable=SC3040 # slop-ok: Older /bin/sh implementations lack pipefail.
(set -o pipefail) 2>/dev/null && set -o pipefail

if [ "${AGENT_MODS_BUNDLED:-}" != 1 ] && [ -f "$0" ]; then
	bundle=$(cd "$(dirname "$0")" && pwd -P)
	case "${1:-}" in
		''|omo|claude|both|1|2|3)
			if [ -x "$bundle/agent-mods" ]; then exec "$bundle/agent-mods" install "$@"; fi ;;
	esac
fi
REPO="${AGENT_MODS_REPO:-trac3r00/agent-mods}"
REF="${AGENT_MODS_REF:-main}"
DIR="${AGENT_MODS_DIR:-$HOME/.omo/mods/agent-mods}"
BIN_DIR="${AGENT_MODS_BIN_DIR:-$HOME/.local/bin}"
UNINSTALL=0

usage() {
	printf '%s\n' \
		'Install agent-mods from a checkout: ./install.sh [omo|claude|both]' \
		'Update installed components: agent-mods update' \
		'Standalone OmO install: curl -fsSL https://raw.githubusercontent.com/trac3r00/agent-mods/main/install.sh | sh' \
		'Usage: sh install.sh [--ref BRANCH|TAG] [--dir PATH] [--repo OWNER/NAME|URL|PATH] [--uninstall]' \
		'Environment: AGENT_MODS_REPO, AGENT_MODS_REF, AGENT_MODS_DIR, AGENT_MODS_BIN_DIR'
}

while [ $# -gt 0 ]; do
	case "$1" in
		--ref|--dir|--repo)
			case "${2:-}" in
				''|-*) usage >&2; exit 2 ;;
			esac
			;;
	esac
	case "$1" in
		--ref) REF="$2"; shift 2 ;;
		--dir) DIR="$2"; shift 2 ;;
		--repo) REPO="$2"; shift 2 ;;
		--uninstall) UNINSTALL=1; shift ;;
		-h|--help) usage; exit 0 ;;
		*) echo "agent-mods install: unknown option $1" >&2; exit 2 ;;
	esac
done

say() { printf 'agent-mods: %s\n' "$*"; }
die() { printf 'agent-mods: %s\n' "$*" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || die "$1 is required ($2)"; }

case "$(uname -s)" in
	MINGW*|MSYS*|CYGWIN*) WINDOWS=1; DIR=$(cygpath -m "$DIR"); BIN_DIR=$(cygpath -u "$BIN_DIR") ;;
	*) WINDOWS=0 ;;
esac

need git "to fetch agent-mods"
need omo "install OmO first: https://github.com/code-yeongyu/oh-my-openagent"
if command -v bun >/dev/null 2>&1; then
	RUNTIME="$(command -v bun)"
elif command -v node >/dev/null 2>&1 && [ "$(node -p 'process.versions.node.split(".")[0]')" -ge 24 ]; then
	RUNTIME="$(command -v node)"
else
	die "Node.js 24+ or Bun is required to run the agent-mods CLI"
fi

if [ "$UNINSTALL" = 1 ]; then
	if [ -d "$DIR" ]; then
		registered=$(cd "$DIR" && pwd -P)
		[ "$WINDOWS" = 0 ] || registered=$(cygpath -w "$registered")
		omo remove "$registered" || true
	fi
	say "unregistered $DIR from OmO. The shared agent-mods launcher is kept."
	say "The checkout and your data (~/.omo/agent/agent-mods) are kept; delete them by hand if you want them gone."
	exit 0
fi

clone() {
	case "$REPO" in
		/*|.*|~*|[A-Za-z]:[/\\]*|*://*|git@*) git clone --quiet --branch "$REF" "$REPO" "$DIR"; return ;;
	esac
	if GIT_TERMINAL_PROMPT=0 git clone --quiet --branch "$REF" "https://github.com/$REPO.git" "$DIR" 2>/dev/null; then return; fi
	if command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then
		gh repo clone "$REPO" "$DIR" -- --quiet --branch "$REF" && return
	fi
	GIT_SSH_COMMAND="ssh -o BatchMode=yes" git clone --quiet --branch "$REF" "git@github.com:$REPO.git" "$DIR" && return
	die "could not clone $REPO ($REF). For a private repository run 'gh auth login' first, or set up an SSH key for GitHub."
}

if [ "${AGENT_MODS_BUNDLED:-}" = 1 ]; then
	DIR=$(cd "$(dirname "$0")" && pwd -P)
	say "using bundled component at $DIR"
elif [ -e "$DIR/.git" ] && git -C "$DIR" rev-parse --git-dir >/dev/null 2>&1; then
	say "updating $DIR"
	if [ "$(git -C "$DIR" config --bool core.bare 2>/dev/null)" = true ]; then
		g() { git --git-dir="$DIR/.git" --work-tree="$DIR" "$@"; }
	else
		g() { git -C "$DIR" "$@"; }
	fi
	current=$(g symbolic-ref --quiet --short HEAD 2>/dev/null || echo "")
	if [ "$current" != "$REF" ] && [ -n "$(g status --porcelain --untracked-files=no)" ]; then
		die "$DIR is on ${current:-a detached HEAD} with uncommitted changes; commit or stash them (or pass --dir for a separate install), then run this again"
	fi
	if g ls-remote --exit-code --heads origin "refs/heads/$REF" >/dev/null; then
		g fetch --quiet --no-tags origin "refs/heads/$REF"
		if g show-ref --verify --quiet "refs/heads/$REF"; then
			g merge-base --is-ancestor "refs/heads/$REF" FETCH_HEAD ||
				die "$DIR has local commits that block a fast-forward; resolve them, then run this again"
			g checkout --quiet "$REF" --
		else
			g checkout --quiet --no-track -b "$REF" FETCH_HEAD
		fi
		g -c merge.autostash=false merge --quiet --ff-only FETCH_HEAD ||
			die "$DIR has local changes that block a fast-forward; resolve them, then run this again"
	else
		g fetch --quiet --no-tags origin "refs/tags/$REF"
		g checkout --quiet --detach FETCH_HEAD
	fi
elif [ -e "$DIR" ]; then
	die "$DIR exists and is not a git checkout; move it aside or pass --dir"
else
	say "installing into $DIR"
	mkdir -p "$(dirname "$DIR")"
	clone
fi

DIR=$(cd "$DIR" && pwd -P)
[ -x "$DIR/agent-mods" ] && [ -f "$DIR/agent-mods.mjs" ] && [ -f "$DIR/dist/bin/agent-mods.js" ] || die "$DIR has no built agent-mods launcher; is $REF an agent-mods release branch?"

if command -v bun >/dev/null 2>&1; then
	(cd "$DIR" && bun install --production --frozen-lockfile --registry https://registry.npmjs.org/ >/dev/null) || (cd "$DIR" && bun install --production --registry https://registry.npmjs.org/ >/dev/null)
elif command -v npm >/dev/null 2>&1; then
	(cd "$DIR" && npm install --omit=dev --no-audit --no-fund --registry https://registry.npmjs.org/ >/dev/null)
else
	die "bun or npm is required to install agent-mods' runtime dependency"
fi

mkdir -p "$BIN_DIR"
launcher=$BIN_DIR/agent-mods
if [ "${AGENT_MODS_BUNDLED:-}" != 1 ]; then
	if [ -L "$launcher" ]; then
		case "$(readlink "$launcher")" in
			"$DIR/agent-mods") ;;
			*/omo-mods/agent-mods) rm "$launcher" ;;
			*) die "refusing to overwrite $launcher" ;;
		esac
	fi
	if [ "$WINDOWS" = 0 ]; then
		if [ ! -L "$launcher" ]; then
			[ ! -e "$launcher" ] || die "refusing to overwrite $launcher"
			ln -s "$DIR/agent-mods" "$launcher"
		fi
	elif [ ! -L "$launcher" ]; then
		shell_quote() {
			printf "'"
			printf '%s' "$1" | sed "s/'/'\\\\''/g"
			printf "'"
		}
		if [ -e "$launcher" ]; then
			grep -Fq "$(shell_quote "$DIR/agent-mods.mjs")" "$launcher" || die "refusing to overwrite $launcher"
		fi
		{
			printf '#!/bin/sh\nexec '
			shell_quote "$RUNTIME"
			printf ' '
			shell_quote "$DIR/agent-mods.mjs"
			printf ' "$@"\n'
		} > "$launcher"
	fi
fi
if [ "$WINDOWS" = 1 ]; then
	home=$(cygpath -w "$USERPROFILE")
	ascii_when_possible() { # slop-ok: cmd.exe reads batch files in the console code page, which cannot spell every user name
		path=$(cygpath -w "$1")
		case "$path" in
			"$home"\\*) printf '%%USERPROFILE%%%s' "${path#"$home"}" ;;
			*) printf '%s' "$path" ;;
		esac
	}
	printf '@"%s" "%s" %%*\r\n' "$(ascii_when_possible "$RUNTIME")" "$(ascii_when_possible "$DIR/agent-mods.mjs")" > "$BIN_DIR/agent-mods.cmd"
fi
for old in omo-mods omo-mods.cmd; do # the command's name before the rename
	if grep -q 'dist[/\\]bin[/\\]omo-mods\.js' "$BIN_DIR/$old" 2>/dev/null; then rm "$BIN_DIR/$old"; fi
done
"$RUNTIME" "$DIR/dist/bin/agent-mods.js" setup --replace

case ":$PATH:" in
	*":$BIN_DIR:"*) ;;
	*)
		case "${SHELL:-}" in
			*/zsh) profile=.zshrc ;;
			*/bash) profile=.bashrc ;;
			*) profile=.profile ;;
		esac
		if [ "$WINDOWS" = 1 ]; then
			say "add $(cygpath -w "$BIN_DIR") to your user Path to use the agent-mods command (Settings > System > About > Advanced system settings > Environment Variables)"
		else
			say "add $BIN_DIR to PATH to use the agent-mods command (e.g. echo 'export PATH=\"$BIN_DIR:\$PATH\"' >> ~/$profile)"
		fi
		;;
esac
say "done: $(cd "$DIR" && git describe --tags --always 2>/dev/null) at $DIR. Restart OmO (or /reload) to load it; /mods opens the console."
