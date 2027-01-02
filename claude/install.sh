#!/bin/sh
set -eu
exec "$(cd "$(dirname "$0")/.." && pwd -P)/agent-mods" install claude "$@"
