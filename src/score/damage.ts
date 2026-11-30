import { analyzeStorage, type StorageStats } from './stats';

export type Level = 'ignore' | 'flag' | 'wipe';

export type DamageReport = {
  level: Level;
  /** Share of the before-text that is gone: max(0, before - after) / before. */
  textRemovedRatio: number;
  /** Per-element decreases only; additions never show up here. */
  lost: Omit<StorageStats, 'textChars'>;
  /** Up to 200 chars of the largest block that was present before and is missing after. */
  excerpt: string;
  /**
   * Titles of headings present before and missing after, in document order: at most 5, each cut to 80
   * chars. Page content, like the excerpt. Absent on incidents recorded before it existed.
   */
  removedHeadings?: string[];
};

type Sensitivity = 'normal' | 'strict';

// Tuned against the fixtures in test/fixtures. Strict flags earlier on both axes.
const WIPE_MIN_BEFORE_CHARS = 40;
const WIPE_RATIO = 0.9;
const STRUCTURE_LOSS_WITH_TEXT_RATIO = 0.25;
const FLAG_RATIO: Record<Sensitivity, number> = { normal: 0.5, strict: 0.3 };
const FLAG_STRUCTURAL_LOSSES: Record<Sensitivity, number> = { normal: 3, strict: 2 };
const EXCERPT_MAX = 200;
/**
 * An after-version with this much visible text, no more, that links elsewhere reads as a move or retirement
 * stub ("Moved to <link>"), never a wipe. Below the minimum it says nothing a person could act on, so an
 * empty or one-letter link cannot shield a wipe.
 */
const MOVE_STUB_MIN_CHARS = 5;
const MOVE_STUB_MAX_CHARS = 300;
const REMOVED_HEADINGS_MAX = 5;
const HEADING_MAX = 80;

const decrease = (before: number, after: number): number => Math.max(0, before - after);

/** Items of `before` with no remaining counterpart in `after`, in order (multiset match, so moves are free). */
function removed(before: string[], after: string[]): string[] {
  const remaining = new Map<string, number>();
  for (const item of after) remaining.set(item, (remaining.get(item) ?? 0) + 1);
  const out: string[] = [];
  for (const item of before) {
    const count = remaining.get(item);
    if (count) remaining.set(item, count - 1);
    else out.push(item);
  }
  return out;
}

/** Largest block of `before` that has no remaining counterpart in `after`. */
function largestRemovedBlock(before: string[], after: string[]): string {
  let largest = '';
  for (const block of removed(before, after)) if (block.length > largest.length) largest = block;
  return largest.slice(0, EXCERPT_MAX);
}

export function scoreEdit(before: string, after: string, sensitivity: Sensitivity): DamageReport {
  const a = analyzeStorage(before);
  const b = analyzeStorage(after);

  // The ratio only sees this page. Moving half a page to a child page, or replacing a
  // large table with a macro, therefore flags by design: the scorer cannot see the other
  // page, and a restore is cheap and undoable.
  const textRemovedRatio =
    a.stats.textChars === 0 ? 0 : decrease(a.stats.textChars, b.stats.textChars) / a.stats.textChars;
  const lost = {
    images: decrease(a.stats.images, b.stats.images),
    tables: decrease(a.stats.tables, b.stats.tables),
    macros: decrease(a.stats.macros, b.stats.macros),
    headings: decrease(a.stats.headings, b.stats.headings),
    links: decrease(a.stats.links, b.stats.links),
  };
  const structuralLost = lost.images + lost.tables + lost.macros + lost.headings + lost.links;

  // Nothing left at all (no text, image, table or macro) after a page that had text or structure.
  const emptiedAfter =
    b.stats.textChars === 0 && b.stats.images === 0 && b.stats.tables === 0 && b.stats.macros === 0;
  // Headings and links alone do not count: emptying a "<h2>TBD</h2>" stub is not a wipe.
  const hadContent =
    a.stats.textChars >= WIPE_MIN_BEFORE_CHARS || a.stats.images + a.stats.tables + a.stats.macros > 0;
  // Below the same 40-char floor a text ratio is noise: a stub that shrinks is not a risky edit.
  const substantialText = a.stats.textChars >= WIPE_MIN_BEFORE_CHARS;
  const lostAllImages = a.stats.images > 0 && b.stats.images === 0;
  const lostAllTables = a.stats.tables > 0 && b.stats.tables === 0;

  // "Moved to <link>" or "Retired, see <link>": a person may well mean it, so it is flagged for review
  // but never restored automatically.
  const moveStub =
    b.outboundLinks > 0 && b.stats.textChars >= MOVE_STUB_MIN_CHARS && b.stats.textChars <= MOVE_STUB_MAX_CHARS;

  let level: Level = 'ignore';
  if (
    (emptiedAfter && hadContent) ||
    (a.stats.textChars >= WIPE_MIN_BEFORE_CHARS &&
      textRemovedRatio >= WIPE_RATIO &&
      b.stats.images === 0 &&
      b.stats.tables === 0 &&
      // Replacing a page with an include or excerpt-include macro is a normal edit; it can still flag.
      b.stats.macros === 0)
  ) {
    level = moveStub ? 'flag' : 'wipe';
  } else if (
    lostAllImages ||
    lostAllTables ||
    (substantialText && textRemovedRatio >= FLAG_RATIO[sensitivity]) ||
    (substantialText && lost.images + lost.tables > 0 && textRemovedRatio >= STRUCTURE_LOSS_WITH_TEXT_RATIO) ||
    structuralLost >= FLAG_STRUCTURAL_LOSSES[sensitivity]
  ) {
    level = 'flag';
  }

  return {
    level,
    textRemovedRatio,
    lost,
    excerpt: largestRemovedBlock(a.blocks, b.blocks),
    removedHeadings: removed(a.headings, b.headings)
      .slice(0, REMOVED_HEADINGS_MAX)
      .map((h) => h.slice(0, HEADING_MAX)),
  };
}
