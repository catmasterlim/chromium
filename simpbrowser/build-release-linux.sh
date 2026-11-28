#!/usr/bin/env bash
set -euo pipefail
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
src_dir="$(cd "$script_dir/.." && pwd)"
cd "$src_dir"
mkdir -p "$script_dir/logs"
status="$script_dir/linux-build.exitcode"
trap 'code=$?; printf "%s\n" "$code" > "$status"' EXIT
printf 'configuring\n' > "$status"
if [[ "$(uname -s)" != Linux || "$(uname -m)" != x86_64 ]]; then
  echo 'This helper builds Linux x86-64 on Linux x86-64.' >&2; exit 2
fi
if [[ "$#" -gt 1 || ( "$#" -eq 1 && "$1" != --configure-only ) ]]; then
  echo 'Usage: build-release-linux.sh [--configure-only]' >&2; exit 2
fi
if [[ -n "${SIMPBROWSER_DEPOT_TOOLS:-}" ]]; then
  export PATH="$SIMPBROWSER_DEPOT_TOOLS:$PATH"
fi
export DEPOT_TOOLS_UPDATE=0
command -v gn >/dev/null
command -v autoninja >/dev/null
jobs="${SIMPBROWSER_JOBS:-4}"
[[ "$jobs" =~ ^[1-9][0-9]*$ ]] || { echo 'Invalid SIMPBROWSER_JOBS' >&2; exit 2; }
args='is_debug=false is_component_build=false is_official_build=false symbol_level=0 blink_symbol_level=0 v8_symbol_level=0 dcheck_always_on=false target_cpu="x64" proprietary_codecs=true ffmpeg_branding="Chrome" chrome_pgo_phase=0'
gn gen out/ReleaseLinux --fail-on-unused-args --args="$args" > "$script_dir/logs/linux-configure.log" 2>&1
if [[ "${1:-}" == --configure-only ]]; then exit 0; fi
printf 'running\n' > "$status"
autoninja -C out/ReleaseLinux -j "$jobs" chrome chrome_sandbox > "$script_dir/logs/linux-build.log" 2>&1
