#!/usr/bin/env bash
set -euo pipefail
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$script_dir"
mkdir -p logs
trap 'code=$?; printf "%s\n" "$code" > linux-checks.exitcode' EXIT
printf 'running\n' > linux-checks.exitcode
if (( $(node -p 'Number(process.versions.node.split(".")[0])') < 24 )); then
  echo 'Node.js 24+ is required' >&2; exit 2
fi
node smoke-test.mjs --release > logs/linux-smoke-tests.log 2>&1
node test-youtube.mjs --release --live "$@" > logs/linux-feature-tests.log 2>&1
