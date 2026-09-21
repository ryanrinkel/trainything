#!/usr/bin/env python3
"""Turn the holmes-bot Peter Pan extraction into the demo's four JSONL files.

    uv run demo/laya/build_data.py
    uv run demo/laya/build_data.py --propose        # + Claude's guess per line

Nothing here talks to TrainyThing. It reads one directory, writes another, and
the person running the demo is the one who creates the queues (README §1).

The split is decided here, once, and never by a reviewer: 60 lines are held out
by `chain_id` so a scene never leaks between train and eval, and no human ever
sees them. What is left divides into round one and the pool for round two.
Splitting by chain rather than by line is the whole reason the held-out number
means anything — two halves of one exchange are not two independent examples.

Outputs, all under out/:

    lines.jsonl     every non-holdout line, with its context and metadata
    round1.jsonl    the blind `choose` pass (in narrative order)
    pool.jsonl      the lines round two will ask about
    holdout.jsonl   never reviewed, never trained on; eval.py's only input
    beats.jsonl     demo 2: the `select` pass
    whosaid.jsonl   demo 3: a `match` manifest, answer key in meta
"""
from __future__ import annotations

import argparse
import hashlib
import json
import random
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
DEFAULT_SOURCE = Path.home() / "Desktop/projects/holmes-bot/characters/peter-pan/findings/peter-pan"

# The eight faces, in the order the chips appear. §5.1's fold-in table, as code:
# every open-vocabulary state the extractor emitted maps to exactly one of these.
FOLD_IN = {
    "happy": [
        "playful", "teasing", "excited", "excitement", "joyful", "enthusiastic",
        "amused", "flirtatious", "suggestive", "friendly", "triumphant",
    ],
    "smug": [
        "proud", "confident", "nonchalant", "boastful", "indifferent", "detached",
        "didactic", "assertive", "directive", "mocking", "manipulative",
    ],
    "angry": [
        "defiant", "irritated", "threatening", "rebellious", "confrontational",
        "stern", "curt", "rebuking", "taunting", "angry", "defensive",
    ],
    "sad": ["wistful", "fatalistic", "guilty", "conflicted", "solemn", "sad"],
    "worried": ["urgent", "alarmed", "concern", "concerned", "worried", "protective", "searching"],
    "curious": ["confused", "inquisitive", "puzzled", "curious", "contemplative", "introspective", "reflective"],
    "tender": ["affectionate", "encouraging", "reassuring", "empathetic", "admiring", "hopeful", "polite"],
    "neutral": [
        "neutral", "responsive", "agreeable", "serious", "evasive", "avoidant",
        "determined", "contradictory", "exposition",
    ],
}
_BY_STATE = {state: emotion for emotion, states in FOLD_IN.items() for state in states}

HOLDOUT_TARGET = 60
ROUND1_TARGET = 180
BEATS_TARGET = 120
WHOSAID_CARDS = 60
LINES_PER_CARD = 4


def fold(state: str | None) -> str | None:
    """An extractor's open-vocabulary emotion -> one of the eight, or None."""
    if not state:
        return None
    return _BY_STATE.get(state.strip().lower())


def stable_key(value: str) -> str:
    """A deterministic shuffle key: the same split on every machine, forever."""
    return hashlib.sha256(value.encode("utf8")).hexdigest()


