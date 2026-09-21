#!/usr/bin/env python3
"""The verify pass's rejects, as a `choose` queue's worth of records.

    uv run demo/laya/fix_set.py --labels out/round2-labels.jsonl

A reject in the verify queue says "not that" and nothing more. This writes the
lines it said that about, so the owner can be asked the open question about
twenty cards instead of a hundred and eighty.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent


def read_jsonl(path: Path) -> list[dict]:
    return [json.loads(line) for line in path.read_text(encoding="utf8").splitlines() if line.strip()]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--labels", type=Path, default=HERE / "out/round2-labels.jsonl")
    parser.add_argument("--lines", type=Path, default=HERE / "out/lines.jsonl")
    parser.add_argument("--out", type=Path, default=HERE / "out/fix.jsonl")
    args = parser.parse_args()

    states = {row["id"]: row for row in read_jsonl(args.lines)}
    labels = read_jsonl(args.labels)
    rejected = [l for l in labels if l.get("verdict") == "reject"]
    contested = [l for l in labels if l.get("verdict") == "contested"]

    rows = []
    for label in rejected + contested:
        row = states.get(label["ref"])
        if row is None:
            continue
        # What the model guessed rides along in meta so the fix queue's results
        # can still say what it was corrected FROM.
        rows.append({**row, "rejected_pick": label.get("label")})

    args.out.parent.mkdir(parents=True, exist_ok=True)
    with args.out.open("w", encoding="utf8") as handle:
        for row in rows:
            handle.write(json.dumps(row, ensure_ascii=False) + "\n")

    judged = sum(1 for l in labels if l.get("verdict") not in (None, "unjudged"))
    rate = len(rejected) / judged if judged else 0.0
    print(f"wrote {len(rows)} lines to ask again ({len(rejected)} rejected, {len(contested)} contested)")
    print(f"reject rate: {rate:.1%} of {judged} judged")
    if rate > 1 / 3:
        print("  over a third — `choose` was the right mode for round two after all (§5.8)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
