/**
 * Settings (plan §12 D1 read-only, D2 the form): the twelve config fields
 * (design §8.8) edited in place, with one Save button and the reviewer's
 * landing page previewed beside them.
 *
 * Two fields carry consequences the owner has to see before they act:
 *
 *   - `slug` is the review link. Renaming it kills the old one, so the warning
 *     appears the moment the field differs, not after the save.
 *   - `mode` and `order` are locked once the queue has cards, because changing
 *     them mid-review would corrupt the data (plan §12 D2). The server answers
 *     409; the form does not let it get that far.
 *
 * Close and reopen live here too, each stating what a reviewer will see.
 */
import { useEffect, useState } from 'react';
import { FEEDBACKS, IDENTITIES, MODES, ORDERS, usesOptions } from '../../../core/model.js';
import type { Feedback, Identity, Mode, Option, Order } from '../../../core/model.js';
import { closeQueue, describeError, patchQueue, reopenQueue } from '../api.js';
import { dateTime, fromLocalInput, toLocalInput } from '../format.js';
import { queuePath, navigate } from '../router.js';
import {
  buildPatch,
  formFromQueue,
  isEmptyPatch,
  sameForm,
  type SettingsForm,
} from '../settingsForm.js';
import type { QueueState } from '../useQueue.js';
import { Preview } from './Preview.js';

const FEEDBACK_HELP: Record<Feedback, string> = {
  off: 'off: no note box at all.',
  optional: 'optional: a note box the reviewer can use.',
  on_reject: 'on_reject: the note box opens on a reject.',
  required: 'required: no judgment goes through without a note.',
};

const IDENTITY_HELP: Record<Identity, string> = {
  name_email: 'name_email: reviewers give a name and an email before they start.',
  anonymous: 'anonymous: nobody is asked who they are.',
};

const MODE_HELP: Record<Mode, string> = {
  single: 'single: one thing per card, accept or reject.',
  pair: 'pair: two things per card, pick A or B.',
  choose: 'choose: one thing per card, pick one of the options below.',
  select: 'select: one thing per card, pick any of the options below (or none).',
  match: 'match: pair the left-hand items with the right-hand ones. Cards come from a manifest whose items carry side.',
};

