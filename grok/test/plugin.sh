#!/bin/sh
set -eu
plugin=$(cd "$(dirname "$0")/.." && pwd -P)
cli=$(command -v grok)
home=$(mktemp -d)
trap 'rm -rf "$home"; test ! -e "$home"' EXIT
cd "$home"
run() {
	env -i HOME="$home" USERPROFILE="$home" PATH="$PATH" "$cli" "$@"
}
check() {
	run inspect --json | EXPECT_STATE="$1" node -e '
		const assert = require("node:assert/strict");
		const { skills, agents } = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
		const ours = item => item.source.plugin_name === "mods";
		const enabled = process.env.EXPECT_STATE === "enabled";
		assert.deepEqual(skills.filter(ours).filter(s => s.userInvocable).map(s => s.name).sort(),
			enabled ? ["max-build", "max-qa", "max-test"] : []);
		assert.deepEqual(agents.filter(ours).map(a => a.name), enabled ? ["mods:gate-reviewer"] : []);
	'
}
check absent
run plugin validate "$plugin"
run plugin install "$plugin" --trust
run plugin details mods
check enabled
run plugin disable mods
check disabled
run plugin enable mods
check enabled
run plugin uninstall mods --confirm
check absent
echo "PASS: Grok plugin discovery, disable, enable and removal"
