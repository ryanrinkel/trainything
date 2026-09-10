/**
 * The text an agent reads before it ever calls a tool (design §8.3, plan P3).
 *
 * `INSTRUCTIONS` is the MCP server's `instructions` field — it lands in the
 * agent's context at connect time, so it is short. `GUIDE` is the
 * `trainything://guide` resource, fetched on demand when the agent wants
 * detail.
 *
 * These were written and cold-read against design §5's two walkthroughs before
 * any tool code existed: an agent that has never seen TrainyThing must be able
 * to run both of them from this text alone.
 */

/** Server `instructions`. Keep at or under 25 lines — it is always in context. */
export const INSTRUCTIONS = `TrainyThing turns a batch of generated outputs into structured human feedback: you queue up the things you made, a human judges them one at a time in a browser, and you read back verdicts and notes.

Workflow: create_queue -> add_cards -> share_queue (or pass public: true to create_queue) -> surface the link to the user VERBATIM and tell them how to review (accept / reject with the on-screen buttons or the arrow keys; with feedback "on_reject" they are asked why on every reject) -> do NOT block or sleep: poll get_status with backoff (30s, then 60s, then 120s) or just ask the user to say when they are done -> get_results with format "summary" to read, format "labels" to prune a dataset, and out=<path> for the canonical JSON when there are many cards -> act on the notes. close_queue ends a review; list_queues shows this project's queues.

add_cards takes exactly one source: "paths" for a folder or a glob of files, "manifest" for a JSONL file (one card per line), "cards" for inline text you already have.

Config defaults are single mode, optional notes, name+email identity, coverage order, no completion threshold. Change them when: feedback "on_reject" when you need to know WHY something is bad; completion.min_reviews_per_card 2 whenever disagreement matters; order "fixed" when sequence matters; identity "anonymous" when you do not need names; mode "pair" for A/B comparisons.

Results: consensus is the majority of non-skip verdicts, and a tie is "contested". Every card carries n (how many people judged it) and agreement. Contested cards are yours to hold and report to the user, never to resolve yourself. The summary format groups notes by verdict and tags each with the card ref.

Gotchas: set each card's ref to something you can map back to the source file or record, because ref is what every output echoes back. The share link dies if the daemon restarts — call share_queue again and tell the user the link changed. Media over 20 MB is slow over the tunnel. get_results without out= returns the whole document, so read format "summary" first.

Read the trainything://guide resource for the full workflow, the manifest formats, and worked examples.`;

