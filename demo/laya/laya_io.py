"""The two things every Laya script here needs: a base checkpoint, and the
preprocessing that turns one of our training rows into one of its sequences.

Kept in one file because it is the only code in `demo/laya` that depends on
Laya's internals (`laya.common.build_sequence` and friends). If the package
moves them, this is the file to fix — nothing else imports from `laya.*` except
through `agent.predict`, which is the public surface.
"""
from __future__ import annotations

import json
import os
from pathlib import Path

BASE_MODEL = "convaiinnovations/laya"


def base_dir(model_id: str = BASE_MODEL) -> str:
    """The base checkpoint on disk, downloading it the first time."""
    from huggingface_hub import snapshot_download
    from laya.agent import _fix_tokenizer_config

    directory = snapshot_download(model_id)
    # The published tokenizer config needs a touch-up before transformers 5
    # will load it; the fine-tuning notebook does the same thing.
    _fix_tokenizer_config(directory)
    return directory


def load_config(model_dir: str) -> dict:
    with open(os.path.join(model_dir, "rl_agent_config.json")) as handle:
        return json.load(handle)


def load_tokenizer(model_dir: str):
    from transformers import AutoTokenizer

    return AutoTokenizer.from_pretrained(os.path.join(model_dir, "tokenizer"))


def build_items(rows: list[dict], tok, cfg: dict) -> list[dict]:
    """Our train.jsonl rows -> the (ids, markers, qtype, target, label) tuples
    the training loop collates. Mirrors the fine-tuning notebook's preprocessing
    exactly; a row whose marker count does not match its option count is dropped
    rather than trained on, because the target would be misaligned.
    """
    from laya.common import QTYPES, build_sequence, render_options

    items: list[dict] = []
    dropped = 0
    for row in rows:
        state = row["state"]
        for qid, question in row["questions"].items():
            gold = row.get("gold", {}).get(qid)
            if gold is None:
                continue
            qtype = question["type"]
            crit = question.get("criteria", {})
            keys = list(crit.keys()) if isinstance(crit, dict) else [str(i) for i in range(len(crit))]
            target = [float(gold["probabilities"].get(k, 0.0)) for k in keys]
            total = sum(target)
            target = [v / total for v in target] if total > 0 else [1.0 / len(target)] * len(target)

            seq, markers = build_sequence(
                tok, state, {"t": qtype, "ins": question["instructions"], "crit": crit},
                cfg["max_len"], cfg["head_max_len"],
            )
            if len(markers) != len(render_options({"t": qtype, "crit": crit})):
                dropped += 1
                continue
            items.append({
                "ids": seq,
                "markers": markers,
                "qtype": QTYPES[qtype],
                "target": target,
                "label": target.index(max(target)),
                "ref": row.get("id"),
            })
    if dropped:
        print(f"  dropped {dropped} rows whose options did not fit the context window")
    return items


def read_jsonl(path: Path) -> list[dict]:
    return [json.loads(line) for line in path.read_text(encoding="utf8").splitlines() if line.strip()]
