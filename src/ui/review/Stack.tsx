/**
 * The card stack (plan-queue-ui §4.1, §5): the card on top, the next one
 * behind it as an edge, and any card on its way out.
 *
 * Every card is keyed by its id and walks the same path -- under -> top ->
 * leaving -- so the DOM element (and the image it has already decoded) is
 * the same one from the moment it is drawn behind to the moment it leaves.
 * The order in the list follows that path too, which means React never moves
 * a node and no running transition is cut short.
 *
 * The flow changes the card the moment a verdict is chosen. The stack
 * notices that the card it was showing is the one `recent` names and keeps it
 * as a leaving card, which flies off from wherever it was -- mid-drag, docked,
 * or at rest after a button or a key -- in the verdict's direction. A card
 * the flow takes back (a failed judge) is simply top again.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { Mode, ReviewerCard, Verdict } from '../../core/model.js';
import { SWIPE } from '../swipe.js';
import type { RecentVerdict } from '../useJudgeFlow.js';
import { prefersReducedMotion, setStamps, springBack, useSwipe } from '../useSwipe.js';

type Role = 'under' | 'top' | 'leaving';

/** Which way a verdict throws the card: -1 left, 1 right, 0 down (skip), null up (an answer). */
export function throwDirection(verdict: Verdict): -1 | 0 | 1 | null {
  if (verdict === 'reject' || verdict === 'a') return -1;
  if (verdict === 'accept' || verdict === 'b') return 1;
  if (verdict === 'skip') return 0;
  return null;
}

function offscreen(verdict: Verdict, width: number): { transform: string; opacity: number } {
  const dir = throwDirection(verdict);
  if (dir === 0) return { transform: 'translate(0px, 60px) scale(0.9)', opacity: 0 };
  if (dir === null) return { transform: 'translate(0px, -40px) scale(0.96)', opacity: 0 };
  return { transform: `translate(${dir * width * 1.5}px, 40px) rotate(${dir * 22}deg)`, opacity: 1 };
}

/** Where a docked card rests: a third of the way out toward its verdict, stamp showing (§5.3). */
function dockTransform(verdict: Verdict, width: number): string {
  const dir = throwDirection(verdict);
  if (dir === 0 || dir === null) return 'translate(0px, 24%)';
  return `translate(${dir * width * 0.33}px, 0px) rotate(${prefersReducedMotion() ? 0 : dir * 8}deg)`;
}

interface Leaving {
  card: ReviewerCard;
  verdict: Verdict;
}

export interface StackProps {
  mode: Mode;
  card: ReviewerCard | null;
  upcoming: ReviewerCard | null;
  recent: RecentVerdict | null;
  undone: RecentVerdict | null;
  /** the verdict a note is gating: the card docks toward it (§5.3) */
  pending: Verdict | null;
  /** the top card can be swiped */
  swipe: boolean;
  /** stamp words, left and right */
  stamps: [string, string];
  onSwipe: (direction: -1 | 1) => boolean;
  /** what goes inside a card */
  body: (card: ReviewerCard, role: Role) => ReactNode;
  /** shown in the stage when there is no card */
  empty: ReactNode;
  /** run the first-card nudge (§5.6) */
  nudge: boolean;
  onNudged: () => void;
}

export function Stack(props: StackProps) {
  const { card, upcoming, recent, undone } = props;
  const [shown, setShown] = useState<ReviewerCard | null>(card);
  const [leaving, setLeaving] = useState<Leaving[]>([]);

  // Derived state, updated during render so the card that just left is still
  // in this render's list and React keeps its element.
  if ((card?.id ?? null) !== (shown?.id ?? null)) {
    let next = leaving;
    if (shown !== null && recent !== null && recent.card.id === shown.id && !next.some((l) => l.card.id === shown.id)) {
      next = [...next, { card: shown, verdict: recent.verdict }];
    }
    if (card !== null) next = next.filter((l) => l.card.id !== card.id);
    if (next !== leaving) setLeaving(next);
    setShown(card);
  }

  const gone = (id: string): void => setLeaving((list) => list.filter((l) => l.card.id !== id));

  const list: Array<{ card: ReviewerCard; role: Role; verdict?: Verdict }> = [];
  if (upcoming !== null && upcoming.id !== card?.id && !leaving.some((l) => l.card.id === upcoming.id)) {
    list.push({ card: upcoming, role: 'under' });
  }
  if (card !== null) list.push({ card, role: 'top' });
  for (const l of leaving) list.push({ card: l.card, role: 'leaving', verdict: l.verdict });

  return (
    <div className="rv-stack">
      {card === null ? <div className="rv-empty">{props.empty}</div> : null}
      {list.map((entry) => (
        <StackCard
          key={entry.card.id}
          stack={props}
          card={entry.card}
          role={entry.role}
          verdict={entry.verdict ?? null}
          enterFrom={entry.role === 'top' && undone !== null && undone.card.id === entry.card.id ? undone : null}
          onGone={gone}
        />
      ))}
    </div>
  );
}

