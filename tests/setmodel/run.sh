#!/usr/bin/env bash
# Needs GEMINI_API_KEY. Uses two Gemini models so only one key is needed.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); WORK=$(mktemp -d); cd "$WORK"
export SETMODEL_LOG="$HERE/RESULT.txt" SETMODEL_TO_PROVIDER=google SETMODEL_TO_MODEL=gemini-3.8-flash
echo "Pi $(pi --version) — $(date -u +%FT%TZ) — start model google/gemini-3.5-flash-lite" > "$SETMODEL_LOG"
pi -p --no-session --provider google --model gemini-3.5-flash-lite -e "$HERE/switch-mid-run.ts" \
  "Use the bash tool to run 'echo one'. Then use the bash tool to run 'echo two'. Then reply with the word done." < /dev/null >> "$SETMODEL_LOG" 2>&1 || true

# Second run: same switch, with the routed-harness plugin loaded (its Gemini signature patch is active).
echo "--- with plugin/src/gemini-compat.ts active ---" >> "$SETMODEL_LOG"
ROUTER_TRACE_DIR="$WORK/traces" pi -p --no-session --provider google --model gemini-3.5-flash-lite -e "$HERE/switch-mid-run.ts" -e "$HERE/../../plugin" \
  "Use the bash tool to run 'echo one'. Then use the bash tool to run 'echo two'. Then reply with the word done." < /dev/null >> "$SETMODEL_LOG" 2>&1 || true
cat "$SETMODEL_LOG"
