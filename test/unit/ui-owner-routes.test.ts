/**
 * The dashboard's routes and its settings patch (plan §12).
 *
 * Two small pure things with outsized consequences: the path parser decides
 * what a reload lands on, and `buildPatch` decides what a save sends — and
 * `PATCH` treats an absent field and a null field differently, so sending a
 * field nobody touched is how an intro gets cleared by accident.
 */
import { describe, expect, it } from 'vitest';
import type { Queue } from '../../src/core/model.js';
import { parseRoute, queuePath } from '../../src/ui/owner/router.js';
import { fromLocalInput, toLocalInput } from '../../src/ui/owner/format.js';
import {
  buildPatch,
  formFromQueue,
  isEmptyPatch,
  sameForm,
} from '../../src/ui/owner/settingsForm.js';

describe('parseRoute', () => {
  it('reads the list at the root', () => {
    expect(parseRoute('/')).toEqual({ name: 'list' });
    expect(parseRoute('')).toEqual({ name: 'list' });
  });

  it('reads a queue and its tab', () => {
    expect(parseRoute('/q/sprites')).toEqual({ name: 'queue', slug: 'sprites', tab: 'overview' });
    expect(parseRoute('/q/sprites/settings')).toEqual({
      name: 'queue',
      slug: 'sprites',
      tab: 'settings',
    });
    expect(parseRoute('/q/sprites/judgments')).toEqual({
      name: 'queue',
      slug: 'sprites',
      tab: 'judgments',
    });
  });

  it('ignores a trailing slash and decodes the handle', () => {
    expect(parseRoute('/q/batch-07/')).toEqual({ name: 'queue', slug: 'batch-07', tab: 'overview' });
    expect(parseRoute('/q/a%20b')).toEqual({ name: 'queue', slug: 'a b', tab: 'overview' });
  });

  it('does not invent a tab', () => {
    expect(parseRoute('/q/sprites/nope').name).toBe('unknown');
    expect(parseRoute('/elsewhere').name).toBe('unknown');
  });

  it('spells the same paths it parses', () => {
    expect(queuePath('sprites')).toBe('/q/sprites');
    expect(queuePath('sprites', 'judgments')).toBe('/q/sprites/judgments');
    expect(parseRoute(queuePath('sprites', 'settings'))).toEqual({
      name: 'queue',
      slug: 'sprites',
      tab: 'settings',
    });
  });
});

function queue(overrides: Partial<Queue> = {}): Queue {
  return {
    id: 'q_1',
    owner_id: 'local',
    project: 'demo',
    title: 'Sprites',
    intro: 'Read this first',
    outro: null,
    mode: 'single',
    feedback: 'optional',
    identity: 'name_email',
    order: 'coverage',
    completion: { min_reviews_per_card: 2 },
    options: null,
    prompt: 'Is this usable?',
    target: 50,
    status: 'open',
    share_token: 'sprites',
    public_url: null,
    created_at: '2026-09-20T09:00:00.000Z',
    closed_at: null,
    ...overrides,
  };
}

describe('the settings form', () => {
  const row = queue();
  const original = formFromQueue(row, toLocalInput);

  it('sends nothing when nothing changed', () => {
    expect(sameForm(original, formFromQueue(row, toLocalInput))).toBe(true);
    expect(isEmptyPatch(buildPatch(original, row, fromLocalInput))).toBe(true);
  });

  it('sends only the field that changed', () => {
    const patch = buildPatch({ ...original, prompt: 'Is this on model?' }, row, fromLocalInput);
    expect(patch).toEqual({ prompt: 'Is this on model?' });
  });

  it('clears a nullable field with null, not with an empty string', () => {
    expect(buildPatch({ ...original, intro: '   ' }, row, fromLocalInput)).toEqual({ intro: null });
    expect(buildPatch({ ...original, prompt: '' }, row, fromLocalInput)).toEqual({ prompt: null });
    expect(buildPatch({ ...original, target: '' }, row, fromLocalInput)).toEqual({ target: null });
  });

  it('refuses to send an empty title or an empty link name', () => {
    expect(isEmptyPatch(buildPatch({ ...original, title: '  ' }, row, fromLocalInput))).toBe(true);
    expect(isEmptyPatch(buildPatch({ ...original, slug: '' }, row, fromLocalInput))).toBe(true);
  });

  it('sends the link name when it is renamed', () => {
    expect(buildPatch({ ...original, slug: 'batch-07' }, row, fromLocalInput)).toEqual({
      slug: 'batch-07',
    });
  });

  it('sends the whole completion rule when one part of it changes', () => {
    const patch = buildPatch({ ...original, minReviews: '3' }, row, fromLocalInput);
    expect(patch).toEqual({ completion: { min_reviews_per_card: 3 } });
  });

  it('drops a completion rule by leaving its field blank', () => {
    expect(buildPatch({ ...original, minReviews: '' }, row, fromLocalInput)).toEqual({
      completion: {},
    });
  });

  it('turns a deadline into an ISO string with an offset', () => {
    const patch = buildPatch(
      { ...original, deadline: toLocalInput('2026-12-01T09:30:00Z') },
      row,
      fromLocalInput,
    );
    const deadline = patch.completion?.deadline;
    expect(deadline).toBeDefined();
    expect(Date.parse(deadline as string)).toBe(Date.parse('2026-12-01T09:30:00Z'));
  });

  it('does not call a deadline changed when only its spelling differs', () => {
    const withDeadline = queue({ completion: { deadline: '2026-12-01T09:30:00Z' } });
    const form = formFromQueue(withDeadline, toLocalInput);
    expect(isEmptyPatch(buildPatch(form, withDeadline, fromLocalInput))).toBe(true);
  });

  it('carries mode and order when they change, for the server to allow or refuse', () => {
    expect(buildPatch({ ...original, mode: 'pair', order: 'fixed' }, row, fromLocalInput)).toEqual({
      mode: 'pair',
      order: 'fixed',
    });
  });

  it('reads a queue with nothing set into blank fields', () => {
    const bare = queue({ intro: null, prompt: null, target: null, completion: {}, share_token: null });
    expect(formFromQueue(bare, toLocalInput)).toMatchObject({
      intro: '',
      prompt: '',
      target: '',
      minReviews: '',
      deadline: '',
      slug: '',
    });
  });

  it('ignores a target that is not a positive whole number', () => {
    expect(isEmptyPatch(buildPatch({ ...original, target: '0' }, queue({ target: null }), fromLocalInput))).toBe(
      true,
    );
  });
});
