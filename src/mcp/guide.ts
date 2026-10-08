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
 * to run both of them from this text alone. The checklist at the top of each
 * is the other half of that: the questions whose answers a queue needs, and
 * which the agent should put to the user rather than guess at.
 */

/** Server `instructions`. Keep at or under 30 lines — it is always in context. */
export const INSTRUCTIONS = `TrainyThing turns a batch of generated outputs into structured human feedback: you queue up the things you made, a human judges them one at a time in a browser, and you read back verdicts and notes.

Before you create a queue, know the answers to: (1) WHAT GESTURE the reviewer makes, which is also THE SHAPE OF THE DATA you get back (mode): \`single\` yes/no → a binary label; \`pair\` this-or-that → a preference pair; \`choose\` pick one of N → a class label (a classifier's training set); \`select\` pick any of N → multi-label tags; \`match\` pair left items with right items → an alignment. \`choose\` and \`select\` need \`options\`: [{id, label, hint?}]. (2) THE QUESTION every card asks (prompt: "Is this really Holmes speaking?", "Which reply is better?"). (3) WHAT COUNTS AS A YES — the sentence or two the reviewer reads first (intro). (4) ARE REASONS NEEDED (feedback "on_reject" or "required")? (5) HOW MANY EYES per card (completion.min_reviews_per_card)? (6) HOW MUCH OF THE DATA actually needs a human — which records, in what order, capped at how many (sort, limit, sample)? When the request does not settle one of these, ASK THE USER before creating anything: a wrong question costs a whole review pass, and reviewer time is the scarce thing here.

Workflow: create_queue -> add_cards -> share_queue (or pass public: true to create_queue) -> surface the link to the user VERBATIM and tell them how to review (accept / reject with the on-screen buttons or the arrow keys; with feedback "on_reject" they are asked why on every reject) -> do NOT block or sleep: poll get_status with backoff (30s, then 60s, then 120s) or just ask the user to say when they are done -> get_results with format "summary" to read, format "labels" to prune a dataset, and out=<path> for the canonical JSON when there are many cards -> act on the notes. close_queue ends a review; list_queues shows this project's queues.

add_cards takes exactly one source: "from" for a file of records — any JSON array, JSONL or CSV, which is what an extractor or an eval run already emits; "paths" for a folder or a glob of files; "manifest" for a JSONL file with one card per line; "cards" for inline text you already hold. With "from" and no "map" the defaults read id/ref as the card ref, text/line/content as the body and a "messages" array as chat turns, keeping every other field as meta; give "map" (values are ".dot.path" or a "{a.b}" template) when that guesses wrong. sort, limit and sample work with EVERY source and run before anything is copied — sort by the tool's own confidence and cap it: 200 chosen cards get reviewed, 4,000 do not.

Config defaults are single mode, optional notes, name+email identity, coverage order, no completion threshold. Change them when: prompt whenever you can name the question; feedback "on_reject" when you need to know WHY something is bad (it has no effect outside single mode — there is no reject to ask about); completion.min_reviews_per_card 2 whenever disagreement matters; order "fixed" when sequence matters; identity "anonymous" when you do not need names; target N to give a reviewer a finish line on a long queue. NEVER ask for a label as free text when a closed set would do: that is what \`choose\` and \`select\` are for, and a fixed \`options\` list needs no normalising afterwards.

Results: consensus is the majority of non-skip verdicts, and a tie is "contested". Every card carries n (how many people judged it) and agreement. Contested cards are yours to hold and report to the user, never to resolve yourself. The summary format groups notes by verdict and tags each with the card ref.

Gotchas: set each card's ref to something you can map back to the source file or record, because ref is what every output echoes back. The share link dies if the daemon restarts — call share_queue again and tell the user the link changed. Media over 20 MB is slow over the tunnel. get_results without out= returns the whole document, so read format "summary" first.

Read the trainything://guide resource for the full workflow, the mapping rules, and worked examples.`;

/**
 * The `trainything://guide` resource. Keep at or under 210 lines — it grew
 * with the mode family (plan-modes §2.7): five gestures and their two worked
 * examples do not fit in the 150 the two-mode guide needed.
 */
