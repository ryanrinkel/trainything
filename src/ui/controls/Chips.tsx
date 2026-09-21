/**
 * Option chips — the control for `choose` and `select` (plan-modes §3).
 *
 * One row, wrapping, in the queue's order: a chip row in the owner's order
 * already reads as a scale, which is why an ordered option set needs no
 * separate rendering. More than four options stack vertically in portrait,
 * where a wrapped row turns into a ragged block.
 *
 * In `choose` a tap is the verdict and the card advances. In `select` a tap
 * toggles and the bottom bar submits, so the same chip does two jobs and looks
 * the same doing them — the difference the reviewer sees is the check mark.
 */
import type { Option } from '../../core/model.js';

/** `1`–`9`, then `0` for the tenth. Options past ten are mouse-only. */
export function keyForIndex(index: number): string | null {
  if (index < 9) return String(index + 1);
  if (index === 9) return '0';
  return null;
}

export function Chips({
  options,
  selected,
  disabled,
  onPick,
  multiple,
}: {
  options: Option[];
  /** ids to show as chosen; empty in choose mode, where a tap submits */
  selected: string[];
  disabled: boolean;
  onPick: (id: string) => void;
  multiple: boolean;
}) {
  return (
    <div
      className={`chips${options.length > 4 ? ' chips-many' : ''}`}
      role={multiple ? 'group' : 'radiogroup'}
      aria-label={multiple ? 'Pick any that apply' : 'Pick one'}
    >
      {options.map((option, index) => {
        const on = selected.includes(option.id);
        const key = keyForIndex(index);
        return (
          <button
            key={option.id}
            type="button"
            className={`chip${on ? ' chip-on' : ''}`}
            onClick={() => onPick(option.id)}
            disabled={disabled}
            role={multiple ? 'checkbox' : 'radio'}
            aria-checked={on}
            data-option={option.id}
          >
            <span className="chip-line">
              {key === null ? null : <span className="chip-key">{key}</span>}
              <span className="chip-label">{option.label}</span>
              {multiple ? <span className="chip-check">{on ? '✓' : ''}</span> : null}
            </span>
            {option.hint === undefined || option.hint === '' ? null : (
              <span className="chip-hint">{option.hint}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
