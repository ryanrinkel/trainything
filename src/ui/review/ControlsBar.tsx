/**
 * The controls bar (plan-queue-ui §4.1): round buttons on a quiet bar, a word
 * under each, and on a desktop the key that does the same thing (§4.2), so
 * the keyboard is taught by looking. The colour lives in the icon and the
 * ring, not a filled slab, so the card stays the loudest thing on screen.
 *
 * Red and green belong to single mode only: in pair mode A and B are the same
 * neutral button, because a preference has no wrong side (§4.4).
 */
import type { ReactNode } from 'react';
import type { Mode, Verdict } from '../../core/model.js';
import { IconAccept, IconReject, IconSkip } from './icons.js';

function RoundButton({
  tone,
  size,
  label,
  keycap,
  icon,
  disabled,
  onClick,
}: {
  tone: 'reject' | 'accept' | 'neutral' | 'quiet';
  size: 'big' | 'small';
  label: string;
  keycap: string;
  icon: ReactNode;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={`rv-btn rv-btn-${tone} rv-btn-${size}`}
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      aria-keyshortcuts={keycap === '←' ? 'ArrowLeft' : keycap === '→' ? 'ArrowRight' : keycap}
    >
      <span className="rv-btn-disc">{icon}</span>
      <span className="rv-btn-word" aria-hidden="true">
        {label}
      </span>
      <kbd className="rv-keycap" aria-hidden="true">
        {keycap}
      </kbd>
    </button>
  );
}

export function ControlsBar({
  mode,
  disabled,
  onChoose,
  selectCount,
  onSelectDone,
  matchPlaced,
  matchTotal,
  onMatchDone,
}: {
  mode: Mode;
  disabled: boolean;
  onChoose: (verdict: Verdict) => void;
  selectCount: number;
  onSelectDone: () => void;
  matchPlaced: number;
  matchTotal: number;
  onMatchDone: () => void;
}) {
  const skip = (
    <RoundButton
      tone="quiet"
      size="small"
      label="Skip"
      keycap="S"
      icon={<IconSkip />}
      disabled={disabled}
      onClick={() => onChoose('skip')}
    />
  );

  if (mode === 'single' || mode === 'pair') {
    const pair = mode === 'pair';
    return (
      <footer className="rv-controls">
        <RoundButton
          tone={pair ? 'neutral' : 'reject'}
          size="big"
          label={pair ? 'A' : 'Reject'}
          keycap="←"
          icon={pair ? <span className="rv-btn-letter">A</span> : <IconReject />}
          disabled={disabled}
          onClick={() => onChoose(pair ? 'a' : 'reject')}
        />
        {skip}
        <RoundButton
          tone={pair ? 'neutral' : 'accept'}
          size="big"
          label={pair ? 'B' : 'Accept'}
          keycap="→"
          icon={pair ? <span className="rv-btn-letter">B</span> : <IconAccept />}
          disabled={disabled}
          onClick={() => onChoose(pair ? 'b' : 'accept')}
        />
      </footer>
    );
  }

  if (mode === 'choose') {
    return <footer className="rv-controls">{skip}</footer>;
  }

  if (mode === 'select') {
    return (
      <footer className="rv-controls rv-controls-wide">
        <button type="button" className="btn btn-quiet rv-none" onClick={() => onChoose([])} disabled={disabled}>
          None of these
        </button>
        {skip}
        <button
          type="button"
          className="btn btn-primary rv-done"
          onClick={onSelectDone}
          disabled={disabled || selectCount === 0}
        >
          {`Done (${selectCount})`}
          <kbd className="rv-keycap rv-keycap-inline" aria-hidden="true">
            Enter
          </kbd>
        </button>
      </footer>
    );
  }

  return (
    <footer className="rv-controls rv-controls-wide">
      {skip}
      <button type="button" className="btn btn-primary rv-done" onClick={onMatchDone} disabled={disabled}>
        {`Done (${matchPlaced} of ${matchTotal} placed)`}
        <kbd className="rv-keycap rv-keycap-inline" aria-hidden="true">
          Enter
        </kbd>
      </button>
    </footer>
  );
}
