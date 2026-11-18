#!/usr/bin/env bash
#
# The reviewer UI gates' fixture: a daemon on $TRAINYTHING_URL with one queue
# per mode and state (plan-queue-ui §6). Run by test/ui/run.sh against a
# throwaway TRAINYTHING_HOME; expects `pnpm build` to have run.
#
#   TRAINYTHING_HOME=/tmp/x TRAINYTHING_URL=http://127.0.0.1:4797 bash test/ui/seed.sh
#
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
: "${TRAINYTHING_HOME:?}" "${TRAINYTHING_URL:?}"
PORT="${TRAINYTHING_URL##*:}"
FX="$TRAINYTHING_HOME/fx"
mkdir -p "$FX"
T="node dist/cli.js"
$T serve --daemon --port "$PORT" >/dev/null
$T create --title "Batch 07 sprites" --slug sprites --feedback optional --identity anonymous --order fixed --prompt "Is this Mira, on model?" >/dev/null
$T add sprites test/fixtures/sprites >/dev/null
$T create --title "Batch 07 sprites (why on reject)" --slug sprites-why --feedback on_reject --identity anonymous --order fixed --prompt "Is this Mira, on model?" >/dev/null
$T add sprites-why test/fixtures/sprites >/dev/null
$T create --title "Batch 07 sprites (named)" --slug sprites-named --identity name_email --order fixed --prompt "Is this Mira, on model?" --intro "Reject anything **off-model**: wrong hair colour, wrong outfit, extra limbs." >/dev/null
$T add sprites-named test/fixtures/sprites >/dev/null
python3 - "$FX/lines.jsonl" <<'PY'
import json,sys
long=" ".join(["The ledger lay open on the counter, and Ellis ran a finger down the column again, lips moving, counting barrels that had not changed since the last time he counted them."]*10)
lines=[("l01",'"You always say that," Ellis muttered, not looking up from the ledger.'),("l02",long),("l03",'Ellis laughed. "If I wanted your opinion I\'d have written it down for you."'),("l04",'"Fine. Fine! Take the lantern. But you\'re explaining it to Marta."')]
with open(sys.argv[1],"w") as f:
    for i,t in lines: f.write(json.dumps({"id":i,"line":t})+"\n")
PY
$T create --title "Ellis dialogue lines, chapter four second draft" --slug lines --identity anonymous --order fixed --prompt "Does this sound like Ellis? Read the whole line, including any narration around the quote, and judge the voice rather than the plot or the grammar." >/dev/null
$T add lines --from "$FX/lines.jsonl" --ref .id --text .line >/dev/null
$T create --title "Which is more on-model?" --slug pairs --mode pair --identity anonymous --order fixed --prompt "Which is more on-model?" >/dev/null
$T add pairs --manifest test/fixtures/pairs/pairs.jsonl >/dev/null
python3 - "$FX/tpairs.jsonl" <<'PY'
import json,sys
with open(sys.argv[1],"w") as f:
    f.write(json.dumps({"ref":"t01","items":[{"kind":"text","text":"Second to the right, and straight on till morning.","ref":"a"},{"kind":"text","text":"Take the second star, then keep going until the sun comes up.","ref":"b"}]})+"\n")
