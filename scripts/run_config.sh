#!/usr/bin/env bash
# Run one configuration (A, B or Best) through Harbor on a list of task ids.
# Usage: scripts/run_config.sh <A|B|Best> <ids-file> [jobs-dir]
#   ids-file: one SWE-rebench task id per line (HELDOUT.md works: ids are read from "N. <id>:" lines)
# Needs: GEMINI_API_KEY and/or NVIDIA_API_KEY in the environment, Docker, harbor==0.28.0.
set -euo pipefail
CONFIG=$1; IDS=$2; JOBS=${3:-jobs}
ROOT=$(cd "$(dirname "$0")/.." && pwd)
PI_VERSION=1.10.0
HARBOR=${HARBOR:-harbor}                 # set HARBOR="python scratch/harbor_proxied.py" behind an HTTPS proxy
EXTRA=()
if [ -n "${HTTPS_PROXY:-}" ] && [ -n "${PROXY_CA_FILE:-}" ]; then EXTRA+=(--extra-docker-compose "$ROOT/harbor_adapter/compose-proxy.yaml"); fi
INCLUDE=()
while read -r id; do [ -n "$id" ] && INCLUDE+=(-i "swe-rebench/$id"); done < <(sed -nE 's/^[0-9]+\. *([A-Za-z0-9_.-]+):.*/\1/p; t; s/^([A-Za-z0-9_.-]+__[A-Za-z0-9_.-]+)$/\1/p' "$IDS")
case "$CONFIG" in
  A)    AGENT=(-a harbor_adapter.routed_pi:PinnedPi -m nvidia/moonshotai/kimi-k3.1-pro --ak max_turns=${MAX_TURNS:-60} --ae 'NVIDIA_API_KEY=${NVIDIA_API_KEY}') ;;
  B)    AGENT=(-a harbor_adapter.routed_pi:PinnedPi -m nvidia/nvidia/nemotron-3.5-lightning-30b-a3b --ak max_turns=${MAX_TURNS:-60} --ae 'NVIDIA_API_KEY=${NVIDIA_API_KEY}') ;;
  Best) AGENT=(-a harbor_adapter.routed_pi:RoutedPi -m router/auto --ak max_turns=${MAX_TURNS:-60} --ae 'GEMINI_API_KEY=${GEMINI_API_KEY}' --ae 'NVIDIA_API_KEY=${NVIDIA_API_KEY}' --ae "ROUTER_ENGINE=${ROUTER_ENGINE:-rules}") ;;
  *) echo "config must be A, B or Best" >&2; exit 2 ;;
esac
cd "$ROOT"
PYTHONPATH="$ROOT${PYTHONPATH:+:$PYTHONPATH}" $HARBOR run -d swe-rebench/swe-rebench-leaderboard "${INCLUDE[@]}" \
  "${AGENT[@]}" --ak version=$PI_VERSION --skip-credential-checks \
  -n "${N_CONCURRENT:-3}" -y -o "$JOBS" --job-name "$CONFIG-$(date -u +%Y%m%dT%H%M%S)" "${EXTRA[@]}"
