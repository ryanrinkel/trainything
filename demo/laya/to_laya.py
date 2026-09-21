#!/usr/bin/env python3
"""labels.jsonl (TrainyThing) -> train.jsonl (Laya).

    uv run demo/laya/to_laya.py --labels out/round1-labels.jsonl
    uv run demo/laya/to_laya.py --labels out/round1-labels.jsonl,out/round2-labels.jsonl,out/round3-labels.jsonl

This is the whole consumer side of TrainyThing: one file in, one file out, and
no join back through results.json — which is exactly what `label` on every
labels line bought us.

How each mode's line becomes a training example:

  choose  the verdict IS the label, and `counts / n` is the distribution the
          room actually produced. A card three people all called "smug" and a
          card that went 2-1 are not the same evidence, and the soft target
          keeps the difference instead of flattening it to one-hot.
  single  the card's `label` was the model's own pick. An accept confirms it,
          so the label stands. A reject says only that the pick was wrong, not
          what was right — so the line is DROPPED here, and the fix queue
          supplies the replacement as a `choose` line.
  contested / unjudged  dropped. Nothing to learn from a tie.

Later files win: a ref that appears in both the verify pass and the fix pass
ends up with the fix pass's answer.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent

INSTRUCTIONS = "What is Peter feeling in this line?"


def read_jsonl(path: Path) -> list[dict]:
    return [json.loads(line) for line in path.read_text(encoding="utf8").splitlines() if line.strip()]


def criteria_from(options: list[dict]) -> dict[str, str]:
    return {option["id"]: option.get("hint") or option["label"] for option in options}


def distribution(counts: dict[str, int] | None, n: int, ids: list[str], fallback: str) -> dict[str, float]:
    """counts / n over the full option list; a one-hot when there are no counts."""
    if counts and n > 0:
        total = sum(counts.get(i, 0) for i in ids)
        if total > 0:
            return {i: round(counts.get(i, 0) / total, 6) for i in ids}
    return {i: (1.0 if i == fallback else 0.0) for i in ids}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--labels", required=True, help="one labels.jsonl, or several comma-separated (later files win)")
    parser.add_argument("--lines", type=Path, default=HERE / "out/lines.jsonl", help="the states, by ref")
    parser.add_argument("--options", type=Path, default=HERE / "emotions.json")
    parser.add_argument("--out", type=Path, default=HERE / "out/train.jsonl")
    args = parser.parse_args()

    options = json.loads(args.options.read_text(encoding="utf8"))
    ids = [option["id"] for option in options]
    criteria = criteria_from(options)
    states = {row["id"]: row for row in read_jsonl(args.lines)}

    answers: dict[str, dict] = {}
    stats = {"choose": 0, "confirmed": 0, "rejected": 0, "contested": 0, "unjudged": 0, "unknown_ref": 0}

    for name in args.labels.split(","):
        path = Path(name.strip())
        if not path.is_absolute():
            path = (HERE / path) if (HERE / path).exists() else path
        for label in read_jsonl(path):
            ref = label["ref"]
            if ref not in states:
                stats["unknown_ref"] += 1
                continue
            verdict = label.get("verdict")

            if verdict in ("contested", "unjudged"):
                stats["contested" if verdict == "contested" else "unjudged"] += 1
                answers.pop(ref, None)
                continue

            if verdict == "accept":
                # A `single` verify card: the model's pick was on the card.
                pick = label.get("label")
                if pick not in ids:
                    stats["unknown_ref"] += 1
                    continue
                stats["confirmed"] += 1
                answers[ref] = {"label": pick, "probabilities": {i: (1.0 if i == pick else 0.0) for i in ids}}
                continue

            if verdict == "reject":
                # Wrong, but we do not know what is right. The fix queue does.
                stats["rejected"] += 1
                answers.pop(ref, None)
                continue

            if isinstance(verdict, str) and verdict in ids:
                stats["choose"] += 1
                answers[ref] = {
                    "label": verdict,
                    "probabilities": distribution(label.get("counts"), label.get("n", 0), ids, verdict),
                }
                continue

            stats["unknown_ref"] += 1

    rows = []
    for ref, gold in answers.items():
        row = states[ref]
        rows.append({
            "id": ref,
            # The state is what the reviewer saw: the line, and the line it answers.
            "state": {"context": row.get("context") or "", "line": row["line"]},
            "questions": {"emotion": {"type": "choice", "instructions": INSTRUCTIONS, "criteria": criteria}},
            "gold": {"emotion": gold},
        })

    args.out.parent.mkdir(parents=True, exist_ok=True)
    with args.out.open("w", encoding="utf8") as handle:
        for row in rows:
            handle.write(json.dumps(row, ensure_ascii=False) + "\n")

    print(f"wrote {len(rows)} training examples to {args.out}")
    print(
        "  from: {choose} choose · {confirmed} confirmed · dropped {rejected} rejected, "
        "{contested} contested, {unjudged} unjudged".format(**stats)
    )
    if stats["unknown_ref"]:
        print(f"  {stats['unknown_ref']} labels had no line or no usable verdict")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
