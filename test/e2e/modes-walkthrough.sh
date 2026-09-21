#!/usr/bin/env bash
#
# End-to-end: the three modes plan-modes adds, created through the CLI, judged
# through curl the way a reviewer's browser would, and read back with one `jq`
# per mode (plan-modes §7 "End to end").
#
#   pnpm test:e2e:modes
#
# The point is not the HTTP — the integration tests cover that — but that the
# flags a person types produce a queue whose labels.jsonl a consumer can use
# without a second thought.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

command -v jq >/dev/null 2>&1 || { echo "SKIP: jq is not installed"; exit 0; }

TMP="$(mktemp -d)"
export TRAINYTHING_HOME="$TMP/home"
PORT="$(( 20000 + RANDOM % 20001 ))"
export TRAINYTHING_URL="http://127.0.0.1:${PORT}"

cleanup() {
  local status=$?
  if [ -f "$TRAINYTHING_HOME/server.pid" ]; then
    kill "$(cat "$TRAINYTHING_HOME/server.pid")" 2>/dev/null || true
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

# A reviewer is a cookie and a token: join once, then judge card by card.
JAR="$TMP/cookies"
join() {
  local token="$1" name="$2"
  curl -sS -c "$JAR" -X POST -H 'content-type: application/json' \
    -d "{\"name\":\"$name\",\"email\":\"$name@example.com\"}" \
    "$TRAINYTHING_URL/api/r/$token/join" >/dev/null
}
next_card_id() {
  curl -sS -b "$JAR" "$TRAINYTHING_URL/api/r/$1/next" | jq -r 'if .done then "" else .card.id end'
}
# judge <token> <card_id> <verdict-as-json>; prints the HTTP status
judge() {
  curl -sS -o "$TMP/judge.json" -w '%{http_code}' -b "$JAR" -X POST \
    -H 'content-type: application/json' \
    -d "{\"card_id\":\"$2\",\"verdict\":$3}" \
    "$TRAINYTHING_URL/api/r/$1/judge"
}

step "build"
pnpm build >/dev/null

step "start the daemon on port ${PORT}"
node dist/cli.js serve --daemon --port "$PORT"

# ---------------------------------------------------------------- choose ---

step "create a choose queue with --options"
node dist/cli.js create --title "What is Peter feeling?" --slug pan-emotion \
  --mode choose --options "happy:Happy,smug:Smug,angry:Angry" \
  --prompt "What is Peter feeling here?" --order fixed | tee "$TMP/choose.txt"
grep -q "options: happy (Happy)" "$TMP/choose.txt" || fail "create did not echo the options"

cat > "$TMP/lines.jsonl" <<'JSONL'
{"id":"l01","line":"Second to the right, and straight on till morning."}
{"id":"l02","line":"I forget them after I kill them."}
JSONL
node dist/cli.js add pan-emotion --from "$TMP/lines.jsonl" --ref .id --text .line | tee "$TMP/add1.txt"
grep -q "added 2" "$TMP/add1.txt" || fail "expected 2 choose cards"

step "judge the choose queue"
join pan-emotion ana
C1="$(next_card_id pan-emotion)"; [ -n "$C1" ] || fail "no first choose card"
[ "$(judge pan-emotion "$C1" '"happy"')" = "200" ] || fail "a valid option id was refused"
C2="$(next_card_id pan-emotion)"; [ -n "$C2" ] || fail "no second choose card"
[ "$(judge pan-emotion "$C2" '"sad"')" = "400" ] || fail "a stray option id was accepted"
jq -e '.error | contains("\"sad\" is not one of")' "$TMP/judge.json" >/dev/null \
  || fail "the 400 did not name the offending id"
[ "$(judge pan-emotion "$C2" '"angry"')" = "200" ] || fail "a valid option id was refused"

step "read the choose labels with jq"
node dist/cli.js results pan-emotion --format labels --out "$TMP/choose-labels.jsonl" >/dev/null
GOT="$(jq -r 'select(.verdict=="happy") | .ref' "$TMP/choose-labels.jsonl")"
[ "$GOT" = "l01" ] || fail "jq on the choose labels gave '$GOT', wanted l01"
jq -e '.counts.angry == 1' <(jq -c 'select(.ref=="l02")' "$TMP/choose-labels.jsonl") >/dev/null \
  || fail "the choose line is missing its counts"

# ---------------------------------------------------------------- select ---

step "create a select queue"
node dist/cli.js create --title "What is Peter doing?" --slug pan-beats \
  --mode select --options "joke:A joke,taunt:A taunt,promise:A promise" --order fixed >/dev/null
node dist/cli.js add pan-beats --from "$TMP/lines.jsonl" --ref .id --text .line >/dev/null

step "judge the select queue: a set, then none of these"
rm -f "$JAR"; join pan-beats bo
S1="$(next_card_id pan-beats)"; [ -n "$S1" ] || fail "no first select card"
[ "$(judge pan-beats "$S1" '["joke","taunt"]')" = "200" ] || fail "a valid tag set was refused"
S2="$(next_card_id pan-beats)"; [ -n "$S2" ] || fail "no second select card"
[ "$(judge pan-beats "$S2" '["lie"]')" = "400" ] || fail "an unknown tag was accepted"
[ "$(judge pan-beats "$S2" '[]')" = "200" ] || fail "none-of-these was refused"

step "read the select labels with jq"
node dist/cli.js results pan-beats --format labels --out "$TMP/select-labels.jsonl" >/dev/null
GOT="$(jq -r 'select(.verdict | index("taunt")) | .ref' "$TMP/select-labels.jsonl")"
[ "$GOT" = "l01" ] || fail "jq on the select labels gave '$GOT', wanted l01"
jq -e 'select(.ref=="l02") | .verdict == []' "$TMP/select-labels.jsonl" >/dev/null \
  || fail "none-of-these did not come back as an empty list"

# ----------------------------------------------------------------- match ---

step "create a match queue from a manifest"
node dist/cli.js create --title "Who said which line?" --slug pan-whosaid --mode match --order fixed >/dev/null
cat > "$TMP/scenes.jsonl" <<'JSONL'
{"ref":"m01","items":[{"text":"Second to the right...","side":"left"},{"text":"Boy, why are you crying?","side":"left"},{"text":"Peter","side":"right"},{"text":"Wendy","side":"right"}]}
JSONL
node dist/cli.js add pan-whosaid --manifest "$TMP/scenes.jsonl" | tee "$TMP/add3.txt"
grep -q "added 1" "$TMP/add3.txt" || fail "expected 1 match card"

step "judge the match queue"
rm -f "$JAR"; join pan-whosaid cass
M1="$(next_card_id pan-whosaid)"; [ -n "$M1" ] || fail "no match card"
[ "$(judge pan-whosaid "$M1" '[["right-1","right-2"]]')" = "400" ] || fail "a right item was accepted on the left"
[ "$(judge pan-whosaid "$M1" '[["left-1","right-1"],["left-2","right-2"]]')" = "200" ] || fail "valid pairs were refused"

step "read the match labels with jq"
node dist/cli.js results pan-whosaid --format labels --out "$TMP/match-labels.jsonl" >/dev/null
GOT="$(jq -r '.verdict | map(join(">")) | join(",")' "$TMP/match-labels.jsonl")"
[ "$GOT" = "left-1>right-1,left-2>right-2" ] || fail "jq on the match labels gave '$GOT'"

step "every line carries a label field, whatever the mode"
for f in "$TMP/choose-labels.jsonl" "$TMP/select-labels.jsonl" "$TMP/match-labels.jsonl"; do
  jq -e 'has("label")' "$f" >/dev/null || fail "$(basename "$f") is missing the label field"
done

step "summary.md names the distribution"
node dist/cli.js results pan-emotion --format summary | tee "$TMP/summary.md" >/dev/null
grep -q "| Happy | happy |" "$TMP/summary.md" || fail "the choose summary has no distribution table"

step "the option list locks once cards exist"
CODE="$(curl -sS -o "$TMP/patch.json" -w '%{http_code}' -X PATCH \
  -H "Authorization: Bearer $(node --input-type=module -e \
    'import fs from "node:fs"; process.stdout.write(JSON.parse(fs.readFileSync(process.env.TRAINYTHING_HOME + "/config.json", "utf8")).owner_token)')" \
  -H 'content-type: application/json' \
  -d '{"options":[{"id":"happy","label":"Delighted"},{"id":"smug","label":"Smug"}]}' \
  "$TRAINYTHING_URL/api/queues/pan-emotion")"
[ "$CODE" = "409" ] || fail "removing an option with cards present returned $CODE, wanted 409"
jq -e '.error | contains("angry")' "$TMP/patch.json" >/dev/null \
  || fail "the 409 did not name the option it refused to drop"

printf '\ne2e: modes walkthrough passed on port %s\n' "$PORT"
