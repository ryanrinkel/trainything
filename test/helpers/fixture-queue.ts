/**
 * Deterministic fixtures for the results golden files.
 *
 * Every id, timestamp and sha is fixed: the golden files under test/golden
 * are compared byte for byte, so nothing here may depend on the clock, the
 * filesystem or randomness.
 */
import type {
  CardWithItems,
  Item,
  ItemKind,
  Judgment,
  Queue,
  Reviewer,
  Verdict,
} from '../../src/core/model.js';

export interface Fixture {
  queue: Queue;
  cards: CardWithItems[];
  judgments: Judgment[];
  reviewers: Reviewer[];
}

const DAY = '2026-09-09';

/** '10:00:00' → '2026-09-09T10:00:00.000Z' */
function at(time: string): string {
  return `${DAY}T${time}.000Z`;
}

/** A stable, sha256-shaped stand-in for card `n`'s blob. */
function sha(n: number): string {
  return n.toString(16).padStart(2, '0').repeat(32);
}

const EXT: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
};

/** What the CLI does with `--out`: relative blobs/ path, null for inline text. */
export function fixtureItemSrc(item: Item): string | null {
  if (item.blob_sha === null) return null;
  return `blobs/${item.blob_sha}${EXT[item.mime ?? ''] ?? ''}`;
}

function imageItem(cardId: string, index: number, ref: string, blobSha: string): Item {
  return {
    id: `i_${ref.replace(/\W/g, '')}`,
    card_id: cardId,
    position: index,
    kind: 'image' as ItemKind,
    ref,
    meta: {},
    blob_sha: blobSha,
    text: null,
    mime: 'image/png',
    width: 64,
    height: 64,
    duration_ms: null,
  };
}

function textItem(cardId: string, index: number, ref: string, text: string): Item {
  return {
    id: `i_${ref.replace(/\W/g, '')}`,
    card_id: cardId,
    position: index,
    kind: 'text' as ItemKind,
    ref,
    meta: {},
    blob_sha: null,
    text,
    mime: null,
    width: null,
    height: null,
    duration_ms: null,
  };
}

function reviewer(queueId: string, id: string, name: string, email: string, seen: string): Reviewer {
  return {
    id,
    queue_id: queueId,
    name,
    email,
    email_hash: `hash_${id}`,
    token_hash: null,
    created_at: at('09:59:00'),
    last_seen_at: at(seen),
  };
}

interface JudgmentSpec {
  card: string;
  reviewer: string;
  verdict: Verdict;
  note?: string;
  time: string;
}

function judgments(specs: JudgmentSpec[], cardIds: Map<string, string>): Judgment[] {
  return specs.map((spec, i) => ({
    id: `j_${String(i + 1).padStart(3, '0')}`,
    card_id: cardIds.get(spec.card) ?? spec.card,
    reviewer_id: spec.reviewer,
    verdict: spec.verdict,
    note: spec.note ?? null,
    ms: 1200 + i * 40,
    created_at: at(spec.time),
  }));
}

/**
 * Single mode. 8 cards, 3 reviewers:
 *   s001–s003 unanimous accept (one accept note on s002)
 *   s004–s005 unanimous reject (one note each)
 *   s006      contested — 1 accept / 1 reject with a note
 *   s007      judged, but only skipped
 *   s008      unjudged
 */