/** A new row's id, kept in the shape OptionSchema accepts. */
function optionIdFrom(label: string, taken: ReadonlySet<string>): string {
  const base = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  const seed = base === '' || !/^[a-z0-9]/.test(base) ? 'option' : base;
  if (!taken.has(seed) && seed !== 'skip') return seed;
  for (let n = 2; ; n++) {
    const candidate = `${seed}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/**
 * The answer list (plan-modes §4). Labels and hints stay editable for the life
 * of the queue — they are what the reviewer reads, not what the data says —
 * and new options can be appended at any time. Ids go read-only the moment
 * cards exist, and rows stop being removable, because a stored verdict is an
 * id: renaming or dropping one would rewrite judgments that are already in.
 */
function OptionsEditor({
  options,
  locked,
  disabled,
  onChange,
}: {
  options: Option[];
  /** the queue has cards */
  locked: boolean;
  disabled: boolean;
  onChange: (next: Option[]) => void;
}) {
  const set = (index: number, patch: Partial<Option>): void => {
    onChange(options.map((option, i) => (i === index ? { ...option, ...patch } : option)));
  };

  return (
    <div className="o-options">
      <span className="o-options-title">Options</span>
      <ul className="o-option-list">
        {options.map((option, index) => (
          <li className="o-option-row" key={option.id}>
            <input
              className="o-option-id"
              value={option.id}
              onChange={(event) => set(index, { id: event.target.value.trim() })}
              disabled={disabled || locked}
              spellCheck={false}
              aria-label={`Option ${index + 1} id`}
            />
            <input
              className="o-option-label"
              value={option.label}
              onChange={(event) => set(index, { label: event.target.value })}
              disabled={disabled}
              aria-label={`Option ${index + 1} label`}
            />
            <input
              className="o-option-hint"
              value={option.hint ?? ''}
              placeholder="hint (optional)"
              onChange={(event) => set(index, { hint: event.target.value })}
              disabled={disabled}
              aria-label={`Option ${index + 1} hint`}
            />
            <button
              type="button"
              className="btn btn-quiet o-option-drop"
              onClick={() => onChange(options.filter((_, i) => i !== index))}
              disabled={disabled || locked || options.length <= 2}
              aria-label={`Remove option ${option.id}`}
            >
              &times;
            </button>
          </li>
        ))}
      </ul>
      <button
        type="button"
        className="btn btn-quiet"
        disabled={disabled || options.length >= 12}
        onClick={() =>
          onChange([...options, { id: optionIdFrom('option', new Set(options.map((o) => o.id))), label: '' }])
        }
      >
        Add an option
      </button>
      <small className="o-hint">
        {locked
          ? 'Ids are locked and options cannot be removed once the queue has cards: judgments already refer to them. Labels, hints and new options are fine.'
          : 'The id is what lands in the results; the label is what the reviewer taps. Two to twelve.'}
      </small>
    </div>
  );
}

const ORDER_HELP: Record<Order, string> = {
  coverage: 'coverage: least-judged cards first, so reviewers spread out.',
  fixed: 'fixed: insertion order, for when sequence matters.',
};

export function Settings({ handle, state }: { handle: string; state: QueueState }) {
  const { detail, status, setDetail, refresh } = state;
  const queue = detail?.queue ?? null;

  const [form, setForm] = useState<SettingsForm | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const [statusBusy, setStatusBusy] = useState(false);

  // The queue arrives asynchronously, and a save replaces it: both reset the
  // form, but an edit in flight must not be thrown away by the live poll, so
  // this keys off the row's identity and its updated fields only.
  const stamp =
    queue === null
      ? ''
      : JSON.stringify([
          queue.id,
          queue.title,
          queue.share_token,
          queue.intro,
          queue.prompt,
          queue.feedback,
          queue.identity,
          queue.target,
          queue.mode,
          queue.order,
          queue.completion,
        ]);

  useEffect(() => {
    if (queue === null) return;
    setForm(formFromQueue(queue, toLocalInput));
    // `stamp` is the row's editable fields joined: it changes when the queue
    // really changed, and not when the 3-second status poll ticks.
  }, [stamp]);

  if (queue === null || form === null) return <p className="muted">Loading...</p>;

  const original = formFromQueue(queue, toLocalInput);
  const dirty = !sameForm(form, original);
  const locked = (status?.cards ?? 0) > 0;
  const slugChanged = form.slug.trim() !== (queue.share_token ?? '');

  const set = <K extends keyof SettingsForm>(key: K, value: SettingsForm[K]): void => {
    setForm({ ...form, [key]: value });
  };

  const save = (): void => {
    const patch = buildPatch(form, queue, fromLocalInput);
    if (isEmptyPatch(patch)) {
      setNotice('Nothing changed.');
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    void patchQueue(handle, patch)
      .then((response) => {
        setDetail({
          queue: response.queue,
          local_url: response.local_url,
          share_url: response.share_url,
        });
        if (response.link_changed) {
          const next = response.queue.share_token ?? response.queue.id;
          navigate(queuePath(next, 'settings'), { replace: true });
          setNotice(
            `Saved. The link is now ${response.local_url}${
              response.share_url === null ? '' : ` and ${response.share_url}`
            }. The old link no longer works.`,
          );
        } else {
          setNotice('Saved.');
        }
      })
      .catch((err: unknown) => setError(describeError(err)))
      .finally(() => setSaving(false));
  };

  const changeStatus = (action: 'close' | 'reopen'): void => {
    setStatusBusy(true);
    setError(null);
    setNotice(null);
    const call = action === 'close' ? closeQueue(handle) : reopenQueue(handle);
    void call
      .then((response) => {
        if (detail !== null) setDetail({ ...detail, queue: response.queue });
        setNotice(action === 'close' ? 'Closed. Results stay readable.' : 'Open again.');
        setConfirmClose(false);
        return refresh();
      })
      .catch((err: unknown) => setError(describeError(err)))
      .finally(() => setStatusBusy(false));
  };

  return (
    <div className="o-settings">
      <form
        className="o-card o-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (!saving && dirty) save();
        }}
      >
        <h2 className="o-card-title">Settings</h2>

        <label className="o-field">
          <span>Title</span>
          <input
            value={form.title}
            onChange={(event) => set('title', event.target.value)}
            disabled={saving}
            required
          />
          <small className="o-hint">The heading on the reviewer&rsquo;s first screen.</small>
        </label>

        <label className="o-field">
          <span>Link name</span>
          <input
            value={form.slug}
            onChange={(event) => set('slug', event.target.value)}
            disabled={saving}
            spellCheck={false}
          />
          <small className="o-hint">
            Letters, digits and dashes. The review link is /r/{form.slug.trim() || 'name'}.
          </small>
        </label>
        {slugChanged ? (
          <p className="notice">
            Renaming the link kills the old one; anyone holding it will see &ldquo;This link
            isn&rsquo;t valid&rdquo;.
          </p>
        ) : null}

        <label className="o-field">
          <span>Intro</span>
          <textarea
            value={form.intro}
            onChange={(event) => set('intro', event.target.value)}
            disabled={saving}
            rows={5}
          />
          <small className="o-hint">Markdown. Shown once, and again when a reviewer presses ?.</small>
        </label>

        <label className="o-field">
          <span>Prompt</span>
          <input
            value={form.prompt}
            onChange={(event) => set('prompt', event.target.value)}
            disabled={saving}
          />
          <small className="o-hint">The question asked on every card unless the card has its own.</small>
        </label>

        <label className="o-field">
          <span>Feedback</span>
          <select
            value={form.feedback}
            onChange={(event) => set('feedback', event.target.value as Feedback)}
            disabled={saving}
          >
            {FEEDBACKS.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
          <small className="o-hint">{FEEDBACK_HELP[form.feedback]}</small>
        </label>

        <label className="o-field">
          <span>Identity</span>
          <select
            value={form.identity}
            onChange={(event) => set('identity', event.target.value as Identity)}
            disabled={saving}
          >
            {IDENTITIES.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
          <small className="o-hint">{IDENTITY_HELP[form.identity]}</small>
        </label>

        <label className="o-field">
          <span>Target per reviewer</span>
          <input
            type="number"
            min={1}
            step={1}
            value={form.target}
            onChange={(event) => set('target', event.target.value)}
            disabled={saving}
          />
          <small className="o-hint">
            Blank for none. A soft goal: the reviewer is thanked and may keep going.
          </small>
        </label>

        <label className="o-field">
          <span>Reviews per card</span>
          <input
            type="number"
            min={1}
            step={1}
            value={form.minReviews}
            onChange={(event) => set('minReviews', event.target.value)}
            disabled={saving}
          />
          <small className="o-hint">Blank for none. The queue is done when every card has this many.</small>
        </label>

        <label className="o-field">
          <span>Deadline</span>
          <input
            type="datetime-local"
            value={form.deadline}
            onChange={(event) => set('deadline', event.target.value)}
            disabled={saving}
          />
          <small className="o-hint">Blank for none. Your time zone.</small>
        </label>

        <label className="o-field">
          <span>Mode</span>
          <select
            value={form.mode}
            onChange={(event) => set('mode', event.target.value as Mode)}
            disabled={saving || locked}
          >
            {MODES.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
          <small className="o-hint">
            {locked ? 'Locked once the queue has cards.' : MODE_HELP[form.mode]}
          </small>
        </label>

        {usesOptions(form.mode) ? (
          <OptionsEditor
            options={form.options}
            locked={locked}
            disabled={saving}
            onChange={(next) => set('options', next)}
          />
        ) : null}

        <label className="o-field">
          <span>Order</span>
          <select
            value={form.order}
            onChange={(event) => set('order', event.target.value as Order)}
            disabled={saving || locked}
          >
            {ORDERS.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
          <small className="o-hint">
            {locked ? 'Locked once the queue has cards.' : ORDER_HELP[form.order]}
          </small>
        </label>

        <div className="o-field-readonly">
          <span className="o-hint">Project {queue.project}</span>
          <span className="o-hint">Created {dateTime(queue.created_at)}</span>
          <span className="o-hint">
            Status {queue.status}
            {queue.closed_at === null ? '' : `, closed ${dateTime(queue.closed_at)}`}
          </span>
        </div>

        {error === null ? null : (
          <p className="o-error" role="alert">
            {error}
          </p>
        )}
        <p className="o-status" aria-live="polite">
          {saving ? 'Saving...' : (notice ?? '')}
        </p>

        <div className="o-form-actions">
          <button type="submit" className="btn btn-primary" disabled={saving || !dirty}>
            {saving ? 'Saving...' : 'Save'}
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => setForm(original)}
            disabled={saving || !dirty}
          >
            Undo changes
          </button>
        </div>
      </form>

      <div className="o-settings-side">
        <Preview
          values={{
            title: form.title,
            intro: form.intro,
            prompt: form.prompt,
            mode: form.mode,
            identity: form.identity,
            feedback: form.feedback,
            target: form.target,
          }}
        />

        <section className="o-card">
          <h2 className="o-card-title">{queue.status === 'open' ? 'Close the queue' : 'Reopen the queue'}</h2>
          {queue.status === 'open' ? (
            <>
              <p className="muted">
                Reviewers who open the link will see &ldquo;This queue was closed by its
                owner.&rdquo; Results stay readable.
              </p>
              {confirmClose ? (
                <div className="o-form-actions">
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => changeStatus('close')}
                    disabled={statusBusy}
                  >
                    {statusBusy ? 'Closing...' : 'Yes, close it'}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setConfirmClose(false)}
                    disabled={statusBusy}
                  >
                    Keep it open
                  </button>
                </div>
              ) : (
                <button type="button" className="btn" onClick={() => setConfirmClose(true)}>
                  Close queue
                </button>
              )}
            </>
          ) : (
            <>
              <p className="muted">Reviewers can judge again. The link starts working again too.</p>
              <button
                type="button"
                className="btn"
                onClick={() => changeStatus('reopen')}
                disabled={statusBusy}
              >
                {statusBusy ? 'Reopening...' : 'Reopen queue'}
              </button>
            </>
          )}
        </section>

        <p className="o-hint">Add cards from the Overview tab.</p>
      </div>
    </div>
  );
}
