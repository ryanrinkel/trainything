#!/usr/bin/env python3
"""What the demo is for: the numbers, in one table.

    uv run demo/laya/eval.py --model runs/r1
    uv run demo/laya/eval.py --model runs/r2 --compare runs/r1 --chart

Every number is measured on `out/holdout.jsonl` — 60 lines, split off by chain
before anyone saw anything, never reviewed and never trained on. The zero-shot
row is the floor; the human agreement ceiling is the roof; a fine-tune that
does not clear the floor has told us the labels are noise, which is also a
result worth having.

The held-out labels are the ones the *extractor* produced, folded into the
eight. That is a weak key and it is named as one in the table: it is what
exists without spending more reviewer time on lines nobody will ever train on.
Pass `--gold labels.jsonl` to score against human labels instead, if a
holdout pass ever gets reviewed.
"""
from __future__ import annotations

import argparse
import json
import time
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from laya_io import base_dir, read_jsonl  # noqa: E402

INSTRUCTIONS = "What is Peter feeling in this line?"


def criteria_from(options: list[dict]) -> dict[str, str]:
    return {o["id"]: o.get("hint") or o["label"] for o in options}


def ece(pairs: list[tuple[bool, float]], bins: int = 10) -> float:
    """Expected calibration error: how far confidence is from being right."""
    if not pairs:
        return 0.0
    total = len(pairs)
    error = 0.0
    for b in range(bins):
        low, high = b / bins, (b + 1) / bins
        bucket = [p for p in pairs if (low < p[1] <= high) or (b == 0 and p[1] <= 0)]
        if not bucket:
            continue
        accuracy = sum(1 for hit, _ in bucket if hit) / len(bucket)
        confidence = sum(c for _, c in bucket) / len(bucket)
        error += (len(bucket) / total) * abs(accuracy - confidence)
    return error


def score_model(directory: str | None, rows: list[dict], gold: dict[str, str], questions: dict, device: str) -> dict:
    import laya

    agent = laya.Agent(directory, device=device) if directory else laya.load(base_dir(), device=device)
    hits, pairs, latencies = 0, [], []
    scored = 0
    for row in rows:
        want = gold.get(row["id"])
        if want is None:
            continue
        state = {"context": row.get("context") or "", "line": row["line"]}
        t0 = time.perf_counter()
        result = agent.predict(state, questions)
        latencies.append((time.perf_counter() - t0) * 1000)
        answer = result["answers"]["emotion"]
        pick = answer["choice"]
        confidence = float(answer.get("confidence", 0.0))
        scored += 1
        hit = pick == want
        hits += hit
        pairs.append((hit, confidence))
    return {
        "n": scored,
        "accuracy": hits / scored if scored else 0.0,
        "ece": ece(pairs),
        "latency_ms": sum(latencies) / len(latencies) if latencies else 0.0,
    }


def human_minutes(results_files: list[Path]) -> float:
    """Reviewer time, from the `ms` on every judgment (§5.8)."""
    total_ms = 0
    for path in results_files:
        doc = json.loads(path.read_text(encoding="utf8"))
        for card in doc.get("cards", []):
            for judgment in card.get("judgments", []):
                total_ms += judgment.get("ms") or 0
    return total_ms / 60000


def agreement_ceiling(results_files: list[Path]) -> tuple[float, int]:
    """How often two reviewers who saw the same card said the same thing.

    This is the number the model is actually chasing. On a subjective question
    it is well under 1, and an accuracy above it would mean the eval key is
    wrong, not that the model is superhuman.
    """
    agree = 0
    pairs = 0
    for path in results_files:
        doc = json.loads(path.read_text(encoding="utf8"))
        for card in doc.get("cards", []):
            verdicts = [j["verdict"] for j in card.get("judgments", []) if j["verdict"] != "skip"]
            if len(verdicts) < 2:
                continue
            for i in range(len(verdicts)):
                for j in range(i + 1, len(verdicts)):
                    pairs += 1
                    agree += verdicts[i] == verdicts[j]
    return (agree / pairs if pairs else 0.0), pairs


def majority_baseline(gold: dict[str, str]) -> tuple[str, float]:
    """Always answer the commonest label. Accuracy means nothing without it.

    An eight-way task reads as a 12.5% floor, but a key that is half one class
    gives a constant predictor 50% for free. A model below this line has learned
    nothing a single `if` statement could not do, however far above chance it
    looks.
    """
    if not gold:
        return ("—", 0.0)
    counts: dict[str, int] = {}
    for label in gold.values():
        counts[label] = counts.get(label, 0) + 1
    top = max(counts, key=lambda k: counts[k])
    return top, counts[top] / len(gold)


def proposer_accuracy(rows: list[dict], gold: dict[str, str]) -> tuple[float, int]:
    hits, n = 0, 0
    for row in rows:
        want = gold.get(row["id"])
        pick = row.get("proposed")
        if want is None or pick is None:
            continue
        n += 1
        hits += pick == want
    return (hits / n if n else 0.0), n


