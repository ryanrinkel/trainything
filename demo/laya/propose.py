#!/usr/bin/env python3
"""Claude's guess at what Peter is feeling, one line at a time.

Imported by `build_data.py --propose`; runnable on its own to re-tag a file.

Round one never shows this to anyone. A proposed answer on the card would
anchor the reviewer, and an anchored label measures the proposer, not the
reader. It is kept for two jobs that both happen after the fact:

  * `eval.py` reports how often Claude and the human agreed, which is the
    cheapest available read on how hard the question is; and
  * the criteria wording Claude is given here is the same wording Laya is
    given at `to_laya.py` time, so a disagreement is about the line and not
    about two different questions.

Cost: one batch request per line, at the Batch API's half price.
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent

SYSTEM = (
    "You are labelling dialogue from J. M. Barrie's Peter and Wendy for a training set. "
    "You are given a line spoken by Peter Pan and the line he is answering. "
    "Pick the ONE emotion from the list that best fits Peter's line. "
    "Peter is often two things at once; pick the stronger. Use neutral when nothing else fits."
)


def criteria(options: list[dict]) -> dict[str, str]:
    """The option list as Laya's `criteria` mapping — one wording, two consumers."""
    return {option["id"]: option.get("hint") or option["label"] for option in options}


def prompt_for(row: dict, options: list[dict]) -> str:
    lines = ["Emotions to choose from:"]
    for option in options:
        hint = option.get("hint")
        lines.append(f"- {option['id']}: {option['label']}" + (f" — {hint}" if hint else ""))
    context = row.get("context") or "(no preceding line)"
    lines += [
        "",
        f"Said to Peter: {context}",
        f"PETER: {row['line']}",
        "",
        "Which emotion fits Peter's line?",
    ]
    return "\n".join(lines)


def tag_lines(rows: list[dict], options_path: Path, model: str = "claude-opus-5") -> None:
    """Adds `proposed` and `proposer_confidence` to every row, in place."""
    try:
        import anthropic
        from anthropic.types.message_create_params import MessageCreateParamsNonStreaming
        from anthropic.types.messages.batch_create_params import Request
    except ImportError:
        sys.exit("the proposer needs the anthropic SDK: uv sync --extra propose")

    options = json.loads(options_path.read_text(encoding="utf8"))
    ids = [option["id"] for option in options]
    schema = {
        "type": "object",
        "properties": {
            "emotion": {"type": "string", "enum": ids},
            "confidence": {"type": "number", "minimum": 0, "maximum": 1},
        },
        "required": ["emotion", "confidence"],
        "additionalProperties": False,
    }

    client = anthropic.Anthropic()
    by_id = {row["id"]: row for row in rows}
    requests = [
        Request(
            custom_id=row["id"],
            params=MessageCreateParamsNonStreaming(
                model=model,
                max_tokens=256,
                system=SYSTEM,
                messages=[{"role": "user", "content": prompt_for(row, options)}],
                # A closed set in, a closed set out: nothing to parse, nothing
                # to normalise, and no chance of a ninth emotion appearing.
                output_config={"format": {"type": "json_schema", "schema": schema}},
            ),
        )
        for row in rows
    ]

    print(f"proposing {len(requests)} labels with {model} (batch API)...")
    batch = client.messages.batches.create(requests=requests)
    while True:
        status = client.messages.batches.retrieve(batch.id)
        if status.processing_status == "ended":
            break
        counts = status.request_counts
        print(f"  {status.processing_status}: {counts.succeeded} done, {counts.processing} running")
        time.sleep(30)

    ok = 0
    for result in client.messages.batches.results(batch.id):
        row = by_id.get(result.custom_id)
        if row is None or result.result.type != "succeeded":
            continue
        text = next((b.text for b in result.result.message.content if b.type == "text"), "")
        try:
            answer = json.loads(text)
        except json.JSONDecodeError:
            continue
        row["proposed"] = answer["emotion"]
        row["proposer_confidence"] = answer["confidence"]
        ok += 1
    print(f"tagged {ok}/{len(rows)} lines")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--lines", type=Path, default=HERE / "out/lines.jsonl")
    parser.add_argument("--options", type=Path, default=HERE / "emotions.json")
    parser.add_argument("--model", default="claude-opus-5")
    args = parser.parse_args()

    rows = [json.loads(line) for line in args.lines.read_text(encoding="utf8").splitlines() if line.strip()]
    tag_lines(rows, options_path=args.options, model=args.model)
    with args.lines.open("w", encoding="utf8") as handle:
        for row in rows:
            handle.write(json.dumps(row, ensure_ascii=False) + "\n")
    print(f"rewrote {args.lines}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
