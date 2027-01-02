---
name: trainything
description: Hand a human — or several — a BATCH of things to judge one at a time on their phone or laptop, one tap each, and read back structured verdicts and notes. It needs MANY items (roughly five or more) or SEVERAL reviewers. One question or one item is never a TrainyThing job, however it is phrased ("which do you prefer", "ask me", "pick one", "should I") — use AskUserQuestion for that. Use it instead of "take a look and tell me" when (1) there is a batch of generated outputs (sprites, images, clips, audio, text variants, A/B pairs) the user should accept/reject, rank or label; (2) someone has to find the items that matter in a long list, or judge data chat can't show well (media, side-by-sides, long records); or (3) you want several people's answers on the same items with agreement measured.
when_to_use: a folder or batch of generated files; "make me N variants and I'll pick"; "which of these work"; "go through these and flag the bad ones"; "have the team label these"; you are about to write "check them out and let me know". Not a single decision, one file, a code change, or a question a sentence answers.
allowed-tools: Bash(trainything:*), Bash(npx -y trainything:*)
---

# TrainyThing — a review queue the user answers on their phone

You queue up the things, the user (or several people) judges them one at a time in a browser — swipe or tap — and you read back verdicts and notes. No tool waits for a human; you hand over a link and get woken when they're done.

## 0. Count first

Items × reviewers. **Fewer than about five items and one reviewer: stop — this is not the skill.** Ask the question directly (AskUserQuestion, or just ask). Never build a card to ask one question.

## Before the first command

Run `trainything --version`. If the command is not found, write `npx -y trainything` wherever this page writes `trainything` (Node 22.5 or newer is the only requirement); nothing needs installing first.

## 1. Settle the queue before you create it

Six things decide a queue. Most requests settle them; if one is open, ask once (AskUserQuestion), because a wrong question wastes a whole review pass.

1. **What gesture → what data back** (`--mode`): `single` yes/no → keep/drop labels (default). `pair` this-or-that → preference pairs. `choose` one of N → a class label. `select` any of N → tags. `match` left↔right items → alignment. `choose`/`select` need `--options "id:Label,id2:Label 2"`.
2. **The question** every card asks (`--prompt "Is Mira on-model?"`).
3. **What counts as good** — a sentence or two the reviewer reads first (`--intro`).
4. **Are reasons needed** (`--feedback on_reject` to learn *why* something is bad; single mode only).
5. **How many eyes** (`--min-reviews N`). This is also the finish line: set it to the number of reviewers (`1` for the user alone) so the queue knows when it's done.
6. **How much of the data** actually needs a human — all of it, or the 200 the tool is least sure of (`--sort meta.confidence:asc --limit 200`, or `--sample 100`).

Prefer a closed set of answers (`choose`/`select`) over free-text notes you'd have to normalise afterwards.

## 2. The recipe

```bash
trainything create --title "Batch 07 sprites" --slug batch-07 \
  --prompt "Is Mira on-model?" \
  --intro "Reference: Mira, red bob haircut, green scarf. Reject anything off-model." \
  --feedback on_reject --min-reviews 1 --public
trainything add batch-07 ./out/batch-07          # a folder, glob, or list of files
trainything status batch-07
```

- `--public` prints a public link (a tunnel); without it you get the local link, which only works on this machine. The user wants their phone: use `--public`.
- `add` takes ONE source: paths; `--manifest cards.jsonl`; or `--from records.jsonl|json|csv` with `--text/--ref/--src/--label` field specs, plus `--sort/--limit/--sample` for any source. Files are copied, so regenerating the originals mid-review is safe.
- The slug is the link name and the handle every command accepts. Derive it from the title or let the user name it.

## 3. Hand over the link — verbatim

Give the user the public URL exactly as printed and one line on how to review: **swipe right / → to accept, left / ← to reject, S to skip; with `on_reject` they're asked why.** If several people will review, say each card needs N reviews.

## 4. Do not poll. Do not say "tell me when you're done."

Run the blocking wait **in the background** so this session is woken when the human finishes:

```bash
trainything wait batch-07 --timeout 45m     # Bash run_in_background: true
```

Exit 0: the finish line was reached. Exit 3: the timeout passed — read whatever is there anyway. Then:

```bash
trainything results batch-07 --format summary    # read this first: counts, then notes grouped by verdict
trainything results batch-07 --format labels --out labels.jsonl   # one line per card, to prune a dataset
trainything results batch-07 --format preferences --out prefs.jsonl   # pair mode: chosen/rejected
```

Consensus is the majority of non-skip verdicts; a tie is **contested** — report contested cards to the user, never resolve them yourself. Then act on the notes ("7 of 12 rejections mention hair colour" → change the generation prompt) and `trainything close batch-07`.

## More

`${CLAUDE_SKILL_DIR}/reference.md` has the full flag reference, the records-file mapping rules, and worked examples for every mode (needle-in-a-list, classifier labels, verifying a model's own guesses, two reviewers per line). `trainything list` shows this project's queues; `trainything <cmd> --help` for any flag.
