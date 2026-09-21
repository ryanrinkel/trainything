#!/usr/bin/env python3
"""The scene player: type a line as Peter, watch the face change.

    uv run demo/laya/play.py --model runs/r2
    uv run demo/laya/play.py --model runs/r2 --sprites ~/sprites/peter

One local page, no build step, no framework. You type; forty milliseconds
later the emotion and its confidence come back and the face changes. That is
the demo's last ten seconds and the reason any of the rest of it happened.

Sprites are an input, not a dependency: `--sprites DIR` looks for
`DIR/<emotion>.png` and falls back to a drawn placeholder face for anything
missing, so this runs today and looks better later.
"""
from __future__ import annotations

import argparse
import base64
import json
import mimetypes
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

INSTRUCTIONS = "What is Peter feeling in this line?"

PAGE = """<!doctype html>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>What is Peter feeling?</title>
<style>
  :root { color-scheme: light dark; --fg:#16161a; --bg:#f6f6f4; --line:#e3e3de; --accent:#D9531E; --muted:#6a6a73; }
  @media (prefers-color-scheme: dark) { :root { --fg:#eeeef2; --bg:#121215; --line:#2e2e36; --muted:#9a9aa4; } }
  * { box-sizing: border-box; }
  body { margin:0; padding:24px 16px; font:16px/1.5 system-ui,sans-serif; color:var(--fg); background:var(--bg);
         display:flex; flex-direction:column; align-items:center; gap:18px; min-height:100dvh; }
  h1 { font-size:19px; margin:0; font-weight:650; }
  .face { width:220px; height:220px; border:1px solid var(--line); border-radius:18px; display:flex;
          align-items:center; justify-content:center; overflow:hidden; background:var(--bg); }
  .face img, .face svg { width:100%; height:100%; object-fit:contain; }
  .row { width:100%; max-width:620px; display:flex; gap:8px; }
  input { flex:1; min-width:0; padding:12px 14px; font:inherit; color:var(--fg); background:transparent;
          border:1px solid var(--line); border-radius:10px; }
  button { padding:12px 18px; font:inherit; font-weight:600; border:0; border-radius:10px;
           background:var(--accent); color:#fff; cursor:pointer; }
  .verdict { font-size:30px; font-weight:700; letter-spacing:-0.02em; min-height:38px; }
  .meta { color:var(--muted); font-size:14px; font-variant-numeric:tabular-nums; }
  .bars { width:100%; max-width:620px; display:grid; grid-template-columns:7rem 1fr 3rem; gap:4px 10px; align-items:center; font-size:13px; }
  .bar { height:8px; border-radius:4px; background:var(--line); overflow:hidden; }
  .bar i { display:block; height:100%; background:var(--accent); }
  .examples { max-width:620px; color:var(--muted); font-size:13px; text-align:center; }
  .examples b { cursor:pointer; color:var(--accent); font-weight:600; }
</style>
<h1>What is Peter feeling?</h1>
<div class="face" id="face"></div>
<div class="verdict" id="verdict">&nbsp;</div>
<div class="meta" id="meta">type a line and press Enter</div>
<form class="row" id="form">
  <input id="line" autofocus autocomplete="off" placeholder="I won&rsquo;t grow up, and you can&rsquo;t make me." />
  <button type="submit">Read it</button>
</form>
<div class="bars" id="bars"></div>
<p class="examples">
  Try: <b>To die will be an awfully big adventure.</b> &middot;
  <b>I forget them after I kill them.</b> &middot;
  <b>You mustn&rsquo;t touch me. No one must ever touch me.</b>
</p>
<script>
const faces = FACES;
const form = document.getElementById('form');
const input = document.getElementById('line');
const face = document.getElementById('face');
const verdict = document.getElementById('verdict');
const meta = document.getElementById('meta');
const bars = document.getElementById('bars');

function placeholder(emotion) {
  // A drawn face, so the demo runs before anyone has painted one.
  const mouths = { happy:'M70,140 Q100,170 130,140', smug:'M72,145 Q100,155 128,132',
    angry:'M70,155 Q100,130 130,155', sad:'M70,158 Q100,132 130,158', worried:'M72,152 Q100,140 128,152',
    curious:'M85,148 Q100,158 115,148', tender:'M72,142 Q100,158 128,142', neutral:'M74,148 L126,148' };
  const brows = { angry:'M62,88 L92,98 M138,88 L108,98', worried:'M62,96 L92,86 M138,96 L108,86',
    smug:'M62,92 L92,92 M138,86 L108,92', curious:'M62,96 L92,88 M138,90 L108,90' };
  return `<svg viewBox="0 0 200 200" xmlns="http://www.w3.org/2000/svg">
    <circle cx="100" cy="100" r="76" fill="none" stroke="currentColor" stroke-width="3"/>
    <circle cx="77" cy="108" r="6" fill="currentColor"/><circle cx="123" cy="108" r="6" fill="currentColor"/>
    ${brows[emotion] ? `<path d="${brows[emotion]}" stroke="currentColor" stroke-width="3" fill="none"/>` : ''}
    <path d="${mouths[emotion] || mouths.neutral}" stroke="currentColor" stroke-width="4" fill="none" stroke-linecap="round"/>
  </svg>`;
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const line = input.value.trim();
  if (!line) return;
  meta.textContent = 'reading...';
  const started = performance.now();
  const res = await fetch('/predict', { method:'POST', headers:{'content-type':'application/json'},
                                        body: JSON.stringify({ line }) });
  const data = await res.json();
  const roundTrip = Math.round(performance.now() - started);
  verdict.textContent = data.label;
  meta.textContent = `${Math.round(data.confidence * 100)}% confident · ${data.ms.toFixed(0)} ms in the model · ${roundTrip} ms round trip`;
  face.innerHTML = faces[data.emotion] ? `<img src="${faces[data.emotion]}" alt="">` : placeholder(data.emotion);
  bars.innerHTML = (data.probabilities || []).map(([id, label, p]) =>
    `<span>${label}</span><span class="bar"><i style="width:${(p * 100).toFixed(1)}%"></i></span>` +
    `<span>${(p * 100).toFixed(0)}%</span>`).join('');
});
</script>
"""


