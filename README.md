# TrainyThing

Queue up generated things, have a human judge them one at a time on a phone,
and get structured verdicts back. For agents, pipelines and anyone who has
ever typed "take a look and tell me which ones work".

```
npx trainything
```

That starts the local server (it keeps running in the background) and opens
the owner dashboard. Node 22.5 or newer is the only requirement.

## What it does

- **A batch becomes a queue.** Images, audio, video, text, A/B pairs, records:
  one card per item, in a browser, built for a thumb.
- **One tap per card.** Keep or reject, A or B, one of N, any of N. A reason
  when it matters. Undo.
- **Several reviewers, one answer.** Share a link; votes are tallied per card,
  ties are flagged as contested, and the queue knows when it is done.
- **Verdicts come back as data.** JSON, label lines, preference pairs, or a
  summary, with every note and whatever metadata the card carried.
- **Local by default.** One SQLite file and a blob folder on your machine. A
  public link is one flag away, through a tunnel, when the reviewer is not on
  your network.

## The walkthrough

```
trainything create --title "Batch 07 sprites" --prompt "Keep this sprite?" --feedback on_reject
trainything add batch-07-sprites ./sprites            # files, folders or globs
trainything share batch-07-sprites                    # a link that works off this machine
trainything wait batch-07-sprites                     # blocks until every card is judged
trainything results batch-07-sprites --format summary
trainything results batch-07-sprites --format json --out ./out/results.json
```

`create` with no `--title` in a terminal walks you through the questions.
`trainything --help` lists every command; each one has `--help` of its own.

## Front doors

- **Claude Code.** A plugin with a skill that makes the queue, hands you the
  link and reads your verdicts back:
  `/plugin install trainything --marketplace ryanrinkel/trainything`.
- **Other agents.** `trainything mcp` is a stdio MCP server with the same
  verbs: `claude mcp add trainything -- npx -y trainything mcp`.
- **ComfyUI.** The [comfyui-trainything](https://github.com/ryanrinkel/comfyui-trainything)
  node pack sends a batch from the canvas to a phone and waits for the
  keepers, the notes and the seeds.
- **Your code.** The server speaks plain HTTP; the owner token is in
  `~/.trainything/config.json`.

## Modes

| `--mode` | The reviewer | What comes back |
|---|---|---|
| `single` (default) | keep or reject | labels, with reasons on rejects |
| `pair` | A or B | preference pairs |
| `choose` | one of your options | one label per card |
| `select` | any of your options | a set per card |
| `match` | places lines on a board | the matches |

## Where things live

`~/.trainything/` holds the database, the blobs, the config with the owner
token, and the server log. `TRAINYTHING_HOME` moves it; `TRAINYTHING_URL`
points the CLI at a server elsewhere.

## License

[Functional Source License, Version 1.1, MIT Future License](LICENSE.md)
(FSL-1.1-MIT): use it, change it, ship it, sell services around it; the one
thing it forbids is offering a competing hosted TrainyThing. Each release
becomes MIT two years after it ships.
