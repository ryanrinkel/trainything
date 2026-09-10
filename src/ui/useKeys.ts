/**
 * Keyboard handling for the review loop (design 7.2).
 *
 * One window-level listener, one map of normalised key names to handlers.
 * Letters arrive lower-cased; `?` arrives as `?`.
 *
 * While the caret is in a text field only `Enter` and `Escape` are dispatched,
 * so typing a note never judges a card.
 */
import { useEffect, useRef } from 'react';

export type KeyMap = Record<string, (event: KeyboardEvent) => void>;

/** Keys that still fire while the reviewer is typing. */
const TYPING_SAFE = new Set(['Enter', 'Escape']);

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

function normalise(event: KeyboardEvent): string {
  const key = event.key;
  if (key.length === 1) return key.toLowerCase();
  return key;
}

export function useKeys(map: KeyMap, enabled = true): void {
  const ref = useRef(map);
  ref.current = map;

  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const key = normalise(event);
      if (isTypingTarget(event.target) && !TYPING_SAFE.has(key)) return;
      const handler = ref.current[key];
      if (!handler) return;
      handler(event);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enabled]);
}