def write_jsonl(path: Path, rows: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf8") as handle:
        for row in rows:
            handle.write(json.dumps(row, ensure_ascii=False) + "\n")
    print(f"  {path.relative_to(HERE.parent.parent)}  {len(rows)} lines")


def load_pairs(source: Path) -> list[dict]:
    path = source / "bundle/dialogue_pairs.json"
    if not path.exists():
        sys.exit(f"no dialogue_pairs.json at {path} — pass --source")
    pairs = json.loads(path.read_text(encoding="utf8"))
    # narrative_order sorts within a chain; chain order is the file's own.
    return sorted(pairs, key=lambda p: (p.get("chain_id") or "", p.get("narrative_order") or 0))


def split_by_chain(pairs: list[dict]) -> tuple[list[dict], list[dict], list[dict]]:
    """holdout / round one / pool, whole chains at a time."""
    by_chain: dict[str, list[dict]] = {}
    for pair in pairs:
        by_chain.setdefault(pair.get("chain_id") or f"solo_{pair['id']}", []).append(pair)

    chains = sorted(by_chain, key=stable_key)
    holdout: list[dict] = []
    round1: list[dict] = []
    pool: list[dict] = []
    for chain in chains:
        lines = by_chain[chain]
        if len(holdout) < HOLDOUT_TARGET:
            holdout.extend(lines)
        elif len(round1) < ROUND1_TARGET:
            round1.extend(lines)
        else:
            pool.extend(lines)
    return holdout, round1, pool


def to_line(pair: dict) -> dict:
    """The demo's own row shape: everything a card, a chart or a model needs."""
    return {
        "id": pair["id"],
        "line": pair["line"],
        "context": pair.get("context") or "",
        "interlocutor": pair.get("interlocutor"),
        "register": pair.get("register"),
        "chain_id": pair.get("chain_id"),
        "narrative_order": pair.get("narrative_order"),
        # The extractor's own open-vocabulary guess, folded into the eight where
        # it folds. Kept as a WEAK signal for eval.py to report against; it is
        # never a training label and no reviewer ever sees it.
        "extractor_state": pair.get("emotional_state"),
        "extractor_emotion": fold(pair.get("emotional_state")),
        "extractor_confidence": pair.get("confidence"),
    }


def build_beats(lines: list[dict]) -> list[dict]:
    """Demo 2's source: the first N round-one-and-pool lines, in order."""
    ordered = sorted(lines, key=lambda l: (l["chain_id"] or "", l["narrative_order"] or 0))
    return ordered[:BEATS_TARGET]


def build_whosaid(source: Path, rng: random.Random, want_cards: int = WHOSAID_CARDS) -> list[dict]:
    """Demo 3's match manifest.

    Every `user` turn in a conversation was spoken by the person the system line
    names, so the answer key exists before anyone reviews — which is the point:
    this queue measures the gesture, not a model.

    Two things the source data decides for us. Peter talks to Wendy far more
    than to anyone else, so a card of four lines from four *different* speakers
    would exhaust the minor cast after a dozen cards; instead a speaker may say
    two of the four, which is the many-to-one case `match` was built for. And
    the right column is padded with a speaker who said none of these lines, so
    no card is answerable by elimination alone.
    """
    path = source / "jsonl/conversations.jsonl"
    if not path.exists():
        print(f"  (no conversations.jsonl at {path}; skipping whosaid.jsonl)")
        return []

    by_speaker: dict[str, list[str]] = {}
    for raw in path.read_text(encoding="utf8").splitlines():
        if not raw.strip():
            continue
        convo = json.loads(raw)
        messages = convo.get("messages", [])
        system = next((m["content"] for m in messages if m["role"] == "system"), "")
        marker = "in conversation with "
        if marker not in system:
            continue
        speaker = system.split(marker, 1)[1].split(".", 1)[0].strip()
        if not speaker:
            continue
        for message in messages:
            text = message["content"].strip()
            if message["role"] == "user" and len(text) > 12:
                by_speaker.setdefault(speaker, []).append(text)

    # A speaker with a single line can still be a decoy, but never a source:
    # one line means one card, and then the name is a giveaway forever after.
    remaining = {s: list(dict.fromkeys(lines)) for s, lines in by_speaker.items() if len(set(lines)) >= 2}
    cast = sorted(remaining)
    decoys = sorted(by_speaker)
    if len(cast) < 2:
        print(f"  (only {len(cast)} speakers with enough lines; skipping whosaid.jsonl)")
        return []
    for lines in remaining.values():
        rng.shuffle(lines)

    # Peter talks to Wendy sixty-odd times and to the Never Bird once, so a
    # deck of sixty cards needs some lines to come round twice. Twice is the
    # cap: a third showing and the reviewer is answering from memory.
    MAX_PER_SPEAKER = 2
    MAX_USES_PER_LINE = 2
    everything = {s: list(lines) for s, lines in remaining.items()}
    uses: dict[str, int] = {}

    def refill(speaker: str) -> None:
        pool = [l for l in everything[speaker] if uses.get(l, 0) < MAX_USES_PER_LINE]
        rng.shuffle(pool)
        remaining[speaker] = pool

    cards: list[dict] = []
    while len(cards) < want_cards:
        for speaker in cast:
            if not remaining[speaker]:
                refill(speaker)
        if sum(len(v) for v in remaining.values()) < LINES_PER_CARD:
            break
        drawn: list[tuple[str, str]] = []
        used: dict[str, int] = {}
        # Deepest pool first, so Wendy's 64 lines carry the deck instead of
        # running the minor cast dry in the first dozen cards.
        while len(drawn) < LINES_PER_CARD:
            pool = [s for s in cast if remaining[s] and used.get(s, 0) < MAX_PER_SPEAKER]
            if not pool:
                break
            pool.sort(key=lambda s: (-len(remaining[s]), used.get(s, 0), s))
            # Among the deepest few, pick at random so the cards are not all the
            # same three names in the same order.
            speaker = rng.choice(pool[: min(4, len(pool))])
            text = remaining[speaker].pop()
            uses[text] = uses.get(text, 0) + 1
            drawn.append((speaker, text))
            used[speaker] = used.get(speaker, 0) + 1
        if len(drawn) < LINES_PER_CARD:
            break

        rng.shuffle(drawn)
        speakers = sorted(set(s for s, _ in drawn))
        # Pad the right column with names that said none of these lines.
        spare = [s for s in decoys if s not in speakers]
        rng.shuffle(spare)
        right_names = speakers + spare[: max(0, LINES_PER_CARD - len(speakers))]
        rng.shuffle(right_names)

        left = [{"text": text, "side": "left", "ref": f"left-{i}"} for i, (_, text) in enumerate(drawn, start=1)]
        right = [{"text": name, "side": "right", "ref": f"right-{i}"} for i, name in enumerate(right_names, start=1)]
        answer = {
            f"left-{i}": f"right-{right_names.index(speaker) + 1}"
            for i, (speaker, _) in enumerate(drawn, start=1)
        }
        speakers_by_ref = {f"left-{i}": speaker for i, (speaker, _) in enumerate(drawn, start=1)}

        cards.append({
            "ref": f"ws{len(cards) + 1:03d}",
            "items": left + right,
            # The key rides in meta, which results.json echoes untouched — so
            # scoring demo 3 is a join between two fields of one file.
            "meta": {"answer": answer, "speakers": speakers_by_ref},
        })

    repeated = sum(1 for n in uses.values() if n > 1)
    if len(cards) < want_cards:
        print(f"  (the source has {sum(len(set(v)) for v in by_speaker.values())} usable lines: {len(cards)} cards, not {want_cards})")
    elif repeated:
        print(f"  ({repeated} lines appear on two cards — Wendy says most of them and the deck is longer than she is)")
    return cards


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--source", type=Path, default=DEFAULT_SOURCE, help="the holmes-bot peter-pan findings directory")
    parser.add_argument("--out", type=Path, default=HERE / "out", help="where to write the JSONL files")
    parser.add_argument("--propose", action="store_true", help="also tag every line with Claude's guess (costs money)")
    parser.add_argument("--cards", type=int, default=WHOSAID_CARDS, help="how many match cards to try for")
    parser.add_argument("--seed", type=int, default=20260921)
    args = parser.parse_args()

    pairs = load_pairs(args.source)
    print(f"read {len(pairs)} Peter Pan lines from {args.source}")

    holdout, round1, pool = split_by_chain(pairs)
    print(f"split by chain: {len(holdout)} held out · {len(round1)} round one · {len(pool)} pool")

    holdout_rows = [to_line(p) for p in holdout]
    round1_rows = [to_line(p) for p in round1]
    pool_rows = [to_line(p) for p in pool]
    every = round1_rows + pool_rows

    if args.propose:
        from propose import tag_lines  # imported lazily: only this path needs an API key

        tag_lines(every + holdout_rows, options_path=HERE / "emotions.json")

    write_jsonl(args.out / "lines.jsonl", every)
    write_jsonl(args.out / "round1.jsonl", round1_rows)
    write_jsonl(args.out / "pool.jsonl", pool_rows)
    write_jsonl(args.out / "holdout.jsonl", holdout_rows)
    write_jsonl(args.out / "beats.jsonl", build_beats(every))
    write_jsonl(args.out / "whosaid.jsonl", build_whosaid(args.source, random.Random(args.seed), args.cards))

    folded = sum(1 for row in every if row["extractor_emotion"])
    print(f"\nthe extractor's own emotion folded into the eight for {folded}/{len(every)} lines")
    print("next: create the round-one queue — see demo/laya/README.md")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