def sprite_data_urls(directory: Path | None, ids: list[str]) -> dict[str, str]:
    """`<emotion>.png` inlined as a data URL, so the page needs no static route."""
    if directory is None:
        return {}
    found = {}
    for emotion in ids:
        for suffix in (".png", ".webp", ".jpg", ".jpeg", ".gif"):
            path = directory / f"{emotion}{suffix}"
            if path.exists():
                mime = mimetypes.guess_type(path.name)[0] or "image/png"
                found[emotion] = f"data:{mime};base64," + base64.b64encode(path.read_bytes()).decode()
                break
    print(f"  sprites: {len(found)}/{len(ids)} found in {directory}")
    return found


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--model", type=Path, required=True)
    parser.add_argument("--options", type=Path, default=HERE / "emotions.json")
    parser.add_argument("--sprites", type=Path, default=None, help="a directory of <emotion>.png")
    parser.add_argument("--port", type=int, default=4899)
    parser.add_argument("--device", default="cuda")
    args = parser.parse_args()

    import laya

    options = json.loads(args.options.read_text(encoding="utf8"))
    ids = [o["id"] for o in options]
    labels = {o["id"]: o["label"] for o in options}
    questions = {
        "emotion": {
            "type": "choice",
            "instructions": INSTRUCTIONS,
            "criteria": {o["id"]: o.get("hint") or o["label"] for o in options},
        }
    }

    print(f"loading {args.model} on {args.device}...")
    agent = laya.Agent(str(args.model), device=args.device)
    # The first forward pass pays for CUDA graphs and kernel autotuning; doing
    # it here keeps the first thing the audience types honest.
    agent.predict({"context": "", "line": "Warming up."}, questions)

    page = PAGE.replace("FACES", json.dumps(sprite_data_urls(args.sprites, ids)))

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_args):  # the page is the output, not the log
            pass

        def do_GET(self):
            body = page.encode("utf8")
            self.send_response(200)
            self.send_header("content-type", "text/html; charset=utf-8")
            self.send_header("content-length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_POST(self):
            length = int(self.headers.get("content-length", "0"))
            request = json.loads(self.rfile.read(length) or b"{}")
            line = (request.get("line") or "").strip()
            started = time.perf_counter()
            result = agent.predict({"context": request.get("context", ""), "line": line}, questions)
            elapsed = (time.perf_counter() - started) * 1000
            answer = result["answers"]["emotion"]
            probabilities = answer.get("probabilities") or {}
            body = json.dumps({
                "emotion": answer["choice"],
                "label": labels.get(answer["choice"], answer["choice"]),
                "confidence": float(answer.get("confidence", 0.0)),
                "ms": elapsed,
                "probabilities": sorted(
                    ([i, labels.get(i, i), float(probabilities.get(i, 0.0))] for i in ids),
                    key=lambda row: -row[2],
                ),
            }).encode("utf8")
            self.send_response(200)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    print(f"\n  http://127.0.0.1:{args.port}\n")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
