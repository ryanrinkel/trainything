# Peter Pan, in about forty minutes

A line of Peter Pan dialogue goes in; what he is feeling comes out in tens of
milliseconds, from a 421M-parameter model that was near chance until a human
spent a quarter of an hour in TrainyThing.

One character, three questions, three modes:

| | question | mode | cards | costs |
|---|---|---|---|---|
| demo 1 | What is Peter feeling here? | `choose`, then `single`, then `choose` | 183 + 75 + ~20 | ≈ 17 min |
| demo 2 | What is Peter doing here? | `select` | 120 | ≈ 12 min |
| demo 3 | Who said which line? | `match` | 33 | ≈ 7 min |

(Card counts are what `build_data.py` actually produces from this source. Demo
1's split lands on whole chains, so it is 183/75 rather than a round 180/78;
demo 3 is 33 cards rather than 60 because Peter talks to Wendy sixty-odd times
and to the Never Bird once — see below.)

Demo 1 is the headline, and it is taught **twice**: once from scratch with
`choose`, then again by correcting the model's own guesses with `single`. Round
two costs about a third as much per label and spends it on exactly the lines the
model is least sure about. That is the whole argument for putting a person in
the loop twice instead of once, and it is two TrainyThing queues.

---

## This directory is not part of TrainyThing

Deliberately, and in every way that can be checked:

- **Nothing here is shipped.** `package.json` has `files: ["dist"]`; `demo/`
  never enters the tarball.
- **Nothing here imports from `src/`,** and nothing in `src/` or `test/`
  mentions `demo/`. The demo is a consumer of the published file formats —
  `labels.jsonl` in, nothing else — exactly like any other consumer would be.
- **No script here calls `trainything`.** There is no `make_queues.sh`. The
  person running the demo creates the queues, from the shell or by asking their
  agent, because design §8.1's seam says the CLI and an agent are two clients of
  one API and this is where a person picks one and it simply works.
- **No data here is committed.** `out/` and `runs/` are gitignored: the Peter
  Pan text belongs to holmes-bot, the labels belong to whoever reviewed them,
  and the checkpoints are gigabytes.
- **No dependency crosses over.** This is its own `uv` project on its own
  pinned Python (3.12 — torch wheels for 3.14 are not a thing to assume). The
  npm package's dependencies are untouched.

## The data

Everything comes from `~/Desktop/projects/holmes-bot/characters/peter-pan/findings/peter-pan/`:
318 Peter lines with the line each is answering, and 70 conversations whose
system line names who he is talking to.

`build_data.py` splits it **once, by `chain_id`**, so a scene never leaks
between train and eval. Chains move whole, so the numbers land near the targets
rather than on them:

```
60   holdout.jsonl   never reviewed, never trained on — eval.py's only input
183  round1.jsonl    the blind first pass
75   pool.jsonl      what round two asks about
```

Demo 3 comes from the conversations rather than the pairs, and its ceiling is
the cast: 116 usable lines across nine people, of which Wendy says sixty-odd.
So a card's four lines may come from fewer than four speakers (a right item
serving two left items is the `match` case this exercises), the right column is
padded with a name who said none of them so no card falls to elimination, and a
line may come round on a second card but never a third. That yields 33 cards.
`--cards N` asks for more and stops when the deck runs out.

The eight emotions are in `emotions.json` and the seven beats in `beats.json`.
Fix them before L1 and not after: an option id is what every result echoes, and
ids lock once a queue has cards.

---

## Front door one — the shell

```bash
uv run demo/laya/build_data.py                       # → out/{lines,round1,pool,holdout,beats,whosaid}.jsonl

# round one — 180 blind cards, pick one of eight
trainything create --title "What is Peter feeling?" --slug pan-emotion \
    --mode choose --options demo/laya/emotions.json \
    --prompt "What is Peter feeling here?" --intro demo/laya/intro.md \
    --order fixed --target 180
trainything add pan-emotion --from demo/laya/out/round1.jsonl \
    --ref .id --text "{context}\n\n>> PETER: {line}" --meta '*' \
    --sort meta.narrative_order
trainything open pan-emotion                         # or: share, for a phone
trainything status pan-emotion --watch
trainything results pan-emotion --format labels --out demo/laya/out/round1-labels.jsonl
trainything results pan-emotion --format json --out demo/laya/out/round1-results.json

# train on round one, then ask the model what it is unsure about
uv run demo/laya/to_laya.py   --labels demo/laya/out/round1-labels.jsonl
uv run demo/laya/train.py     --out demo/laya/runs/r1
uv run demo/laya/eval.py      --model demo/laya/runs/r1
uv run demo/laya/uncertain.py --model demo/laya/runs/r1 --pool demo/laya/out/pool.jsonl

# round two — verify the model's own picks, least confident first
trainything create --title "Did it read Peter right?" --slug pan-emotion-verify \
    --mode single --feedback on_reject --order fixed \
    --prompt "Is that what Peter is feeling?" --intro demo/laya/intro-verify.md
trainything add pan-emotion-verify --from demo/laya/out/verify.jsonl \
    --ref .id --text "{context}\n\n>> PETER: {line}" --label .pick --meta '*' \
    --sort meta.confidence:asc
trainything open pan-emotion-verify
trainything results pan-emotion-verify --format labels --out demo/laya/out/round2-labels.jsonl
trainything results pan-emotion-verify --format json --out demo/laya/out/round2-results.json

# the ones it got wrong, asked again properly
uv run demo/laya/fix_set.py --labels demo/laya/out/round2-labels.jsonl
trainything create --title "Then what is he feeling?" --slug pan-emotion-fix \
    --mode choose --options demo/laya/emotions.json \
    --prompt "What is Peter feeling here?" --order fixed
trainything add pan-emotion-fix --from demo/laya/out/fix.jsonl \
    --ref .id --text "{context}\n\n>> PETER: {line}" --meta '*'
trainything open pan-emotion-fix
trainything results pan-emotion-fix --format labels --out demo/laya/out/round3-labels.jsonl
trainything results pan-emotion-fix --format json --out demo/laya/out/round3-results.json

# retrain on all three and draw the chart
uv run demo/laya/to_laya.py --labels demo/laya/out/round1-labels.jsonl,demo/laya/out/round2-labels.jsonl,demo/laya/out/round3-labels.jsonl
uv run demo/laya/train.py   --out demo/laya/runs/r2
uv run demo/laya/eval.py    --model demo/laya/runs/r2 --compare demo/laya/runs/r1 --chart \
    --results demo/laya/out/round1-results.json,demo/laya/out/round2-results.json,demo/laya/out/round3-results.json

# and the last ten seconds
uv run demo/laya/play.py --model demo/laya/runs/r2
```

