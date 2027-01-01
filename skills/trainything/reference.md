# TrainyThing — reference

Every command takes `--url` (default `$TRAINYTHING_URL` or `http://127.0.0.1:4747`) and `--home`. A local daemon auto-starts on the first command; never start one yourself.

## The five modes

| `--mode` | The reviewer… | Verdict in the results | Trains |
|---|---|---|---|
| `single` (default) | says yes or no | `accept` / `reject` / `skip` | filters, guardrails, a yes/no head |
| `pair` | picks this or that | `a` / `b` | DPO, reward models |
| `choose` | picks one of N | an option id, e.g. `angry` | a classifier |
| `select` | picks any of N | a list of ids, `[]` for none | taggers, multi-label |
| `match` | pairs left items with right items | `[["left-1","right-3"], …]` | attribution, retrieval |

`skip` exists everywhere and never votes. `choose`/`select` take `--options "id:Label,id2:Label 2"` (2–12; or a path to a JSON array of `{id,label,hint?}`). `id` is echoed in every result — keep it short and stable. Once a queue has cards you may reword a label or append an option; removing or renaming an id is refused (judgments refer to it). `mode` locks the same way.

## `create` flags

| Flag | Values | Default | Set it when |
|---|---|---|---|
| `--title` | text | required | always — the reviewer sees it |
| `--prompt` | text | none | you can name the question every card asks — nearly always |
| `--intro` | markdown text or a file path | none | almost always: it is where "what counts as good" goes |
| `--slug` | letters, digits, dashes; `random` for a token | from the title | the user names the link; it is also the handle every command takes |
| `--mode` | see above | `single` | pick the gesture that yields the data you want |
| `--options` | `id:Label,…` or a JSON file | none | required by `choose`/`select` |
| `--feedback` | `off`, `optional`, `on_reject`, `required` | `optional` | `on_reject` to learn *why* (single mode only) |
| `--identity` | `name_email`, `anonymous` | `name_email` | `anonymous` when names don't matter |
| `--order` | `coverage`, `fixed` | `coverage` | `fixed` when sequence matters (dialogue in order) |
| `--min-reviews` | int | unset | **always set it when you will `wait`**: `1` for the user alone, `2`–`3` when disagreement matters. Without it (or `--deadline`) a queue is done only when closed |
| `--deadline` | ISO datetime | unset | time-boxed reviews |
| `--target` | int | unset | long queues: the reviewer is thanked after N cards and may carry on (never makes the queue done) |
| `--public` | flag | off | get the tunnel link now instead of running `share` later |
| `--project` | text | cwd name | grouping for `list` |
| `--json` | flag | off | raw JSON response |

`coverage` order serves the least-judged cards first so several reviewers spread out; a reviewer never sees a card twice.

## `add` — one source per call

- **Paths** — `trainything add <slug> ./out/batch-07` (folders, globs, files). One file = one card; `kind` from the extension (image, audio, video, text, file), `ref` from the filename. An `items.jsonl` beside the files is honoured as their manifest.
- **Manifest** — `--manifest cards.jsonl`, one card per line. Short form `{"ref","kind","src"|"text","prompt"?,"label"?}`; long form `{"ref","items":[…]}`. `match` cards need this (or stdin): each item carries `"side":"left"|"right"`, 1–6 per side. A relative `src` resolves against the manifest file.
- **Records** — `--from records.jsonl|.json|.csv` (or `--select data.pairs` for the array inside a JSON object). One record = one card. Defaults: `id`/`ref` → ref, `text`/`line`/`content` → body, a `messages` array → chat turns, everything else → meta. Override with SPECs: a leading `.` is a dot-path (`--text .line`, `--ref .id`, `--src .path`, `--label .pick`), anything else is a template (`--text "{context}\n\n>> {line}"`). `--meta a,b` or `--meta '*'`. Pair mode: `--a .left --b .right` (or `--a-src/--b-src` for media).
- **stdin** — `--stdin` reads a JSONL manifest.

`--sort meta.confidence:asc,ref:desc`, `--limit N`, `--sample N` work with every source and run before anything is copied: 200 well-chosen cards get reviewed, 4,000 do not. `add` can run more than once on an open queue.