/** The `trainything://guide` resource. Keep at or under 120 lines. */
export const GUIDE = `# TrainyThing — the whole workflow

TrainyThing turns a batch of generated outputs into structured human feedback: you queue up what you
made, a human judges it one thing at a time in a browser, and you read back verdicts and notes.

## The loop

1. **\`create_queue\`** — a title, an \`intro\` in markdown that tells the reviewer what "good" means,
   and whichever config fields you need. Returns \`queue_id\`, \`local_url\`, \`share_url\`.
2. **\`add_cards\`** — exactly one of \`paths\`, \`manifest\`, \`cards\`. One card is one thing a human
   judges with one gesture.
3. **\`share_queue\`** — opens a tunnel and returns a public link; \`public: true\` on \`create_queue\`
   does the same at creation. Skip it only when the user is at this machine: \`local_url\` works there.
4. **Surface the link to the user, verbatim**, and say how to review: one card at a time, accept or
   reject with the on-screen buttons or the \`←\` / \`→\` keys, \`S\` to skip. With
   \`feedback: "on_reject"\` add that they are asked why on every reject — those notes are the payload.
5. **Do not block.** No tool waits for a human. Either poll \`get_status\` (which gives \`cards\`,
   \`judged\`, \`reviewers\`, \`coverage\`, \`contested\`, \`done\`) with backoff — 30s, then 60s, then 120s —
   or tell the user to say the word when they are done and stop there. Never sleep in a loop.
6. **\`get_results\`** — \`format: "summary"\` to read as prose, \`"labels"\` to prune a dataset,
   \`"preferences"\` for pair-mode preference pairs, \`"json"\` for everything. \`out: "<path>"\` writes
   the document to a file instead of returning it.
7. Act on the notes, then **\`close_queue\`**. **\`list_queues\`** shows what is open in this project.

## Which ingest form

- **\`paths\`** — a folder, a glob, or a list of files; absolute or relative to your working
  directory. One file becomes one single-item card, \`kind\` comes from the extension and \`ref\`
  defaults to the filename. An \`items.jsonl\` sitting next to the files is honoured as a manifest
  for them, so refs, prompts and metadata come from there instead.
- **\`manifest\`** — a JSONL file, one card per line. The universal form; anything can emit it. Short
  form (one item, fields at top level) and long form (an \`items\` array) both work, and a relative
  \`src\` resolves against the manifest's own directory:

  \`\`\`jsonl
  {"ref":"s042","kind":"image","src":"./out/s042.png","prompt":"Hair correct?"}
  {"ref":"l0311","kind":"text","text":"\\"You always say that,\\" Ellis muttered."}
  {"ref":"p07","prompt":"Which is better?","items":[{"kind":"image","src":"./a.png","ref":"a"},{"kind":"image","src":"./b.png","ref":"b"}]}
  \`\`\`

- **\`cards\`** — inline, for text you already hold in context. Same short and long forms.

Pair mode needs exactly two items per card. Files are copied into TrainyThing's store at add time, so regenerating or moving the originals mid-review is safe.

## Configuration — all nine fields

| Field | Values | Default | Change it when |
|---|---|---|---|
| \`title\` | string | required | always — the reviewer sees it |
| \`intro\` | markdown | none | almost always: it is where "what counts as good" goes |
| \`mode\` | \`single\`, \`pair\` | \`single\` | \`pair\` for A/B ("which of these two is better") |
| \`feedback\` | \`off\`, \`optional\`, \`on_reject\`, \`required\` | \`optional\` | \`on_reject\` when you need to know **why** something is bad |
| \`identity\` | \`name_email\`, \`anonymous\` | \`name_email\` | \`anonymous\` when you do not need to know who judged what |
| \`order\` | \`coverage\`, \`fixed\` | \`coverage\` | \`fixed\` when sequence matters (dialogue in order) |
| \`completion.min_reviews_per_card\` | int | unset | \`2\` (or \`3\`) whenever disagreement matters — one reviewer cannot disagree with themselves |
| \`completion.deadline\` | ISO datetime | unset | time-boxed reviews |
| \`public\` | bool | \`false\` | \`true\` to get the share link at creation instead of calling \`share_queue\` |

\`coverage\` order serves the least-judged cards first so several reviewers spread out evenly, and a
reviewer never sees a card twice. With no completion threshold the queue is "done" only when you
close it, so read \`get_status\` and decide.

## Reading results

Consensus is the **majority of non-skip verdicts**; a tie is \`contested\`. Each card carries \`n\` (how
many judged it) and \`agreement\`, so \`n: 1, agreement: 1.0\` is one opinion, not a verdict to trust.

- **\`summary\`** — markdown. A headline of counts, then notes grouped by verdict and tagged with the
  card \`ref\`, then a contested section. Start here: it is the format written for you to read, and
  it is what lets you say "7 of 12 rejections mention hair colour" and change your prompt.
- **\`labels\`** — JSONL, one line per card, for pruning: drop the rejects, keep the accepts.
  \`{"ref":"l0311","verdict":"accept","accept":2,"reject":0,"skip":0,"n":2,"contested":false,"notes":[]}\`
- **\`preferences\`** — JSONL, pair mode only, one line per non-contested card with \`chosen\` and
  \`rejected\`. Contested pairs are excluded unless you pass \`include_contested: true\`.
- **\`json\`** — the canonical document: every card, item and individual judgment plus the computed
  summary. Large. Prefer \`out: "results.json"\` and read the file rather than pulling it all in.

**Contested cards are yours to hold, not to resolve.** Report them to the user and let them decide;
do not pick a side, and do not silently drop them.

## Gotchas

- **\`ref\` is echoed back everywhere** — in \`summary\`, \`labels\`, \`preferences\` and the JSON. Set it
  to something you can map back to the source file or record; with \`paths\` it is the filename.
- **The share link dies if the daemon restarts.** Call \`share_queue\` again; if it answers
  \`changed: true\`, tell the user the old link no longer works and give them the new one.
- **Media over 20 MB per item** is slow to load over the tunnel. Downscale first when you can.
- **\`get_results\` without \`out\` returns the whole document.** Read \`summary\` first.
- Nothing blocks on a human. If you are waiting, you are doing it wrong.

## Worked example — a folder of images

\`\`\`
create_queue  title: "Batch 07 sprites"
              intro: "Reference: Mira, red bob haircut, green scarf. Reject anything off-model."
              feedback: "on_reject"
add_cards     queue_id: q_8f2, paths: ["./out/batch-07"]
share_queue   queue_id: q_8f2
-> tell the user: "Review link: <url>. Accept to keep, Reject to drop; you'll be asked why."
get_status    queue_id: q_8f2        (30s, 60s, 120s backoff — or wait for the user)
get_results   queue_id: q_8f2, format: "summary"
-> read the rejection notes, find the cluster, change the generation prompt.
\`\`\`

## Worked example — a manifest of text, two reviewers per line

\`\`\`
create_queue  title: "Ellis dialogue candidates"
              intro: "Approve lines that sound like Ellis. Reject anything that doesn't."
              completion: {min_reviews_per_card: 2}
              order: "fixed"
add_cards     queue_id: q_c11, manifest: "./candidates.jsonl"
share_queue   queue_id: q_c11
-> tell the user: "Link for the writers: <url>. Each line needs two reviews before it's done."
get_status    queue_id: q_c11        -> judged / cards, coverage, contested
get_results   queue_id: q_c11, format: "labels", out: "labels.jsonl"
-> drop the rejects, hold the contested lines and list them for the user.
\`\`\`
`;