### Demo 2 — what is Peter doing? (`select`)

```bash
trainything create --title "What is Peter doing?" --slug pan-beats \
    --mode select --options demo/laya/beats.json --intro demo/laya/intro-beats.md \
    --prompt "What is Peter doing here? Pick any that apply." --order fixed
trainything add pan-beats --from demo/laya/out/beats.jsonl \
    --ref .id --text "{context}\n\n>> PETER: {line}" --meta '*' --sort meta.narrative_order
trainything open pan-beats
trainything results pan-beats --format labels --out demo/laya/out/beats-labels.jsonl
```

Seven questions answered in one gesture, which is seven Laya `noul` questions in
one forward pass. `jq 'select(.verdict | index("lie")) | .ref'` is the consumer.

### Demo 3 — who said which line? (`match`)

```bash
trainything create --title "Who said which line?" --slug pan-whosaid \
    --mode match --intro demo/laya/intro-whosaid.md \
    --prompt "Who said each of these?" --order fixed
trainything add pan-whosaid --manifest demo/laya/out/whosaid.jsonl   # 33 cards
trainything open pan-whosaid
trainything results pan-whosaid --format labels --out demo/laya/out/whosaid-labels.jsonl
```

The answer key is in each card's `meta.answer`, which `results.json` echoes
untouched — so scoring this is a join between two fields of one file. This queue
measures the *gesture*, not a model: how accurate a stranger is at four
placements, and how many seconds each costs.

---

## Front door two — the agent

The same round one, said out loud to Claude Code with TrainyThing on MCP:

> There's a JSONL of Peter Pan dialogue at `demo/laya/out/round1.jsonl`. Use
> TrainyThing to ask me what Peter is feeling in each line — the eight emotions
> are in `demo/laya/emotions.json`. Show the line he's answering as context,
> mark Peter's line, and give me the link.

The agent should settle the guide's checklist with you, call `create_queue` with
`mode: "choose"` and `options`, call `add_cards` with `from` and a `map`,
surface the link, poll, and hand back `labels.jsonl`. Twenty commands become one
sentence — and this doubles as the still-open M1 exit test from `docs/PLAN.md`
§10, on real data and on modes no agent has ever seen.

---

## The scripts

| Script | Does |
|---|---|
| `build_data.py` | reads the holmes-bot files; splits by `chain_id`; writes every JSONL the demo needs. `--propose` also tags each line with Claude's guess |
| `laya_io.py` | the only file that touches Laya's internals; everything else goes through `agent.predict` |
| `propose.py` | the proposer, on its own: Claude picks one of the eight per line, through the Batch API. Round one never shows this — a proposed answer would anchor the reviewer — but `eval.py` reports how often it and the human agreed |
| `to_laya.py` | one or more `labels.jsonl` → Laya training JSONL. A `choose` line supplies the label and `counts ÷ n` as the soft target; a `single` line supplies its card `label` when accepted and is dropped when rejected (the fix queue supplies the replacement) |
| `train.py` | the published fine-tuning notebook's RLCD loop on one GPU, fp16, the encoder's lower layers frozen. If 6 GB is not enough, upload `out/train.jsonl` to the notebook on Kaggle's two T4s |
| `eval.py` | held-out accuracy, ECE and latency for zero-shot, each fine-tune and Claude; the human agreement ceiling; a markdown table, and with `--chart` the accuracy-against-human-minutes plot |
| `uncertain.py` | runs a fine-tune over the pool; writes `verify.jsonl` with `pick` and `confidence`, ready for `add --label .pick --sort meta.confidence:asc` |
| `fix_set.py` | reads a verify queue's `labels.jsonl`, writes the rejected lines only |
| `play.py` | the scene player: type a line as Peter, the emotion and its confidence appear in tens of milliseconds, with a face per emotion (`--sprites DIR/<emotion>.png`, a drawn placeholder otherwise) |

## Gates

- **L3** — the round-one fine-tune beats zero-shot on the held-out split.
- **L5** — the round-two fine-tune beats the round-one fine-tune, and the chart
  has its three points.
- **L7** — the scene player answers a typed line in under 100 ms on the GPU.

## What is measured

Seconds per card per mode and labels per human minute come from the `ms` on
every judgment in `results.json`; the agreement ceiling comes from the
double-reviewed cards; held-out accuracy, ECE and latency come from `eval.py`;
the reject rate in the verify queue comes from `fix_set.py` — **over a third and
`choose` was the right mode for round two after all**.