PY
$T create --title "Which line reads better?" --slug tpairs --mode pair --identity anonymous --order fixed --prompt "Which line reads better?" >/dev/null
$T add tpairs --manifest "$FX/tpairs.jsonl" >/dev/null
$T create --title "What is Peter feeling?" --slug choose --mode choose --identity anonymous --options "happy:Happy,smug:Smug,angry:Angry,sad:Sad,scared:Scared" --prompt "What is Peter feeling here?" --order fixed >/dev/null
$T add choose --from "$FX/lines.jsonl" --ref .id --text .line >/dev/null
$T create --title "What is Peter doing?" --slug select --mode select --identity anonymous --options "joke:A joke,taunt:A taunt,promise:A promise" --prompt "What is Peter doing in this line?" --order fixed >/dev/null
$T add select test/fixtures/sprites >/dev/null
cat > "$FX/scenes.jsonl" <<'JSONL'
{"ref":"m01","items":[{"text":"Second to the right, and straight on till morning.","side":"left"},{"text":"Boy, why are you crying?","side":"left"},{"text":"I forget them after I kill them.","side":"left"},{"text":"Peter","side":"right"},{"text":"Wendy","side":"right"},{"text":"Hook","side":"right"}]}
JSONL
$T create --title "Who said which line?" --slug match --mode match --identity anonymous --order fixed --prompt "Who said each line?" >/dev/null
$T add match --manifest "$FX/scenes.jsonl" >/dev/null
$T create --title "Batch 07 sprites (target)" --slug target --identity anonymous --order fixed --target 2 --prompt "Is this Mira, on model?" >/dev/null
$T add target test/fixtures/sprites >/dev/null
$T create --title "Coverage sprites" --slug cover --identity anonymous --prompt "Is this Mira, on model?" >/dev/null
$T add cover test/fixtures/sprites >/dev/null
# the gesture gate's own queues, so its verdicts are the only ones there
$T create --title "Swipe" --slug swipe --identity anonymous --order fixed --prompt "Is this Mira, on model?" >/dev/null
$T add swipe test/fixtures/sprites >/dev/null
# the note and undo gates' own queues (plan-note §6, gates N1 and N2): batch-07's
# shape -- single mode, feedback on_reject -- plus the other feedback modes
for spec in "note-why:on_reject" "note-req:required" "note-opt:optional" "back:on_reject" "back-opt:optional" "shut:on_reject"; do
  $T create --title "Batch 07 Mira sprites" --slug "${spec%%:*}" --feedback "${spec##*:}" --identity anonymous --order fixed --prompt "Is this Mira, on model?" >/dev/null
  $T add "${spec%%:*}" test/fixtures/sprites >/dev/null
done
$T create --title "What is Peter doing? (note)" --slug note-select --mode select --feedback optional --identity anonymous --options "joke:A joke,taunt:A taunt,promise:A promise" --prompt "What is Peter doing in this line?" --order fixed >/dev/null
$T add note-select test/fixtures/sprites >/dev/null
# the light box gate's own queues (plan-lightbox §4, gate L1): sprites, two
# images side by side, and an image stacked over a line, where a tap picks
for slug in lightbox lightbox-mouse; do
  $T create --title "Batch 07 sprites" --slug "$slug" --identity anonymous --order fixed --prompt "Is this Mira, on model?" >/dev/null
  $T add "$slug" test/fixtures/sprites >/dev/null
done
$T create --title "Which is more on-model?" --slug lightbox-pairs --mode pair --identity anonymous --order fixed --prompt "Which is more on-model?" >/dev/null
$T add lightbox-pairs --manifest test/fixtures/pairs/pairs.jsonl >/dev/null
printf '%s\n' "{\"ref\":\"ip01\",\"items\":[{\"kind\":\"image\",\"src\":\"$ROOT/test/fixtures/pairs/p1.png\",\"ref\":\"a\"},{\"kind\":\"text\",\"text\":\"Mira, in her travelling cloak.\",\"ref\":\"b\"}]}" > "$FX/ipairs.jsonl"
$T create --title "Which shows Mira?" --slug lightbox-stacked --mode pair --identity anonymous --order fixed --prompt "Which shows Mira?" >/dev/null
$T add lightbox-stacked --manifest "$FX/ipairs.jsonl" >/dev/null
if command -v ffmpeg >/dev/null; then
  ffmpeg -loglevel error -y -f lavfi -i testsrc=duration=4:size=320x240:rate=15 -c:v libvpx -b:v 200k "$FX/clip.webm"
  printf '%s\n' "{\"ref\":\"v01\",\"items\":[{\"kind\":\"video\",\"src\":\"$FX/clip.webm\"}]}" > "$FX/video.jsonl"
  $T create --title "Clips" --slug video --identity anonymous --order fixed --prompt "Does it loop cleanly?" >/dev/null
  $T add video --manifest "$FX/video.jsonl" >/dev/null
fi
echo "seeded $TRAINYTHING_URL"
