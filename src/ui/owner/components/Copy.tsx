/**
 * Copy a link (plan §12 D1). The clipboard API needs a user gesture and a
 * secure context; `http://127.0.0.1` counts as one, but a tunnel-origin tab or
 * an old browser may not, so a failure falls back to selecting the text and
 * says what happened rather than silently doing nothing.
 */
import { useEffect, useRef, useState } from 'react';

export function CopyButton({ value, label = 'Copy' }: { value: string; label?: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timer.current !== null) clearTimeout(timer.current);
    };
  }, []);

  const copy = (): void => {
    const done = (next: 'copied' | 'failed'): void => {
      setState(next);
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = setTimeout(() => setState('idle'), 1600);
    };
    // Annotated wider than the DOM lib types it: on an insecure origin the
    // property is simply absent.
    const clipboard: Clipboard | undefined = navigator.clipboard;
    if (clipboard === undefined) {
      done('failed');
      return;
    }
    void clipboard.writeText(value).then(
      () => done('copied'),
      () => done('failed'),
    );
  };

  return (
    <button type="button" className="btn o-btn-small" onClick={copy}>
      <span aria-hidden="true">{state === 'copied' ? 'Copied' : state === 'failed' ? 'Select it' : label}</span>
      <span className="o-sr">
        {state === 'copied'
          ? 'Link copied'
          : state === 'failed'
            ? 'Copying failed, select the link by hand'
            : `${label} link`}
      </span>
    </button>
  );
}