export function singleFixture(): Fixture {
  const queue: Queue = {
    id: 'q_batch07',
    owner_id: 'ow_local',
    project: 'vn-sprites',
    title: 'Batch 07 sprites',
    intro: 'Sprites from batch 07. Reject anything off-model.',
    mode: 'single',
    feedback: 'on_reject',
    identity: 'name_email',
    order: 'coverage',
    completion: { min_reviews_per_card: 2 },
    prompt: null,
    target: null,
    status: 'closed',
    share_token: null,
    public_url: null,
    created_at: at('09:00:00'),
    closed_at: at('12:00:00'),
  };

  const refs = ['s001', 's002', 's003', 's004', 's005', 's006', 's007', 's008'];
  const cardIds = new Map<string, string>();
  const cards: CardWithItems[] = refs.map((ref, i) => {
    const id = `c_${ref}`;
    cardIds.set(ref, id);
    return {
      id,
      queue_id: queue.id,
      position: i + 1,
      ref,
      prompt: 'Does the hair match the reference?',
      label: null,
      meta: i === 0 ? { pixel_art: true } : {},
      items: [imageItem(id, 1, `${ref}.png`, sha(i + 1))],
    };
  });

  const reviewers: Reviewer[] = [
    // Deliberately not in first-judgment order: buildResults must sort them.
    reviewer(queue.id, 'rv_ana', 'Ana', 'ana@example.com', '10:07:30'),
    reviewer(queue.id, 'rv_bo', 'Bo', 'bo@example.com', '10:12:00'),
    reviewer(queue.id, 'rv_ryan', 'Ryan', 'ryan@example.com', '10:03:00'),
  ];

  const specs: JudgmentSpec[] = [
    { card: 's001', reviewer: 'rv_ryan', verdict: 'accept', time: '10:00:00' },
    { card: 's002', reviewer: 'rv_ryan', verdict: 'accept', time: '10:00:30' },
    { card: 's003', reviewer: 'rv_ryan', verdict: 'accept', time: '10:01:00' },
    { card: 's004', reviewer: 'rv_ryan', verdict: 'reject', note: 'hair went orange again', time: '10:01:30' },
    { card: 's005', reviewer: 'rv_ryan', verdict: 'reject', time: '10:02:00' },
    { card: 's006', reviewer: 'rv_ryan', verdict: 'accept', time: '10:02:30' },
    { card: 's007', reviewer: 'rv_ryan', verdict: 'skip', time: '10:03:00' },

    { card: 's001', reviewer: 'rv_ana', verdict: 'accept', time: '10:05:00' },
    { card: 's002', reviewer: 'rv_ana', verdict: 'accept', note: 'nice pose', time: '10:05:30' },
    { card: 's003', reviewer: 'rv_ana', verdict: 'accept', time: '10:06:00' },
    { card: 's004', reviewer: 'rv_ana', verdict: 'reject', time: '10:06:30' },
    { card: 's005', reviewer: 'rv_ana', verdict: 'reject', note: 'scarf missing', time: '10:07:00' },
    { card: 's006', reviewer: 'rv_ana', verdict: 'reject', note: 'reads as the narrator', time: '10:07:30' },

    { card: 's001', reviewer: 'rv_bo', verdict: 'accept', time: '10:10:00' },
    { card: 's002', reviewer: 'rv_bo', verdict: 'accept', time: '10:10:30' },
    { card: 's003', reviewer: 'rv_bo', verdict: 'accept', time: '10:11:00' },
    { card: 's004', reviewer: 'rv_bo', verdict: 'reject', time: '10:11:30' },
    { card: 's005', reviewer: 'rv_bo', verdict: 'reject', time: '10:12:00' },
  ];

  return { queue, cards, judgments: judgments(specs, cardIds), reviewers };
}

/**
 * Pair mode. 3 cards:
 *   p01 consensus a, n = 3, agreement 0.667
 *   p02 consensus b, n = 1 (plus a skip)
 *   p03 contested, text items, no prompt
 */
export function pairFixture(): Fixture {
  const queue: Queue = {
    id: 'q_pairs',
    owner_id: 'ow_local',
    project: 'vn-sprites',
    title: 'Portrait pairs',
    intro: null,
    mode: 'pair',
    feedback: 'optional',
    identity: 'name_email',
    order: 'fixed',
    completion: {},
    prompt: null,
    target: null,
    status: 'open',
    share_token: null,
    public_url: null,
    created_at: at('09:30:00'),
    closed_at: null,
  };

  const cardIds = new Map<string, string>();
  const mk = (ref: string, position: number, prompt: string | null, items: (id: string) => Item[]): CardWithItems => {
    const id = `c_${ref}`;
    cardIds.set(ref, id);
    return { id, queue_id: queue.id, position, ref, prompt, label: null, meta: {}, items: items(id) };
  };

  const cards: CardWithItems[] = [
    mk('p01', 1, 'Which is more on-model?', (id) => [
      imageItem(id, 1, 'p01a.png', sha(17)),
      imageItem(id, 2, 'p01b.png', sha(18)),
    ]),
    mk('p02', 2, 'Which is more on-model?', (id) => [
      imageItem(id, 1, 'p02a.png', sha(19)),
      imageItem(id, 2, 'p02b.png', sha(20)),
    ]),
    mk('p03', 3, null, (id) => [
      textItem(id, 1, 'p03a', 'Ellis leans on the railing and says nothing.'),
      textItem(id, 2, 'p03b', 'Ellis, leaning on the railing, said nothing at all.'),
    ]),
  ];

  const reviewers: Reviewer[] = [
    reviewer(queue.id, 'rv_ryan', 'Ryan', 'ryan@example.com', '11:02:00'),
    reviewer(queue.id, 'rv_ana', 'Ana', 'ana@example.com', '11:06:00'),
    reviewer(queue.id, 'rv_bo', 'Bo', 'bo@example.com', '11:10:00'),
  ];

  const specs: JudgmentSpec[] = [
    { card: 'p01', reviewer: 'rv_ryan', verdict: 'a', time: '11:00:00' },
    { card: 'p02', reviewer: 'rv_ryan', verdict: 'b', time: '11:01:00' },
    { card: 'p03', reviewer: 'rv_ryan', verdict: 'a', time: '11:02:00' },

    { card: 'p01', reviewer: 'rv_ana', verdict: 'a', time: '11:04:00' },
    { card: 'p02', reviewer: 'rv_ana', verdict: 'skip', time: '11:05:00' },
    { card: 'p03', reviewer: 'rv_ana', verdict: 'b', note: 'B reads as the narrator', time: '11:06:00' },

    { card: 'p01', reviewer: 'rv_bo', verdict: 'b', time: '11:10:00' },
  ];

  return { queue, cards, judgments: judgments(specs, cardIds), reviewers };
}
