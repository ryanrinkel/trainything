#!/usr/bin/env bash
#
# The reviewer UI gates (U1 layout, U2 prefetch, U3 swipe,
# U4 undo; N1 the key that only types, N2 the way back;
# L1 the light box) in
# headless Chromium against a throwaway daemon, then the website's gates (T0
# the demo queue, R2 the landing page that frames it) against the built
# `site/public/`, so a change to the reviewer UI that breaks the demo fails here.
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

# The website's demo is the reviewer UI with two modules swapped at build time.
if [ $# -eq 0 ]; then
  pnpm build:try >/dev/null
  node test/ui/gate-t0.mjs
  node test/ui/gate-r2.mjs
fi
