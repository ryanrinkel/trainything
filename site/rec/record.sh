#!/usr/bin/env bash
#
# Re-record the site's twelve-second phone loop from the real reviewer UI
# (PLAN-SITE §5.2, PLAN-QUEUE-UI U5). Run from the repo root after `pnpm build`:
#
#   bash site/rec/record.sh
#
# A throwaway daemon serves the twelve Mira sprites in rec/sprites (the third
# and seventh are off-model, so the two typed rejections land on them);
# record.mjs swipes through them in Playwright's Chromium at 390x844 with CDP
# touch events; ffmpeg cuts twelve seconds to VP9 and a poster; og.mjs lays
# the poster into the Open Graph card. Check the frames before deploying: the
# cut points (CUT, below) follow record.mjs's timing.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
REC="$ROOT/site/rec"
MEDIA="$ROOT/site/public/media"
CUT="${CUT:-3.3}"
TMP="$(mktemp -d)"
export TRAINYTHING_HOME="$TMP/home"
PORT="$(( 20000 + RANDOM % 20001 ))"
export TRAINYTHING_URL="http://127.0.0.1:${PORT}"
trap '[ -f "$TRAINYTHING_HOME/server.pid" ] && kill "$(cat "$TRAINYTHING_HOME/server.pid")" 2>/dev/null; rm -rf "$TMP"' EXIT

node dist/cli.js serve --daemon --port "$PORT" >/dev/null
node dist/cli.js create --title "Batch 07 sprites" --slug batch-07 --feedback on_reject --identity anonymous \
  --order fixed --prompt "Is Mira on-model?" \
  --intro "Reference: Mira, red bob haircut, green scarf. Reject anything off-model." >/dev/null
node dist/cli.js add batch-07 "$REC/sprites" >/dev/null
node "$REC/record.mjs" "$TRAINYTHING_URL/r/batch-07" "$TMP/out"

ffmpeg -loglevel error -y -ss "$CUT" -t 12 -i "$TMP/out/raw.webm" -an \
  -vf "scale=332:720:flags=lanczos,fps=30" -c:v libvpx-vp9 -b:v 0 -crf 52 -row-mt 1 -deadline good "$MEDIA/loop.webm"
ffmpeg -loglevel error -y -ss "$(awk "BEGIN { print $CUT - 0.1 }")" -i "$TMP/out/raw.webm" -frames:v 1 \
  -vf "scale=332:720:flags=lanczos" -q:v 4 "$MEDIA/loop.jpg"
node "$REC/og.mjs" "$REC/og.html" "$MEDIA/og.jpg"
ls -la "$MEDIA"