function StackCard({
  stack,
  card,
  role,
  verdict,
  enterFrom,
  onGone,
}: {
  stack: StackProps;
  card: ReviewerCard;
  role: Role;
  verdict: Verdict | null;
  enterFrom: RecentVerdict | null;
  onGone: (id: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const top = role === 'top';
  const docked = top ? stack.pending : null;

  useSwipe(ref, {
    enabled: top && stack.swipe && docked === null,
    onCommit: stack.onSwipe,
    onStart: cancelNudge,
  });

  // Leaving: fly off from wherever the card is now.
  useLayoutEffect(() => {
    const el = ref.current;
    if (el === null || role !== 'leaving' || verdict === null) return;
    const from = el.style.transform || 'none';
    el.style.transition = 'none';
    const reduce = prefersReducedMotion();
    const to = offscreen(verdict, el.offsetWidth);
    const animation = reduce
      ? el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: SWIPE.fadeMs, fill: 'forwards' })
      : el.animate(
          [
            { transform: from, opacity: 1 },
            { transform: to.transform, opacity: to.opacity },
          ],
          { duration: SWIPE.flyMs, easing: 'cubic-bezier(0.2, 0.7, 0.3, 1)', fill: 'forwards' },
        );
    const id = card.id;
    animation.onfinish = () => onGone(id);
    // Taken back before it was gone (a failed judge): straight to the middle.
    return () => {
      animation.cancel();
      springBack(el);
    };
    // Runs once, when the card starts leaving.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [role]);

  // An undo brings the card back in from the side it left (§5.7) -- to the
  // dock when a note was gating it, so it stands as it did before Send
  // (plan-note §5.3). The dock is set here, under the animation, so the
  // docking effect below finds it already there and has nothing to move.
  useLayoutEffect(() => {
    const el = ref.current;
    if (el === null || enterFrom === null) return;
    const swipeMode = stack.mode === 'single' || stack.mode === 'pair';
    const dock = docked !== null && swipeMode ? dockTransform(docked, el.offsetWidth) : null;
    if (dock !== null) {
      el.style.transition = 'none';
      el.style.transformOrigin = '50% 100%';
      el.style.transform = dock;
      setStamps(el, throwDirection(docked!) ?? 0, 1, false);
    }
    if (prefersReducedMotion()) return;
    const from = offscreen(enterFrom.verdict, el.offsetWidth);
    el.animate(
      [
        { transform: from.transform, opacity: from.opacity },
        { transform: dock ?? 'none', opacity: 1 },
      ],
      { duration: SWIPE.springMs, easing: 'cubic-bezier(0.2, 0.9, 0.3, 1.1)' },
    );
    // Once, on the undo that brought it back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enterFrom?.seq]);

  // Docked (§5.3): a gated verdict holds the card a third of the way out,
  // stamp showing, while the note sheet is up. Cancel springs it back.
  const wasDocked = useRef(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el === null || !top) return;
    const swipeMode = stack.mode === 'single' || stack.mode === 'pair';
    if (docked !== null && swipeMode) {
      wasDocked.current = true;
      const dir = throwDirection(docked);
      el.style.transition = `transform ${SWIPE.flyMs}ms cubic-bezier(0.2, 0.7, 0.3, 1)`;
      el.style.transformOrigin = '50% 100%';
      el.style.transform = dockTransform(docked, el.offsetWidth);
      setStamps(el, dir ?? 0, 1, true);
      return;
    }
    if (docked === null && wasDocked.current) {
      wasDocked.current = false;
      springBack(el);
    }
  }, [docked, top, stack.mode]);

  // The first-card nudge (§5.6): a 24 px shake left and right, once.
  const nudgeRef = useRef<Animation | null>(null);
  function cancelNudge(): void {
    nudgeRef.current?.cancel();
    nudgeRef.current = null;
    if (stack.nudge) stack.onNudged();
  }
  useEffect(() => {
    const el = ref.current;
    if (el === null || !top || !stack.nudge || !stack.swipe || prefersReducedMotion()) return;
    const timer = window.setTimeout(() => {
      nudgeRef.current = el.animate(
        [
          { transform: 'none' },
          { transform: 'translateX(-24px) rotate(-3deg)' },
          { transform: 'translateX(24px) rotate(3deg)' },
          { transform: 'none' },
        ],
        { duration: 900, easing: 'ease-in-out' },
      );
    }, 600);
    return () => {
      window.clearTimeout(timer);
      nudgeRef.current?.cancel();
    };
  }, [top, stack.nudge, stack.swipe]);

  const [left, right] = stack.stamps;
  return (
    <div
      ref={ref}
      className={`rv-card is-${role}${top && stack.swipe ? ' swipeable' : ''}`}
      data-card={card.id}
      aria-hidden={top ? undefined : true}
      inert={!top}
    >
      {card.label ? <span className="rv-pill">{card.label}</span> : null}
      <div className="rv-card-body">{stack.body(card, role)}</div>
      {stack.mode === 'single' || stack.mode === 'pair' ? (
        <>
          <span className={`rv-stamp rv-stamp-left rv-stamp-${stack.mode}`} data-stamp="-1" aria-hidden="true">
            {left}
          </span>
          <span className={`rv-stamp rv-stamp-right rv-stamp-${stack.mode}`} data-stamp="1" aria-hidden="true">
            {right}
          </span>
        </>
      ) : null}
    </div>
  );
}
