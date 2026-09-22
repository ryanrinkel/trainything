#!/usr/bin/env python3
"""Fine-tune Laya on the labels TrainyThing collected.

    uv run demo/laya/train.py --out runs/r1
    uv run demo/laya/train.py --out runs/r2 --epochs 4

The loop is the published fine-tuning notebook's `train_ddp.py` — RLCD, a
strictly-proper-scoring reward with the soft cross-entropy term alongside it —
cut down to one GPU. Two things differ, and both are about the 6 GB Quadro this
was written for:

  * the encoder's lower layers are frozen by default (`--freeze-layers`), which
    is most of the memory and, on ~200 examples, most of the overfitting; and
  * the micro-batch is small and gradient accumulation makes up the difference.

If it still does not fit, the escape hatch is the notebook as shipped: upload
`out/train.jsonl` to Kaggle and run it on two T4s. Nothing here is Kaggle-
specific, so that is a straight swap.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import random
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
import sys
sys.path.insert(0, str(HERE))
from laya_io import base_dir, build_items, load_config, load_tokenizer, read_jsonl  # noqa: E402


def collate(items, pad_id):
    import torch

    n = len(items)
    length = max(len(it["ids"]) for it in items)
    kmax = max(len(it["markers"]) for it in items)
    ids = torch.full((n, length), pad_id, dtype=torch.long)
    att = torch.zeros((n, length), dtype=torch.long)
    mpos = torch.zeros((n, kmax), dtype=torch.long)
    mmask = torch.zeros((n, kmax), dtype=torch.bool)
    target = torch.zeros((n, kmax), dtype=torch.float32)
    for i, it in enumerate(items):
        ids[i, : len(it["ids"])] = torch.tensor(it["ids"])
        att[i, : len(it["ids"])] = 1
        k = len(it["markers"])
        mpos[i, :k] = torch.tensor(it["markers"])
        mmask[i, :k] = True
        target[i, : len(it["target"])] = torch.tensor(it["target"], dtype=torch.float32)
    return {
        "input_ids": ids, "attention_mask": att, "marker_pos": mpos, "marker_mask": mmask,
        "target": target,
        "qtype": torch.tensor([it["qtype"] for it in items]),
        "label": torch.tensor([it["label"] for it in items]),
    }


def fit_one_temp(sel):
    """One temperature per question type, on held-in predictions (as the notebook)."""
    import torch

    if len(sel) < 10:
        return 1.0
    kmax = max(len(z) for z, _ in sel)
    Z = torch.full((len(sel), kmax), -1e4)
    T = torch.zeros((len(sel), kmax))
    for i, (z, t) in enumerate(sel):
        Z[i, : len(z)] = torch.tensor(z)
        T[i, : len(t)] = torch.tensor(t, dtype=torch.float32)
    log_t = torch.zeros(1, requires_grad=True)
    opt = torch.optim.LBFGS([log_t], lr=0.1, max_iter=100)

    def closure():
        opt.zero_grad()
        loss = -(T * torch.log_softmax(Z / log_t.exp(), -1)).sum(-1).mean()
        loss.backward()
        return loss

    opt.step(closure)
    return float(torch.clamp(log_t.exp(), 0.1, 10.0).item())


def freeze_lower(model, keep_top: int) -> int:
    """Freeze everything but the top `keep_top` encoder layers and the head.

    `keep_top <= 0` trains the whole encoder. Returns how many parameters are
    still trainable, which is the number to watch when the card is small.
    """
    if keep_top <= 0:
        return sum(p.numel() for p in model.parameters() if p.requires_grad)

    layers = None
    for attr in ("layers", "layer", "encoder"):
        candidate = getattr(getattr(model.encoder, "model", model.encoder), attr, None)
        if candidate is not None and hasattr(candidate, "__len__"):
            layers = candidate
            break
    if layers is None:
        print("  (could not find the encoder's layer list; training the whole encoder)")
        return sum(p.numel() for p in model.parameters() if p.requires_grad)

    cutoff = max(0, len(layers) - keep_top)
    for name, param in model.named_parameters():
        if "encoder." not in name:
            continue
        param.requires_grad = False
    for layer in list(layers)[cutoff:]:
        for param in layer.parameters():
            param.requires_grad = True
    print(f"  froze encoder layers 0–{cutoff - 1} of {len(layers)}; the top {keep_top} train")
    return sum(p.numel() for p in model.parameters() if p.requires_grad)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--train", type=Path, default=HERE / "out/train.jsonl")
    parser.add_argument("--out", type=Path, required=True, help="where the fine-tuned checkpoint goes")
    parser.add_argument("--base", type=str, default=None, help="a checkpoint directory to continue from (default: the published base)")
    parser.add_argument("--epochs", type=int, default=8)
    parser.add_argument("--micro-batch", type=int, default=4)
    parser.add_argument("--grad-accum", type=int, default=8)
    parser.add_argument(
        "--freeze-layers",
        type=int,
        default=12,
        help="train only the top N encoder layers; 0 trains all. 12 fits 6 GB; 28 (the whole encoder) does not",
    )
    parser.add_argument("--group-size", type=int, default=4, help="GRPO baseline samples")
    parser.add_argument("--lr-encoder", type=float, default=2.5e-5)
    parser.add_argument("--lr-head", type=float, default=1.0e-4)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--device", default="cuda")
    args = parser.parse_args()

    import torch
    from safetensors.torch import load_file, save_file
    from laya.common import build_model, proper_reward

    rows = read_jsonl(args.train)
    if not rows:
        raise SystemExit(f"{args.train} is empty — run to_laya.py first")

    model_dir = args.base or base_dir()
    cfg = load_config(model_dir)
    cfg["gradient_checkpointing"] = True
    tok = load_tokenizer(model_dir)

    print(f"preprocessing {len(rows)} examples...")
    items = build_items(rows, tok, cfg)
    if not items:
        raise SystemExit("no usable training sequences")

    device = torch.device(args.device if torch.cuda.is_available() or args.device == "cpu" else "cpu")
    if device.type == "cpu":
        print("  (no CUDA: training on CPU, which is slow but correct)")

    model = build_model(cfg, encoder_dir=os.path.join(model_dir, "encoder"))
    model.load_state_dict(load_file(os.path.join(model_dir, "model.safetensors")), strict=True)
    model.encoder.gradient_checkpointing_enable(gradient_checkpointing_kwargs={"use_reentrant": False})
    model.head_checkpointing = True
    trainable = freeze_lower(model, args.freeze_layers)
    model.to(device)
    model.train()
    print(f"  {trainable / 1e6:.0f}M trainable parameters on {device}")

    enc = [p for n, p in model.named_parameters() if "encoder." in n and p.requires_grad]
    head = [p for n, p in model.named_parameters() if "encoder." not in n and p.requires_grad]
    optimizer = torch.optim.AdamW(
        [{"params": enc, "lr": args.lr_encoder}, {"params": head, "lr": args.lr_head}], weight_decay=0.01
    )
    # Ceil, not floor: a run with fewer examples than one full accumulation
    # window still takes a step, and flooring to 0 would collapse the cosine
    # schedule to eta_min on the very first update.
    per_epoch = math.ceil(len(items) / (args.micro_batch * args.grad_accum))
    updates = max(1, per_epoch * args.epochs)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=updates, eta_min=1e-6)
    # The default init scale (2**16) overflows fp16 on the first few steps and
    # GradScaler SKIPS them while it backs off. On a short run that can mean
    # every step is skipped and the weights never move — which used to look
    # exactly like a successful run. Start low enough that the first step lands.
    scaler = torch.amp.GradScaler(device.type, enabled=device.type == "cuda", init_scale=2**12)

    # A fingerprint of the trainable weights, so a run that changed nothing
    # cannot report success (see the check after the loop).
    def fingerprint() -> float:
        with torch.no_grad():
            return float(sum(p.detach().double().abs().sum() for p in model.parameters() if p.requires_grad))

    before = fingerprint()
    landed = attempted = 0

    SIGMA_START, SIGMA_END = 0.4, 0.1
    started = time.time()
    history = []

    for epoch in range(args.epochs):
        random.seed(args.seed + epoch)
        random.shuffle(items)
        sigma = SIGMA_START + (SIGMA_END - SIGMA_START) * (epoch / max(1, args.epochs - 1))
        total, batches, accum = 0.0, 0, 0
        optimizer.zero_grad(set_to_none=True)

        for start in range(0, len(items), args.micro_batch):
            chunk = items[start : start + args.micro_batch]
            if not chunk:
                continue
            batch = collate(chunk, tok.pad_token_id)

            with torch.autocast(device.type, dtype=torch.float16, enabled=device.type == "cuda"):
                logits, act = model(
                    batch["input_ids"].to(device), batch["attention_mask"].to(device),
                    batch["marker_pos"].to(device), batch["marker_mask"].to(device),
                    batch["qtype"].to(device),
                )
            logits = logits.float()
            mask = batch["marker_mask"].to(device)
            k = mask.sum(-1, keepdim=True).float()
            target = batch["target"].to(device)

            # Sample G noisy distributions around the current logits, score each
            # with the proper scoring rule, and push toward the ones that scored
            # above the group's own mean. The soft cross-entropy term alongside
            # it is what keeps the distribution — not just the argmax — honest.
            eps = torch.randn((args.group_size,) + logits.shape, device=device) * sigma * mask
            eps = (eps - eps.sum(-1, keepdim=True) / k) * mask
            z = logits.detach().unsqueeze(0) + eps
            q = torch.softmax(z.masked_fill(~mask, -1e4), -1)
            with torch.no_grad():
                r = proper_reward(q, target.unsqueeze(0), batch["qtype"].to(device), mask, w_sph=0.75, w_rps=1.0)
                adv = r - r.mean(0, keepdim=True)
                adv = adv / (adv.std() + 1e-6)

            logp = -(((z - logits.unsqueeze(0)) ** 2) * mask).sum(-1) / (2 * sigma**2)
            loss_rl = -(adv * logp).mean()
            loss_ce = -(target * torch.log_softmax(logits.masked_fill(~mask, -1e4), -1)).sum(-1).mean()
            loss = (loss_rl + loss_ce) / args.grad_accum + 0.0 * act.sum()

            scaler.scale(loss).backward()
            accum += 1
            if accum % args.grad_accum == 0 or (start + args.micro_batch) >= len(items):
                scaler.unscale_(optimizer)
                torch.nn.utils.clip_grad_norm_([p for p in model.parameters() if p.requires_grad], 1.0)
                # `scaler.step` is a no-op when the gradients overflowed, and the
                # scale is what tells us: unchanged means the step landed. The
                # scheduler only advances on a step that actually happened.
                scale_before = scaler.get_scale()
                scaler.step(optimizer)
                scaler.update()
                attempted += 1
                if scaler.get_scale() >= scale_before:
                    scheduler.step()
                    landed += 1
                optimizer.zero_grad(set_to_none=True)

            total += loss.item() * args.grad_accum
            batches += 1

        mean = total / max(1, batches)
        history.append(mean)
        print(
            f"epoch {epoch + 1}/{args.epochs}  loss {mean:.4f}  "
            f"{landed}/{attempted} optimizer steps  {time.time() - started:.0f}s"
        )

    # The loss falling proves the forward pass ran, not that anything was
    # learned: a skipped optimizer step leaves the weights exactly as they were
    # and the run still looks fine. This is the check that says otherwise.
    moved = abs(fingerprint() - before)
    if landed == 0 or moved == 0.0:
        raise SystemExit(
            f"training changed nothing: {landed} of {attempted} optimizer steps landed.\n"
            "  Every step was skipped (gradient overflow) or no gradients reached the trainable\n"
            "  parameters. The checkpoint would be a copy of the base model. Try a larger\n"
            "  --micro-batch, a smaller --grad-accum, or more examples."
        )
    print(f"  weights moved by {moved:.4g} over {landed} steps")

    # Calibration, on the training predictions — the notebook's approach, and
    # the reason `confidence` is worth sorting by in uncertain.py.
    print("fitting calibration temperatures...")
    model.eval()
    preds = []
    with torch.no_grad():
        for start in range(0, min(len(items), 400), 16):
            chunk = items[start : start + 16]
            batch = collate(chunk, tok.pad_token_id)
            with torch.autocast(device.type, dtype=torch.float16, enabled=device.type == "cuda"):
                sub, _ = model(
                    batch["input_ids"].to(device), batch["attention_mask"].to(device),
                    batch["marker_pos"].to(device), batch["marker_mask"].to(device),
                    batch["qtype"].to(device),
                )
            sub = sub.float().cpu().numpy()
            for row, it in enumerate(chunk):
                preds.append((it["qtype"], sub[row, : len(it["markers"])], it["target"]))

    temperatures = [1.2, 1.2, 1.2]
    for qtype in range(3):
        sel = [(z, t) for q, z, t in preds if q == qtype]
        if sel:
            temperatures[qtype] = fit_one_temp(sel)
    print(f"  temperatures (choice, score, noul): {[round(t, 3) for t in temperatures]}")

    args.out.mkdir(parents=True, exist_ok=True)
    save_file(
        {k: v.half().contiguous().cpu() for k, v in model.state_dict().items()},
        str(args.out / "model.safetensors"),
    )
    model.encoder.config.save_pretrained(str(args.out / "encoder"))
    tok.save_pretrained(str(args.out / "tokenizer"))
    cfg["fine_tuned"] = True
    cfg["temperature"] = temperatures
    (args.out / "rl_agent_config.json").write_text(json.dumps(cfg, indent=2))
    (args.out / "train_meta.json").write_text(json.dumps({
        "examples": len(items),
        "epochs": args.epochs,
        "freeze_layers": args.freeze_layers,
        "loss_per_epoch": history,
        "base": model_dir,
        "train_file": str(args.train),
    }, indent=2))
    print(f"saved to {args.out}")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as err:  # noqa: BLE001 - the message is the point
        if "out of memory" not in str(err).lower():
            raise
        raise SystemExit(
            "out of GPU memory.\n"
            "  The whole encoder does not fit a 6 GB card. Train fewer layers:\n"
            "    --freeze-layers 12   (174M trainable, measured to fit)\n"
            "    --freeze-layers 6    (100M trainable, more headroom)\n"
            "  or drop --micro-batch to 2. If you need the whole encoder, the\n"
            "  published notebook on Kaggle's two T4s is the escape hatch: upload\n"
            "  out/train.jsonl and run it there."
        ) from err