## Reading results

`trainything results <slug> --format …` (`--out file` writes it; blobs are copied alongside for `json`).

- `summary` — markdown: a headline of counts, then notes grouped by verdict, each tagged with its card `ref`. Read this first.
- `labels` — JSONL, one line per card: `{"ref","label","verdict","accept","reject","skip","n","contested","notes"}` (`counts` in place of the tallies for choose/select/match). `verdict` is the consensus, `"contested"` or `"unjudged"`; `label` is whatever the card displayed.
- `preferences` — JSONL, pair mode: `chosen`/`rejected` per non-contested card (`--include-contested` keeps the ties, flagged).
- `json` — the canonical document, every card, item and judgment. Large: always `--out`.

Consensus is the majority of non-skip verdicts; a tie is contested. `n: 1, agreement: 1.0` is one opinion, not a verdict to trust. **Contested cards are the user's to settle, not yours.**

## Other commands

`status <slug>` (`--watch` polls every 2 s), `wait <slug> --timeout 45m` (exit 3 on timeout), `share <slug>` (prints the public link; run it again if the daemon restarted — the old link is dead, tell the user), `close <slug>`, `reopen <slug>`, `list [--all]`, `open <slug>`, `dashboard`.

## Gotchas

- `ref` is echoed back everywhere — with paths it is the filename, with `--from` it is `--ref`.
- The public link dies if the daemon restarts; `share` again and tell the user the link changed.
- Media over 20 MB per item is slow over the tunnel; downscale first.
- `--feedback on_reject` only means something in `single` mode.
- ComfyUI users have a node pack (`comfyui-trainything`, a sibling repo); the queue it makes is an ordinary queue, so `results` and `summary` work on it, and its run folder is `output/trainything/<slug>/` under ComfyUI's output.

## Worked examples

**Needle in a list — 200 extractor lines, only the uncertain ones**
```bash
trainything create --title "Ellis dialogue candidates" --slug ellis --prompt "Is this really Ellis speaking?" \
  --intro "Approve lines that sound like Ellis. Reject anything that doesn't, or that's mis-extracted." \
  --min-reviews 1 --order fixed --public
trainything add ellis --from ./candidates.jsonl --ref .id --text "{context}\n\n>> {line}" --meta confidence,needs_review \
  --sort meta.needs_review:desc,meta.confidence:asc --limit 200
```

**A class label with `choose` — a classifier's training set**
```bash
trainything create --title "What is Peter feeling?" --slug pan-emotion --mode choose \
  --options "neutral:Neutral,happy:Happy,smug:Smug,angry:Angry" --prompt "What is Peter feeling here?" \
  --order fixed --target 180 --min-reviews 1 --public
trainything add pan-emotion --from ./lines.jsonl --ref .id --text "{context}\n\n>> PETER: {line}" --meta '*' --sort meta.narrative_order
trainything results pan-emotion --format labels --out labels.jsonl
```

**Verify a model's own guesses with `single`** — show its pick, ask only whether it is right
```bash
trainything create --title "Did it read Peter right?" --slug pan-verify --prompt "Is that what Peter is feeling?" \
  --feedback on_reject --order fixed --min-reviews 1 --public
trainything add pan-verify --from ./verify.jsonl --ref .id --text .line --label .pick --meta '*' --sort meta.confidence:asc
```
Accept keeps the card's label; reject means it was wrong — ask again with a small `choose` queue over just those refs.

**Two reviewers per line — the writers' room**
```bash
trainything create --title "Ellis dialogue candidates" --slug ellis-2 --prompt "Is this really Ellis speaking?" \
  --min-reviews 2 --target 50 --order fixed --public
trainything add ellis-2 --from ./candidates.jsonl --ref .id --text .line --meta confidence --sort meta.confidence --limit 150
```
Tell the writers: "150 least-certain lines, two reviews each." Drop the rejects, hold the contested lines for the user.

**A/B pairs**
```bash
trainything create --title "Reply quality" --slug replies --mode pair --prompt "Which reply is better?" --min-reviews 1 --public
trainything add replies --from ./pairs.jsonl --ref .id --a .reply_a --b .reply_b
trainything results replies --format preferences --out prefs.jsonl
```
