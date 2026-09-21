#!/usr/bin/env python3
"""Ask the model what it is unsure about, and turn that into round two.

    uv run demo/laya/uncertain.py --model runs/r1 --pool out/pool.jsonl

Writes `out/verify.jsonl`: every pool line with the model's own pick and its
confidence. `add --label .pick --sort meta.confidence:asc` then puts the pick on
the card and the least certain lines first, which is the whole trick — the same
quarter of an hour spent where the model is actually confused.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from laya_io import read_jsonl  # noqa: E402

INSTRUCTIONS = "What is Peter feeling in this line?"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--model", type=Path, required=True)
    parser.add_argument("--pool", type=Path, default=HERE / "out/pool.jsonl")
    parser.add_argument("--options", type=Path, default=HERE / "emotions.json")
    parser.add_argument("--out", type=Path, default=HERE / "out/verify.jsonl")
    parser.add_argument("--device", default="cuda")
    args = parser.parse_args()

    import laya

    options = json.loads(args.options.read_text(encoding="utf8"))
    labels = {o["id"]: o["label"] for o in options}
    questions = {
        "emotion": {
            "type": "choice",
            "instructions": INSTRUCTIONS,
            "criteria": {o["id"]: o.get("hint") or o["label"] for o in options},
        }
    }

    agent = laya.Agent(str(args.model), device=args.device)
    rows = read_jsonl(args.pool)
    out = []
    for row in rows:
        result = agent.predict({"context": row.get("context") or "", "line": row["line"]}, questions)
        answer = result["answers"]["emotion"]
        out.append({
            **row,
            # `pick` is the id, which is what a corrected label has to be; the
            # card shows it through `--label .pick`, so the reviewer reads the
            # id. Short lowercase words were chosen for exactly this reason.
            "pick": answer["choice"],
            "pick_label": labels.get(answer["choice"], answer["choice"]),
            "confidence": round(float(answer.get("confidence", 0.0)), 4),
        })

    out.sort(key=lambda r: r["confidence"])
    args.out.parent.mkdir(parents=True, exist_ok=True)
    with args.out.open("w", encoding="utf8") as handle:
        for row in out:
            handle.write(json.dumps(row, ensure_ascii=False) + "\n")

    if out:
        lo, hi = out[0]["confidence"], out[-1]["confidence"]
        print(f"wrote {len(out)} lines to {args.out}  (confidence {lo:.2f} … {hi:.2f})")
        print("least sure:")
        for row in out[:5]:
            print(f"  {row['confidence']:.2f}  {row['pick']:8s} {row['line'][:70]}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
