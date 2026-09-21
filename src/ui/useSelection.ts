/**
 * The two modes whose answer is built up before it is sent (plan-modes §3).
 *
 * `single`, `pair` and `choose` are one gesture: the tap *is* the verdict, and
 * nothing needs remembering. `select` and `match` are a few taps and a confirm
 * — the CAPTCHA precedent — so the half-made answer has to live somewhere, and
 * it lives here rather than in the flow hook: it is per-card scratch state, and
 * it must vanish the instant the card does.
 *
 * Both hooks reset on `cardId`, which is what makes "answer, next card, answer"
 * safe: the draft can never survive into a card it was not made for.
 */
import { useCallback, useEffect, useState } from 'react';

// ---------------------------------------------------------------------------
// select — a set of option ids
// ---------------------------------------------------------------------------

export interface ChipSelection {
  /** ids in the order they were first ticked */
  selected: string[];
  isSelected: (id: string) => boolean;
  toggle: (id: string) => void;
  clear: () => void;
}

export function useChipSelection(cardId: string | null): ChipSelection {
  const [selected, setSelected] = useState<string[]>([]);

  useEffect(() => {
    setSelected([]);
  }, [cardId]);

  const toggle = useCallback((id: string): void => {
    setSelected((current) => (current.includes(id) ? current.filter((x) => x !== id) : [...current, id]));
  }, []);

  return {
    selected,
    isSelected: useCallback((id: string) => selected.includes(id), [selected]),
    toggle,
    clear: useCallback(() => setSelected([]), []),
  };
}

// ---------------------------------------------------------------------------
// match — [left, right] pairs
// ---------------------------------------------------------------------------

export interface MatchSelection {
  pairs: Array<[string, string]>;
  /** the left item waiting for a target, or null */
  activeLeft: string | null;
  /** 1-based pair numbers touching this item ref; a right item may carry several */
  badgesFor: (ref: string) => number[];
  /** Tap a left item: arm it, disarm it, or — if it is already placed — undo that placement. */
  tapLeft: (ref: string) => void;
  /** Tap a right item: pair it with the armed left item. A no-op when nothing is armed. */
  tapRight: (ref: string) => void;
  placed: number;
  clear: () => void;
}

export function useMatchSelection(cardId: string | null): MatchSelection {
  const [pairs, setPairs] = useState<Array<[string, string]>>([]);
  const [activeLeft, setActiveLeft] = useState<string | null>(null);

  useEffect(() => {
    setPairs([]);
    setActiveLeft(null);
  }, [cardId]);

  const tapLeft = useCallback((ref: string): void => {
    setPairs((current) => {
      // A placed item's tap means "undo that", which is the only way back:
      // there is no separate clear button per row at 400 px.
      if (current.some(([left]) => left === ref)) return current.filter(([left]) => left !== ref);
      return current;
    });
    setActiveLeft((current) => (current === ref ? null : ref));
  }, []);

  const tapRight = useCallback(
    (ref: string): void => {
      if (activeLeft === null) return;
      setPairs((current) => [...current.filter(([left]) => left !== activeLeft), [activeLeft, ref]]);
      setActiveLeft(null);
    },
    [activeLeft],
  );

  const badgesFor = useCallback(
    (ref: string): number[] => {
      const out: number[] = [];
      pairs.forEach(([left, right], index) => {
        if (left === ref || right === ref) out.push(index + 1);
      });
      return out;
    },
    [pairs],
  );

  return {
    pairs,
    activeLeft,
    badgesFor,
    tapLeft,
    tapRight,
    placed: pairs.length,
    clear: useCallback(() => {
      setPairs([]);
      setActiveLeft(null);
    }, []),
  };
}
