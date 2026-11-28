#!/usr/bin/env bash
set -euo pipefail
app_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
profile="${SIMPBROWSER_PROFILE:-${XDG_CONFIG_HOME:-$HOME/.config}/simpbrowser}"
if [[ "$#" -eq 0 ]]; then set -- https://www.youtube.com/; fi
exec "$app_dir/chrome" --user-data-dir="$profile" --no-first-run "$@"
