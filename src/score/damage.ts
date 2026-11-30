import { analyzeStorage, type StorageAnalysis, type StorageStats } from './stats';

export type Level = 'ignore' | 'flag' | 'wipe';

export type DamageReport = {
  level: Level;
  /** Share of the before-text that is gone: max(0, before - after) / before. */
  textRemovedRatio: number;
  /**
   * Per-element decreases only; additions never show up here. `tables` counts only missing tables whose
   * words are mostly gone, or that had none (tableLoss), so a table turned into a list is not in it.
   */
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

// Tuned against the fixtures in test/fixtures and the demo pages (scripts/demo-pages.json). Strict flags
// earlier on every axis.
/** Below this much text a page is a stub: emptying it is no wipe, and its text ratio is noise. */
const WIPE_MIN_BEFORE_CHARS = 40;
/** Removing this share of the text with no image, table or macro left is a wipe, restored automatically. */
const WIPE_RATIO = 0.9;
/** A lost table or image is a real loss once this share of the text went with it. */
const STRUCTURE_LOSS_WITH_TEXT_RATIO = 0.25;
/** Removing this share of the text flags on its own, whatever else changed. */
const FLAG_RATIO: Record<Sensitivity, number> = { normal: 0.5, strict: 0.3 };
/** This many structural losses (images, tables, macros, headings, links at half weight) flag on their own. */
const FLAG_STRUCTURAL_LOSSES: Record<Sensitivity, number> = { normal: 3, strict: 2 };
/** Half a structural loss per link: pruning dead links is routine, and a link alone holds little content. */
const LINK_LOSS_WEIGHT = 0.5;
/** A missing table is lost only when this share of its words is gone: a table turned into a list keeps them. */
const TABLE_LOST_TEXT_RATIO = 0.5;
/** Losing every image flags only from this many: dropping a page's one screenshot is a routine edit. */
const LOST_ALL_IMAGES_MIN = 2;
/**
 * Whole sections deleted: at least `headings` headings gone with at least `textRatio` of the text. Two
 * sections with a quarter of the text is a real loss at both levels; strict also catches one 15% section.
 */
const SECTION_LOSS: Record<Sensitivity, ReadonlyArray<{ headings: number; textRatio: number }>> = {
  normal: [{ headings: 2, textRatio: 0.25 }],
  strict: [
    { headings: 2, textRatio: 0.25 },
    { headings: 1, textRatio: 0.15 },
  ],
};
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

/** Words of a block for matching: lower case, without leading or trailing punctuation. */
function words(block: string): string[] {
  const out: string[] = [];
  for (const raw of block.split(' ')) {
    const w = raw.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
    if (w !== '') out.push(w);
  }
  return out;
}

/**
 * How many of the before-version's tables are lost. Only a drop in the number of tables can lose one: a
 * kept table never counts, however its cells changed (text it lost still counts in the text ratio). When
 * the number drops by n, at most n tables are lost: first those with words of which at least
 * TABLE_LOST_TEXT_RATIO (in characters) is missing from the after-version, then, for what is left of n,
 * tables with no words at all (only symbols, images or macros), which cannot be told apart by their text.
 * A table whose words all survive (turned into a list, say) is not lost. The after-version's words are
 * matched once each, text outside tables first, so words the kept prose also uses cannot stand in for a
 * deleted table.
 */
function tableLoss(a: StorageAnalysis, b: StorageAnalysis): number {
  const dropped = decrease(a.stats.tables, b.stats.tables);
  if (dropped === 0) return 0;
  const pool = new Map<string, number>();
  for (const block of b.blocks) for (const w of words(block)) pool.set(w, (pool.get(w) ?? 0) + 1);
  const claim = (w: string): boolean => {
    const n = pool.get(w);
    if (!n) return false;
    pool.set(w, n - 1);
    return true;
  };
  const inTable = new Set<number>();
  for (const t of a.tableBlocks) for (const i of t) inTable.add(i);
  a.blocks.forEach((block, i) => {
    if (!inTable.has(i)) for (const w of words(block)) claim(w);
  });
  // Characters of each table block, and of those the after-version no longer has.
  const total = new Map<number, number>();
  const missing = new Map<number, number>();
  for (const i of [...inTable].sort((x, y) => x - y)) {
    let all = 0;
    let gone = 0;
    for (const w of words(a.blocks[i])) {
      all += w.length;
      if (!claim(w)) gone += w.length;
    }
    total.set(i, all);
    missing.set(i, gone);
  }
  let mostlyGone = 0;
  let wordless = 0;
  for (const t of a.tableBlocks) {
    const all = t.reduce((sum, i) => sum + (total.get(i) ?? 0), 0);
    if (all === 0) {
      wordless++;
      continue;
    }
    const gone = t.reduce((sum, i) => sum + (missing.get(i) ?? 0), 0);
    if (gone >= all * TABLE_LOST_TEXT_RATIO) mostlyGone++;
  }
  const withWords = Math.min(dropped, mostlyGone);
  return withWords + Math.min(dropped - withWords, wordless);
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
  const lostTables = tableLoss(a, b);
  const lost = {
    images: decrease(a.stats.images, b.stats.images),
    tables: lostTables,
    macros: decrease(a.stats.macros, b.stats.macros),
    headings: decrease(a.stats.headings, b.stats.headings),
    links: decrease(a.stats.links, b.stats.links),
  };
  const structuralLost = Math.floor(
    lost.images + lost.tables + lost.macros + lost.headings + lost.links * LINK_LOSS_WEIGHT,
  );

  // Nothing left at all (no text, image, table or macro) after a page that had text or structure.
  const emptiedAfter =
    b.stats.textChars === 0 && b.stats.images === 0 && b.stats.tables === 0 && b.stats.macros === 0;
  // Headings and links alone do not count: emptying a "<h2>TBD</h2>" stub is not a wipe.
  const hadContent =
    a.stats.textChars >= WIPE_MIN_BEFORE_CHARS || a.stats.images + a.stats.tables + a.stats.macros > 0;
  // Below the same 40-char floor a text ratio is noise: a stub that shrinks is not a risky edit.
  const substantialText = a.stats.textChars >= WIPE_MIN_BEFORE_CHARS;
  const lostAllImages = a.stats.images >= LOST_ALL_IMAGES_MIN && b.stats.images === 0;
  const lostAllTables = a.stats.tables > 0 && lostTables === a.stats.tables;
  const sectionsLost = SECTION_LOSS[sensitivity].some(
    (r) => lost.headings >= r.headings && textRemovedRatio >= r.textRatio,
  );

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
    (substantialText && sectionsLost) ||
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
