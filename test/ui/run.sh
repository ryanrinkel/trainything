#!/usr/bin/env bash
#
# The reviewer UI gates (plan-queue-ui §6: U1 layout, U2 prefetch, U3 swipe,
# U4 undo; plan-note §6: N1 the key that only types, N2 the way back;
# plan-lightbox §4: L1 the light box) in
# headless Chromium against a throwaway daemon.
#
#   pnpm test:ui                 # build, seed, run every gate
#   pnpm test:ui gate-u3.mjs     # one gate
#
# Chromium: PLAYWRIGHT_CHROMIUM, or Playwright's cache (npx playwright-core install chromium).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

TMP="$(mktemp -d)"
export TRAINYTHING_HOME="$TMP/home"
PORT="$(( 20000 + RANDOM % 20001 ))"
export TRAINYTHING_URL="http://127.0.0.1:${PORT}"

cleanup() {
  local status=$?
  if [ -f "$TRAINYTHING_HOME/server.pid" ]; then kill "$(cat "$TRAINYTHING_HOME/server.pid")" 2>/dev/null || true; fi
  if [ "$status" -ne 0 ] && [ -f "$TRAINYTHING_HOME/server.log" ]; then tail -40 "$TRAINYTHING_HOME/server.log" >&2; fi
  rm -rf "$TMP"
  exit "$status"
}
trap cleanup EXIT

pnpm build >/dev/null
bash test/ui/seed.sh
GATES=("$@")
[ ${#GATES[@]} -gt 0 ] || GATES=(gate-u1.mjs gate-u2.mjs gate-u3.mjs gate-u4.mjs gate-n1.mjs gate-n2.mjs gate-l1.mjs gate-e1.mjs)
for gate in "${GATES[@]}"; do
  node "test/ui/$gate" "$TRAINYTHING_URL"
done
