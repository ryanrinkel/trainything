#!/usr/bin/env bash
#
# End-to-end: the sprite case (design §5.1) driven entirely through the CLI
# against a detached daemon on a temporary home (plan §7 "End to end").
#
#   pnpm test:e2e
#
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

TMP="$(mktemp -d)"
export TRAINYTHING_HOME="$TMP/home"
PORT="$(( 20000 + RANDOM % 20001 ))"
export TRAINYTHING_URL="http://127.0.0.1:${PORT}"

cleanup() {
  local status=$?
  if [ -f "$TRAINYTHING_HOME/server.pid" ]; then
    local pid
    pid="$(cat "$TRAINYTHING_HOME/server.pid")"
    kill "$pid" 2>/dev/null || true
  fi
  if [ "$status" -ne 0 ] && [ -f "$TRAINYTHING_HOME/server.log" ]; then
    echo "--- server.log ---" >&2
    cat "$TRAINYTHING_HOME/server.log" >&2
  fi
  rm -rf "$TMP"
  exit "$status"
}
trap cleanup EXIT

step() { printf '\n== %s\n' "$1"; }
fail() { printf 'FAIL: %s\n' "$1" >&2; exit 1; }

step "build"
pnpm build >/dev/null

step "start the daemon on port ${PORT}"
node dist/cli.js serve --daemon --port "$PORT"

step "create"
node dist/cli.js create --title "Batch 07 sprites" --feedback on_reject --json > "$TMP/create.json"
Q="$(node --input-type=module -e \
  'import fs from "node:fs"; process.stdout.write(JSON.parse(fs.readFileSync(process.argv[1], "utf8")).queue_id)' \
  "$TMP/create.json")"
[ -n "$Q" ] || fail "no queue_id in create output"
# The link name is the queue's handle, and what `list` prints (design §8).
SLUG="$(node --input-type=module -e \
  'import fs from "node:fs"; const r = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); process.stdout.write(r.queue.share_token ?? r.queue_id)' \
  "$TMP/create.json")"
echo "queue: $Q ($SLUG)"

step "add test/fixtures/sprites"
node dist/cli.js add "$Q" test/fixtures/sprites | tee "$TMP/add.txt"
grep -q "added 12" "$TMP/add.txt" || fail "expected 12 cards added"

step "status"
node dist/cli.js status "$Q" | tee "$TMP/status.txt"
grep -q "12 cards" "$TMP/status.txt" || fail "status did not report 12 cards"

step "results --format summary"
node dist/cli.js results "$Q" --format summary | tee "$TMP/summary.md"
grep -q "12 cards" "$TMP/summary.md" || fail "summary did not report 12 cards"

step "results --format json --out"
node dist/cli.js results "$Q" --format json --out "$TMP/out/results.json"
[ -f "$TMP/out/results.json" ] || fail "results.json was not written"
BLOBS="$(find "$TMP/out/blobs" -type f | wc -l | tr -d ' ')"
[ "$BLOBS" = "12" ] || fail "expected 12 blobs alongside results.json, found $BLOBS"

step "list"
node dist/cli.js list | tee "$TMP/list.txt"
grep -q "$SLUG" "$TMP/list.txt" || fail "list did not show the queue"

step "close"
node dist/cli.js close "$Q"

step "status after close"
node dist/cli.js status "$Q" | tee "$TMP/status2.txt"
grep -q "done: yes" "$TMP/status2.txt" || fail "queue is not done after close"

printf '\ne2e: sprite walkthrough passed on port %s\n' "$PORT"