export const GUIDE = `# TrainyThing — the whole workflow

TrainyThing turns a batch of generated outputs into structured human feedback: you queue up what you
made, a human judges it one thing at a time in a browser, and you read back verdicts and notes.

## Before you create a queue, know the answers to

1. **What gesture, and so what data** — see the five modes below. This is the decision everything else follows from.
2. **The question** — \`prompt\`, seen on every card: "Is this really Holmes speaking?".
3. **What counts as a yes** — the sentence or two the reviewer reads before starting. That is \`intro\`.
4. **Are reasons needed** — \`feedback: "on_reject"\` to learn *why* something is bad, \`"required"\` for a note on every card.
5. **How many eyes** — \`completion.min_reviews_per_card: 2\` (or 3) whenever disagreement matters.
6. **How much of the data actually needs a human** — all 4,000 records, or the 200 the tool is least sure about (\`sort\` + \`limit\`, or \`sample\`)?

**If the request does not settle one of these, ask the user** — a queue built on a guessed question wastes a person's afternoon.

## The five modes

| \`mode\` | The reviewer… | Verdict in the results | What it trains |
|---|---|---|---|
| \`single\` | says yes or no | \`"accept"\` / \`"reject"\` / \`"skip"\` | filters, guardrails, a yes/no head |
| \`pair\` | picks this or that | \`"a"\` / \`"b"\` | DPO, reward models |
| \`choose\` | picks one of N | an option id, e.g. \`"angry"\` | a classifier: class label + distribution |
| \`select\` | picks any of N | a list of ids, \`[]\` for none | taggers, multi-label heads |
| \`match\` | pairs left items with right items | \`[["left-1","right-3"], …]\` | attribution, retrieval, contrastive pairs |

\`skip\` exists in every mode and never votes. \`choose\` and \`select\` take \`options\`: 2–12 \`{id, label, hint?}\`,
where \`id\` is what every result format echoes (keep it short and stable) and \`label\` is the word the reviewer
taps. A card may carry its own \`options\` to override the queue's. \`match\` cards come from a \`manifest\` (or
\`cards\`), because each item needs \`side: "left" | "right"\` — 1–6 per side — which a flat record cannot say.

**Once a queue has cards** you may reword a label or append an option, but removing or renaming an \`id\` is a
409: judgments already refer to it. \`mode\` locks the same way.

## The loop

1. **\`create_queue\`** — a title, the \`prompt\` every card asks, an \`intro\` in markdown saying what
   "good" means, plus any config. Returns \`queue_id\`, \`local_url\`, \`share_url\`.
2. **\`add_cards\`** — exactly one of \`from\`, \`paths\`, \`manifest\`, \`cards\`. One card is one thing a
   human judges with one gesture.
3. **\`share_queue\`** — opens a tunnel and returns a public link; \`public: true\` on \`create_queue\`
   does the same at creation. Skip it only when the user is at this machine: \`local_url\` works there.
4. **Surface the link to the user, verbatim**, and say how to review: accept or reject with the
   buttons or the \`←\` / \`→\` keys, \`S\` to skip; with \`feedback: "on_reject"\`, they are asked why.
5. **Do not block.** No tool waits for a human. Poll \`get_status\` (\`cards\`, \`judged\`, \`coverage\`,
   \`contested\`, \`done\`) with backoff — 30s, 60s, 120s — or let the user tell you. Never sleep.
6. **\`get_results\`** — \`"summary"\` to read as prose, \`"labels"\` to prune a dataset,
   \`"preferences"\` for pair-mode pairs, \`"json"\` for everything; \`out: "<path>"\` writes it to a file.
7. Act on the notes, then **\`close_queue\`**. **\`list_queues\`** shows what is open in this project.

## Which ingest form

- **\`from\`** — a file of records: any JSON array (or an object plus \`select: "data.pairs"\`), JSONL,
  or CSV — the path for whatever a tool already emitted, no jq step needed. With no \`map\` the
  defaults read \`id\` or \`ref\` as the card ref (else the record's 1-based index), \`text\` / \`line\` /
  \`content\` as the body, a \`messages\` array as chat turns, and keep every other field in \`meta\`. Give \`map\` when those guess wrong: every value is a SPEC — a leading \`.\`
  makes it a dot-path into the record (\`.line\`, \`.meta.chain_id\`, \`.turns[0].text\`), anything else a
  template whose \`{a.b}\` placeholders are filled in. \`map.meta\` is a list of dot-paths (\`["*"]\`
  keeps the whole record); \`map.items\` is two specs for pair mode.

  An extractor emitting \`{"id","line","context","confidence","needs_review"}\`, showing each line in
  context and reviewing only the 200 that most need it:

  \`\`\`
  add_cards  queue_id: q_1f0, from: "./flagged.jsonl",
             map: {ref: ".id", text: "{context}\\n\\n>> {line}", meta: [".confidence", ".needs_review"]},
             sort: [{by: "meta.needs_review", order: "desc"}, {by: "meta.confidence"}],
             limit: 200
  \`\`\`

  A chat log needs no map at all: \`{"messages":[{"role","content"},…],"metadata":{"pair_id":…}}\`
  is one card per conversation, rendered as turns, with \`metadata.pair_id\` as the ref.

  \`\`\`
  add_cards  queue_id: q_2a4, from: "./dialogue.jsonl", sample: 100
  \`\`\`

- **\`paths\`** — a folder, a glob, or a list of files; absolute or relative to your working
  directory. One file is one single-item card, \`kind\` comes from the extension and \`ref\` from the
  filename. An \`items.jsonl\` next to the files is honoured as their manifest (refs, prompts, labels, meta).
- **\`manifest\`** — a JSONL file, one card per line: the explicit form. Short form (fields at top
  level) and long form (an \`items\` array) both work; a relative \`src\` resolves against the file:

  \`\`\`jsonl
  {"ref":"s042","kind":"image","src":"./out/s042.png","prompt":"Hair correct?","label":"variant 3"}
  {"ref":"l0311","kind":"text","text":"\\"You always say that,\\" Ellis muttered."}
  {"ref":"p07","prompt":"Which is better?","items":[{"kind":"image","src":"./a.png","ref":"a"},{"kind":"image","src":"./b.png","ref":"b"}]}
  \`\`\`

- **\`cards\`** — inline, for text you already hold in context. Same short and long forms.

\`sort\`, \`limit\` and \`sample\` apply to **every** source, before anything is fetched or copied. Pair
mode needs exactly two items per card, and files are copied into TrainyThing's store at add time, so
moving or regenerating the originals mid-review is safe.

## Configuration

| Field | Values | Default | Change it when |
|---|---|---|---|
| \`title\` | string | required | always — the reviewer sees it |
| \`prompt\` | string | none | you can name the question every card asks — nearly always |
| \`slug\` | letters, digits, dashes | from the title | the user names the link (\`/r/jarvis-visualizer\`); it doubles as the queue handle. \`random\` for an unguessable token — a slug is guessable, and only the random tunnel hostname hides it |
| \`intro\` | markdown | none | almost always: it is where "what counts as good" goes |
| \`mode\` | \`single\`, \`pair\`, \`choose\`, \`select\`, \`match\` | \`single\` | pick the gesture that yields the data you want — see the table above |
| \`options\` | 2–12 \`{id, label, hint?}\` | none | required by \`choose\` and \`select\`, rejected by the rest |
| \`feedback\` | \`off\`, \`optional\`, \`on_reject\`, \`required\` | \`optional\` | \`on_reject\` when you need to know **why** something is bad (single mode only; elsewhere it reads as \`optional\`) |
| \`identity\` | \`name_email\`, \`anonymous\` | \`name_email\` | \`anonymous\` when you do not need to know who judged what |
| \`order\` | \`coverage\`, \`fixed\` | \`coverage\` | \`fixed\` when sequence matters (dialogue in order) |
| \`completion.min_reviews_per_card\` | int | unset | \`2\` (or \`3\`) whenever disagreement matters — one reviewer cannot disagree with themselves |
| \`completion.deadline\` | ISO datetime | unset | time-boxed reviews |
| \`target\` | int | unset | long queues: the reviewer is thanked after this many cards and may carry on |
| \`public\` | bool | \`false\` | \`true\` to get the share link at creation instead of calling \`share_queue\` |

\`coverage\` order serves the least-judged cards first so several reviewers spread out evenly, and a
reviewer never sees a card twice. With no completion threshold the queue is "done" only when you
close it: read \`get_status\` and decide.

## Reading results

Consensus is the **majority of non-skip verdicts**; a tie is \`contested\`. Each card carries \`n\` (how
many judged it) and \`agreement\`, so \`n: 1, agreement: 1.0\` is one opinion, not a verdict to trust.

- **\`summary\`** — markdown: a headline of counts, then notes grouped by verdict and tagged with the
  card \`ref\`. Start here — it is what lets you say "7 of 12 rejections mention hair colour".
- **\`labels\`** — JSONL, one line per card: the file to read for a dataset. \`verdict\` is the consensus,
  \`"contested"\` or \`"unjudged"\`, and \`label\` is whatever the card displayed (the seam for propose-then-verify).
  \`{"ref":"l0311","label":null,"verdict":"accept","accept":2,"reject":0,"skip":0,"n":2,"contested":false,"notes":[]}\`
  \`{"ref":"p_118","label":null,"verdict":"smug","counts":{"smug":2,"happy":1},"n":3,"contested":false,"notes":[]}\`
- **\`preferences\`** — JSONL, pair mode only: \`chosen\` / \`rejected\` per non-contested card
  (contested ones are excluded unless you pass \`include_contested: true\`).
- **\`json\`** — the canonical document: every card, item and judgment. Large, so prefer
  \`out: "results.json"\` and read the file rather than pulling it all into context.

**Contested cards are yours to hold, not to resolve.** Report them and let the user decide.

## Gotchas

- **\`ref\` is echoed back everywhere** — set it to something you can map back to the source file or
  record; with \`paths\` it is the filename, with \`from\` it is \`map.ref\`.
- **The share link dies if the daemon restarts.** Call \`share_queue\` again; on \`changed: true\` tell
  the user the old link is dead and give them the new one.
- **Media over 20 MB per item** is slow to load over the tunnel. Downscale first when you can.
- **\`get_results\` without \`out\` returns the whole document.** Read \`summary\` first.
- **ComfyUI users have a node pack** (\`comfyui-trainything\`, installed into \`custom_nodes/\`). The queue it
  makes is an ordinary queue, so \`get_results\` with \`summary\` and \`labels\` work on it unchanged.

## Worked example — a folder of images

\`\`\`
create_queue  title: "Batch 07 sprites", prompt: "Is this on-model for Mira?",
              intro: "Reference: Mira, red bob haircut, green scarf. Reject anything off-model.",
              feedback: "on_reject"
add_cards     queue_id: q_8f2, paths: ["./out/batch-07"]
share_queue   queue_id: q_8f2
-> tell the user: "Review link: <url>. Accept to keep, Reject to drop; you'll be asked why."
get_status    queue_id: q_8f2, then get_results format: "summary"  (30s / 60s / 120s backoff)
-> read the rejection notes, find the cluster, change the generation prompt.
\`\`\`

## Worked example — a class label with \`choose\`, which is a classifier's training set

\`\`\`
create_queue  title: "What is Peter feeling?", prompt: "What is Peter feeling here?", mode: "choose",
              options: [{id: "neutral", label: "Neutral"}, {id: "happy", label: "Happy"},
                        {id: "smug", label: "Smug", hint: "proud, nonchalant"}, {id: "angry", label: "Angry"}],
              order: "fixed", target: 180
add_cards     queue_id: q_pan, from: "./lines.jsonl",
              map: {ref: ".id", text: "{context}\\n\\n>> PETER: {line}", meta: ["*"]},
              sort: [{by: "meta.narrative_order"}]
-> tell the user: "Link: <url>. One tap per line — the emotions are on screen, 1-9 on a keyboard."
get_results   queue_id: q_pan, format: "labels", out: "labels.jsonl"
-> every line is {ref, label, verdict: "<option id>", counts, n, contested}: the training set.
\`\`\`

## Worked example — verify a model's own guesses with \`single\`

Once a model exists, a second pass is cheaper per label than the first: show its pick and ask only whether it
is right. Put the proposed answer in the card's \`label\` (\`map.label\`), sort by the model's confidence so the
least certain come first, and read the rejects back out of \`labels.jsonl\`.

\`\`\`
create_queue  title: "Did it read Peter right?", prompt: "Is that what Peter is feeling?",
              mode: "single", feedback: "on_reject", order: "fixed"
add_cards     queue_id: q_v, from: "./verify.jsonl", map: {ref: ".id", text: ".line", label: ".pick",
              meta: ["*"]}, sort: [{by: "meta.confidence", order: "asc"}]
get_results   queue_id: q_v, format: "labels", out: "verified.jsonl"
-> accept keeps the card's label as the answer; reject means the label was wrong, so ask again with a
   small \`choose\` queue over just those refs.
\`\`\`

## Worked example — an extractor's records, two reviewers per line

\`\`\`
create_queue  title: "Ellis dialogue candidates", prompt: "Is this really Ellis speaking?",
              intro: "Approve lines that sound like Ellis. Reject anything that doesn't.",
              completion: {min_reviews_per_card: 2}, target: 50, order: "fixed"
add_cards     queue_id: q_c11, from: "./candidates.jsonl", map: {ref: ".id", text: ".line",
              meta: [".confidence"]}, sort: [{by: "meta.confidence"}], limit: 150
share_queue   queue_id: q_c11
-> tell the user: "Link for the writers: <url>. 150 least-certain lines, two reviews each."
get_results   queue_id: q_c11, format: "labels", out: "labels.jsonl"
-> drop the rejects, hold the contested lines and list them for the user.
\`\`\`
`;
