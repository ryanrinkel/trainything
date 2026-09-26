/**
 * The question (plan-queue-ui §4.1): above the card, never scrolled away,
 * never shrunk. Past three lines it clamps, with a toggle for the rest --
 * which itself scrolls inside a capped box, so even an essay of a prompt
 * cannot push the card off the screen.
 */
import { useLayoutEffect, useRef, useState } from 'react';

export function Prompt({ text }: { text: string | null }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [clamped, setClamped] = useState(false);

  useLayoutEffect(() => {
    setOpen(false);
  }, [text]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (el === null || open) return;
    const measure = (): void => setClamped(el.scrollHeight > el.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [text, open]);

  if (!text) return <div className="rv-prompt-gap" />;
  return (
    <div className={`rv-prompt-wrap${open ? ' open' : ''}`}>
      <p ref={ref} className="rv-prompt" id="rv-prompt">
        {text}
      </p>
      {clamped || open ? (
        <button type="button" className="rv-more" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          {open ? 'less' : 'more'}
        </button>
      ) : null}
    </div>
  );
}
