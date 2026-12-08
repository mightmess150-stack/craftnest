/**
 * What the guide review drawer reads out of the API's answers, kept apart from
 * the drawer so the queue can use the words without loading it and a test can
 * run the rules. Every reader here treats the payload as possibly old: the
 * queue and the review route gain fields over time, and a missing one is a
 * quiet default, never a crash.
 */

/** The decisions a reviewer can make, as the API names them, with the words staff read. */
export const DECISIONS = {
  approved: { label: 'Published', status: 'approved' },
  changes_requested: { label: 'Changes requested', status: 'changes_requested' },
  rejected: { label: 'Rejected', status: 'rejected' },
};

/** Props for a `StatusPill` showing a review's decision. */
export function decisionPill(decision) {
  const known = DECISIONS[decision];
  if (known) return { status: known.status, label: known.label };
  return decision ? { status: decision } : null;
}

/**
 * Props for a `StatusPill` showing where a proposal stands: pending, or sent
 * back with notes, or not accepted. A status this build does not know shows
 * as its own word.
 */
export function proposalPill(status) {
  if (status === 'changes_requested') return { status: 'changes_requested', label: 'Changes requested' };
  if (status === 'rejected') return { status: 'rejected', label: 'Rejected' };
  return { status };
}

/** The shortest note the API takes for a request for changes or a rejection, and the longest for any note. */
export const NOTE_MIN = 3;
export const NOTE_MAX = 1000;

/** Whether `text` is a note the API will take for a decision that needs one. */
export function noteIsValid(text) {
  return String(text || '').trim().length >= NOTE_MIN;
}

/** Unchanged lines kept on each side of a change; a longer run folds. */
export const DIFF_CONTEXT = 3;
/** A run is folded only when it hides at least this many lines, so a fold never costs more space than the lines. */
export const DIFF_FOLD_MIN = 4;

const OPS = new Set(['equal', 'insert', 'delete']);

/**
 * Cleans the API's `body_diff` into `[{ op, text }]`: a line with an op this
 * build does not know is shown as unchanged, and a missing text is empty.
 */
export function diffLines(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.filter((l) => l && typeof l === 'object').map((l) => ({ op: OPS.has(l.op) ? l.op : 'equal', text: typeof l.text === 'string' ? l.text : String(l.text ?? '') }));
}

/**
 * Cuts a line diff into what the drawer draws: `{ type: 'lines', lines }` for
 * changes with their context, and `{ type: 'fold', id, lines }` for a long run
 * of unchanged lines, which the reviewer opens with "Show N unchanged lines".
 * `changed` says whether any line was added or removed. Nothing folds when
 * nothing changed, so the caller can say so instead.
 */
export function foldDiff(raw, { context = DIFF_CONTEXT, minFold = DIFF_FOLD_MIN } = {}) {
  const lines = diffLines(raw);
  const inserts = lines.filter((l) => l.op === 'insert').length;
  const deletes = lines.filter((l) => l.op === 'delete').length;
  const changed = inserts + deletes > 0;
  if (!changed) return { segments: [], changed, inserts, deletes };
  const segments = [];
  let i = 0;
  let fold = 0;
  const push = (type, part, id) => { if (part.length) segments.push(type === 'fold' ? { type, id, lines: part } : { type, lines: part }); };
  while (i < lines.length) {
    let j = i;
    while (j < lines.length && (lines[j].op === 'equal') === (lines[i].op === 'equal')) j += 1;
    const run = lines.slice(i, j);
    if (lines[i].op !== 'equal') {
      push('lines', run);
    } else {
      const head = i === 0 ? 0 : context;
      const tail = j === lines.length ? 0 : context;
      const hidden = run.length - head - tail;
      if (hidden >= minFold) {
        push('lines', run.slice(0, head));
        push('fold', run.slice(head, run.length - tail), `fold-${fold += 1}`);
        push('lines', run.slice(run.length - tail));
      } else {
        push('lines', run);
      }
    }
    i = j;
  }
  // Neighbouring line groups read as one block.
  const merged = [];
  for (const seg of segments) {
    const last = merged[merged.length - 1];
    if (last && last.type === 'lines' && seg.type === 'lines') last.lines = last.lines.concat(seg.lines);
    else merged.push(seg);
  }
  return { segments: merged, changed, inserts, deletes };
}

/** The editor's names for the fields `field_diff` reports. */
const FIELD_LABELS = {
  title: 'Title',
  slug: 'Address',
  summary: 'Summary',
  body_markdown: 'Guide text',
  category: 'Category',
  tags: 'Tags',
  difficulty: 'Level',
  game_slug: 'Game',
  cover_data_uri: 'Cover',
  cover: 'Cover',
  seo_title: 'Search title',
  seo_description: 'Search description',
};

export function fieldLabel(field) {
  const key = String(field || '');
  return FIELD_LABELS[key] || key.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
}

export const isCoverField = (field) => field === 'cover_data_uri' || field === 'cover';

/** A value from `field_diff` as text: a list joins with commas, nothing is a dash. */
export function fieldValue(value) {
  if (Array.isArray(value)) return value.length ? value.join(', ') : '\u2014';
  if (value == null || value === '') return '\u2014';
  return String(value);
}

/**
 * The field changes the Changes tab lists. The guide text has its own line
 * diff under them, so it is left out here.
 */
export function fieldChanges(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.filter((d) => d && typeof d === 'object' && d.field && d.field !== 'body_markdown');
}

/** Only pictures the page can draw: a stored image path, a data URI of an image or an https address. */
export function safeCover(src) {
  const text = String(src || '').trim();
  return /^(data:image\/|https:\/\/|\/media\/|\/assets\/)/.test(text) ? text : '';
}

/** A reviewer's name from the API's `reviewer`, which may be a name, an email or an object holding either. */
export function reviewerName(reviewer) {
  if (!reviewer) return 'A moderator';
  if (typeof reviewer === 'string') return reviewer;
  return reviewer.name || reviewer.display_name || reviewer.email || 'A moderator';
}

/** The words for the author in a confirm: a pen name, an email, or "the author". */
export function authorName(article) {
  return article?.author_display_name || article?.author_email || 'the author';
}