def draw_chart(points: list[tuple[str, float, float]], ceiling: float, path: Path) -> None:
    """Accuracy against cumulative human minutes — four numbers and their shape."""
    try:
        import matplotlib

        matplotlib.use("Agg")
        import matplotlib.pyplot as plt
    except ImportError:
        print("  (--chart needs matplotlib: uv sync --extra chart)")
        return

    fig, ax = plt.subplots(figsize=(7, 4.5))
    xs = [p[1] for p in points]
    ys = [p[2] for p in points]
    ax.plot(xs, ys, marker="o", color="#D9531E", linewidth=2, zorder=3)
    for name, x, y in points:
        ax.annotate(name, (x, y), textcoords="offset points", xytext=(6, 8), fontsize=9)
    if ceiling > 0:
        ax.axhline(ceiling, linestyle="--", linewidth=1, color="#6a6a73")
        ax.annotate(f"human agreement ceiling ({ceiling:.0%})", (max(xs) if xs else 0, ceiling),
                    textcoords="offset points", xytext=(-6, 6), ha="right", fontsize=9, color="#6a6a73")
    ax.set_xlabel("cumulative human minutes")
    ax.set_ylabel("held-out accuracy")
    ax.set_title("What a quarter of an hour of attention is worth")
    ax.set_ylim(0, 1)
    ax.grid(alpha=0.25)
    fig.tight_layout()
    path.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(path, dpi=160)
    print(f"  chart: {path}")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--model", type=Path, required=True, help="the fine-tuned checkpoint to score")
    parser.add_argument("--compare", type=Path, default=None, help="an earlier checkpoint, for the round-one row")
    parser.add_argument("--holdout", type=Path, default=HERE / "out/holdout.jsonl")
    parser.add_argument("--options", type=Path, default=HERE / "emotions.json")
    parser.add_argument("--gold", type=Path, default=None, help="a labels.jsonl to score against instead of the extractor")
    parser.add_argument("--results", default="", help="comma-separated results.json files, for minutes and the ceiling")
    parser.add_argument("--chart", action="store_true")
    parser.add_argument("--out", type=Path, default=HERE / "out/eval.md")
    parser.add_argument("--device", default="cuda")
    parser.add_argument("--skip-zero-shot", action="store_true")
    args = parser.parse_args()

    rows = read_jsonl(args.holdout)
    options = json.loads(args.options.read_text(encoding="utf8"))
    questions = {"emotion": {"type": "choice", "instructions": INSTRUCTIONS, "criteria": criteria_from(options)}}

    if args.gold:
        gold = {l["ref"]: l["verdict"] for l in read_jsonl(args.gold) if isinstance(l.get("verdict"), str)}
        gold_note = f"human labels from {args.gold.name}"
    else:
        gold = {r["id"]: r["extractor_emotion"] for r in rows if r.get("extractor_emotion")}
        gold_note = "the extractor's own emotion, folded into the eight (a weak key)"

    results_files = [Path(p.strip()) for p in args.results.split(",") if p.strip()]
    minutes_total = human_minutes(results_files)
    ceiling, ceiling_pairs = agreement_ceiling(results_files)

    scores: list[tuple[str, dict]] = []
    if not args.skip_zero_shot:
        print("scoring zero-shot...")
        scores.append(("Laya, zero-shot", score_model(None, rows, gold, questions, args.device)))
    if args.compare:
        print(f"scoring {args.compare}...")
        scores.append((f"fine-tuned, round one ({args.compare.name})", score_model(str(args.compare), rows, gold, questions, args.device)))
    print(f"scoring {args.model}...")
    scores.append((f"fine-tuned ({args.model.name})", score_model(str(args.model), rows, gold, questions, args.device)))

    claude_accuracy, claude_n = proposer_accuracy(rows, gold)

    lines = [
        "# Peter Pan emotion — held-out results",
        "",
        f"{len(rows)} held-out lines, {len(gold)} of them with a key. Key: {gold_note}.",
        "",
        "| | held-out accuracy | ECE | ms / line |",
        "|---|---|---|---|",
    ]
    for name, score in scores:
        lines.append(f"| {name} | {score['accuracy']:.3f} | {score['ece']:.3f} | {score['latency_ms']:.0f} |")
    if claude_n:
        lines.append(f"| Claude's proposal (n={claude_n}) | {claude_accuracy:.3f} | — | — |")
    label, base = majority_baseline(gold)
    lines.append(f"| *always answer \"{label}\"* | *{base:.3f}* | — | — |")
    if ceiling_pairs:
        lines.append(f"| *human agreement ceiling* | *{ceiling:.3f}* | — | — |")
    best = max((s["accuracy"] for _, s in scores), default=0.0)
    verdict = (
        f"The best model is **{best - base:+.3f}** against always answering \"{label}\"."
        if scores
        else ""
    )
    if scores and best <= base:
        verdict += " It has not learned anything a constant answer could not do."

    lines += [
        "",
        verdict,
        "",
        f"Human time across the queues read: **{minutes_total:.1f} minutes**"
        + (f" · agreement measured over {ceiling_pairs} double-judged pairs" if ceiling_pairs else ""),
        "",
    ]

    if args.chart and scores:
        # The three points of §5.2's chart: zero-shot at no human cost, round
        # one at what round one cost, round two at the total.
        points: list[tuple[str, float, float]] = []
        round_minutes = [human_minutes([p]) for p in results_files]
        running = 0.0
        for i, (name, score) in enumerate(scores):
            if i == 0 and not args.skip_zero_shot:
                points.append(("zero-shot", 0.0, score["accuracy"]))
                continue
            take = i - (0 if args.skip_zero_shot else 1)
            running = sum(round_minutes[: take + 1]) if round_minutes else running
            points.append((name.split(" (")[0], running, score["accuracy"]))
        draw_chart(points, ceiling, args.out.with_suffix(".png"))
        lines.append(f"![accuracy against human minutes]({args.out.with_suffix('.png').name})")
        lines.append("")

    report = "\n".join(lines)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(report, encoding="utf8")
    print()
    print(report)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
