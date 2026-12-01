import { analyzeStorage, type ContentStructure, type StorageAnalysis, type StorageStats } from './stats';

export type Level = 'ignore' | 'flag' | 'wipe';

export type DamageReport = {
  level: Level;
  /** Share of the before-text that is gone: max(0, before - after) / before. */
  textRemovedRatio: number;
  /**
   * Per-element decreases only; additions never show up here. `tables` counts only missing tables whose
   * words are mostly gone, or that had none (tableLoss), so a table turned into a list is not in it.
   * `headings` counts headings that are gone, title or section body, and at most the drop in their number
   * (headingLoss): a heading renamed, or turned into bold text over its intact section, is not in it.
   */
  lost: Omit<StorageStats, 'textChars'>;
  /** Up to 200 chars of the largest block that was present before and is missing after. */
  excerpt: string;
  /**
   * Titles of the lost headings (headingLoss), in document order, those whose section body is gone first:
   * at most 5, each cut to 80 chars. Page content, like the excerpt. Absent on incidents recorded before it
   * existed.
   */
  removedHeadings?: string[];
  /**
   * Set when the edit would be a wipe but left a short note (STUB_MIN_CHARS to STUB_MAX_CHARS visible
   * characters): scored `flag` instead, never restored automatically, and always commented on.
   */
  stub?: true;
  /**
   * Set when the edit would be a wipe but put in a macro that shows content kept elsewhere (an include, a
   * Jira list, the child pages): scored `flag` instead, since the page may have moved, and always
   * commented on.
   */
  elsewhere?: true;
};

/** A wipe, or a wipe lowered to a flag by the short-note rule or the content-from-elsewhere exemption. */
export const wipeShaped = (r: Pick<DamageReport, 'level' | 'stub' | 'elsewhere'>): boolean =>
  r.level === 'wipe' || r.stub === true || r.elsewhere === true;

type Sensitivity = 'normal' | 'strict';

// Tuned against the fixtures in test/fixtures and the demo pages (scripts/demo-pages.json). Strict flags
// earlier on every axis.
/** Below this much text a page is a stub: emptying it is no wipe, and its text ratio is noise. */
const WIPE_MIN_BEFORE_CHARS = 40;
/** Removing this share of the text, with little content-bearing structure left, is a wipe. */
const WIPE_RATIO = 0.9;
/**
 * A wipe keeps at most this share of the before-version's content-bearing structure (images, tables and
 * macros with content, src/score/stats.ts): one leftover element does not save a page that had many.
 */
const WIPE_RETAINED_STRUCTURE = 0.1;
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
 * Whole sections deleted: at least `headings` lost headings (headingLoss: the heading gone with its title,
 * or its title left as text over a deleted body; a rename or a demotion over an intact body is no loss)
 * with at least `textRatio` of the text. Two sections with a quarter of the text is a real loss at both
 * levels; one with 35% at normal; strict also catches one 15% section.
 */
const SECTION_LOSS: Record<Sensitivity, ReadonlyArray<{ headings: number; textRatio: number }>> = {
  normal: [
    { headings: 2, textRatio: 0.25 },
    // One section holding a third of the page is too much to lose quietly, even at normal.
    { headings: 1, textRatio: 0.35 },
  ],
  strict: [
    { headings: 2, textRatio: 0.25 },
    { headings: 1, textRatio: 0.15 },
  ],
};
const EXCERPT_MAX = 200;
/**
 * A wipe that leaves this much visible text, no more, reads as a short note ("Moved to <link>", "Retired,
 * ask the payments team"), so it is flagged for a person, never restored automatically. Below the minimum
 * it says nothing a person could act on, so a stray letter cannot shield a wipe.
 */
const STUB_MIN_CHARS = 5;
const STUB_MAX_CHARS = 300;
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

/** A section's body is gone when this share of its words (in characters) is missing from the after-version. */
const SECTION_BODY_LOST_RATIO = 0.5;

/** A heading title for matching: lower case, without leading or trailing punctuation, as words() does. */
function titleKey(title: string): string {
  const lower = title.toLowerCase();
  const key = lower.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  return key === '' ? lower : key;
}

function tallyWords(blocks: string[][]): Map<string, number> {
  const out = new Map<string, number>();
  for (const block of blocks) for (const w of block) out.set(w, (out.get(w) ?? 0) + 1);
  return out;
}

/**
 * For each heading of the before-version: whether its section's own body (to the next heading) is gone,
 * that is at least SECTION_BODY_LOST_RATIO of its words, in characters, are missing from the after-version.
 * The words a whole page is missing are shared out over every place the word was, so a common word kept
 * elsewhere does not make a deleted body look kept, nor a kept body look deleted, whatever the order. A
 * section with no words of its own (a heading followed by subheadings) is never gone this way. Linear.
 */
function sectionBodiesGone(a: StorageAnalysis, b: StorageAnalysis): boolean[] {
  const beforeWords = a.blocks.map(words);
  const before = tallyWords(beforeWords);
  const after = tallyWords(b.blocks.map(words));
  return a.headingBodies.map(([start, end]) => {
    let all = 0;
    let gone = 0;
    for (let i = start; i < end; i++) {
      for (const w of beforeWords[i]) {
        const n = before.get(w) ?? 1;
        all += w.length;
        gone += (w.length * decrease(n, after.get(w) ?? 0)) / n;
      }
    }
    return all > 0 && gone >= all * SECTION_BODY_LOST_RATIO;
  });
}

/**
 * Headings lost by the edit, and the titles to name. A heading is gone when its title is gone, or when it
 * is no longer a heading (its title kept as text, bold say) and its section's own body is gone
 * (sectionBodiesGone). A title is kept while it is on the page as a heading at any level or as a visible
 * block of its own, matched by titleKey; text inside ac:adf-attribute or ac:placeholder does not count,
 * and neither does the text inside a longer block. Counted by occurrence: of the headings with one title,
 * as many titles are gone as there are both fewer headings and fewer blocks with that title, so a
 * paragraph that was already there cannot stand in for a deleted heading. Of several headings with one
 * title, the gone titles are matched to the sections whose bodies are gone first (a deleted section loses
 * both) and the headings still there to the sections that are intact first. Lost headings are the drop in
 * the number of headings, at most the gone ones: a heading renamed keeps the count, one turned into bold
 * text over its intact section keeps its title, and neither is lost. The names are gone titles, those
 * whose section body is gone first, then the rest, no more than the lost headings, in page order. Headings
 * with no text hold nothing to lose and never count. Linear: one tally per side.
 */
function headingLoss(a: StorageAnalysis, b: StorageAnalysis): { lost: number; names: string[] } {
  const drop = decrease(a.headings.length, b.headings.length);
  if (drop === 0) return { lost: 0, names: [] };
  const tally = (into: Map<string, number>, texts: string[]): Map<string, number> => {
    for (const t of texts) {
      const k = titleKey(t);
      into.set(k, (into.get(k) ?? 0) + 1);
    }
    return into;
  };
  const headingsAfter = tally(new Map(), b.headings);
  const shownBefore = tally(tally(new Map(), a.headings), a.bodyBlocks);
  const shownAfter = tally(tally(new Map(), b.headings), b.bodyBlocks);
  // Only worked out when it decides something: a whole page deleted needs no word counts.
  let bodies: boolean[] | undefined;
  const bodyGone = (i: number): boolean => (bodies ??= sectionBodiesGone(a, b))[i];

  const byTitle = new Map<string, number[]>();
  a.headings.forEach((h, i) => {
    const k = titleKey(h);
    const list = byTitle.get(k);
    if (list) list.push(i);
    else byTitle.set(k, [i]);
  });
  const gone: number[] = [];
  for (const [k, places] of byTitle) {
    const asHeading = Math.min(places.length, headingsAfter.get(k) ?? 0);
    const titleGone = Math.min(places.length - asHeading, decrease(shownBefore.get(k) ?? 0, shownAfter.get(k) ?? 0));
    if (titleGone === places.length) {
      gone.push(...places);
      continue;
    }
    if (asHeading + titleGone === places.length && titleGone === 0) continue;
    // Sections whose body is gone first, then the intact ones.
    const ordered = [...places.filter((i) => bodyGone(i)), ...places.filter((i) => !bodyGone(i))];
    // Gone titles take the front; headings still there take the back; the rest are kept as text.
    for (const i of ordered.slice(0, titleGone)) gone.push(i);
    for (const i of ordered.slice(titleGone, ordered.length - asHeading)) if (bodyGone(i)) gone.push(i);
  }
  const lost = Math.min(drop, gone.length);
  gone.sort((x, y) => x - y);
  const named =
    gone.length === lost
      ? gone
      : [...gone.filter((i) => bodyGone(i)), ...gone.filter((i) => !bodyGone(i))].slice(0, lost).sort((x, y) => x - y);
  return { lost, names: named.map((i) => a.headings[i]) };
}

/** Words of a block for matching: lower case, without leading or trailing punctuation. */
function words(block: string): string[] {
  const out: string[] = [];
  for (const raw of block.toLowerCase().split(' ')) {
    const w = raw.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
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

/** How many items of `after` have a counterpart in `before` (multiset match). */
function kept(before: string[], after: string[]): number {
  return after.length - removed(after, before).length;
}

/**
 * How many tables of `after` are a table of `before` that survived. Tables are told apart by their
 * identifying cells: text that sits in exactly one before-table (a cell shared by several, such as "N/A",
 * identifies none). A before-table survives in an after-table when at least half of its identifying
 * cells are there and at least one of them is not a header cell (a th, or the first row of a table with
 * more rows), so a reused header row alone keeps nothing. A table with no text survives as a table with
 * no text and the same images. Each before-table is matched once. Linear in the size of both: one index,
 * one pass per after-table.
 */
function keptTables(before: ContentStructure['tables'], after: ContentStructure['tables']): number {
  if (after.length === 0) return 0;
  // How many before-tables hold each cell text, and which one holds an identifying cell.
  const holders = new Map<string, number>();
  for (const t of before) for (const blk of new Set(t.blocks)) holders.set(blk, (holders.get(blk) ?? 0) + 1);
  const owner = new Map<string, number>();
  // Identifying cells of a table that are header cells only (a text also in a data cell is data).
  const headerOnly = new Map<string, boolean>();
  const identifying: number[] = before.map(() => 0);
  // Tables with no text, by their images, so each finds its match in one lookup.
  const textless = new Map<string, number[]>();
  before.forEach((t, i) => {
    if (t.blocks.length === 0) {
      const key = t.images.join('\n');
      const list = textless.get(key);
      if (list) list.push(i);
      else textless.set(key, [i]);
      return;
    }
    t.blocks.forEach((blk, k) => {
      if (holders.get(blk) !== 1) return;
      if (!owner.has(blk)) {
        owner.set(blk, i);
        identifying[i]++;
      }
      headerOnly.set(blk, (headerOnly.get(blk) ?? true) && t.header[k]);
    });
  });

  const used = new Set<number>();
  let count = 0;
  for (const t of after) {
    if (t.blocks.length === 0) {
      const next = textless.get(t.images.join('\n'))?.shift();
      if (next !== undefined) count++;
      continue;
    }
    const hits = new Map<number, { all: number; data: number }>();
    for (const blk of new Set(t.blocks)) {
      const i = owner.get(blk);
      if (i === undefined || used.has(i)) continue;
      const h = hits.get(i) ?? { all: 0, data: 0 };
      h.all++;
      if (!headerOnly.get(blk)) h.data++;
      hits.set(i, h);
    }
    let match: number | undefined;
    for (const [i, h] of hits) {
      if (h.data > 0 && 2 * h.all >= identifying[i] && (match === undefined || i < match)) match = i;
    }
    if (match !== undefined) {
      used.add(match);
      count++;
    }
  }
  return count;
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

  // What a reader sees: settings inside ac:adf-attribute (a panel's type, say) are not text, so adding
  // them cannot hide a wipe or make a short note.
  const visibleBefore = a.stats.textChars - a.attributeChars;
  const visibleAfter = b.stats.textChars - b.attributeChars;
  // The ratio only sees this page. Moving half a page to a child page, or replacing a
  // large table with a macro, therefore flags by design: the scorer cannot see the other
  // page, and a restore is cheap and undoable.
  const textRemovedRatio = visibleBefore === 0 ? 0 : decrease(visibleBefore, visibleAfter) / visibleBefore;
  const lostTables = tableLoss(a, b);
  const headings = headingLoss(a, b);
  const lost = {
    images: decrease(a.stats.images, b.stats.images),
    tables: lostTables,
    macros: decrease(a.stats.macros, b.stats.macros),
    headings: headings.lost,
    links: decrease(a.stats.links, b.stats.links),
  };
  const structuralLost = Math.floor(
    lost.images + lost.tables + lost.macros + lost.headings + lost.links * LINK_LOSS_WEIGHT,
  );

  const ca = a.content;
  const cb = b.content;
  const structureBefore = ca.images.length + ca.tables.length + ca.macros.length;
  const structureAfter = cb.images.length + cb.tables.length + cb.macros.length;
  // Matched, not counted: only the same image, table or macro still there is kept. Computed on the wipe
  // path only, where the after-version is small.
  const retained = () => kept(ca.images, cb.images) + keptTables(ca.tables, cb.tables) + kept(ca.macros, cb.macros);
  // A named macro that shows content kept elsewhere and was not on the page before (an include, a Jira
  // list): the page may have moved there, so it lowers a wipe to a flag, marked. A new panel's text is page text.
  const addedFromElsewhere = removed(cb.fromElsewhere, ca.fromElsewhere).length > 0;
  // Nothing left that carries content, after a page that had text or structure. Here a body-less macro
  // counts only when the page had one of that name: a diagram edited in place is still the diagram, but a
  // new macro of another name proves nothing about what is left.
  const keptBodyless = kept(ca.bodyless, cb.bodyless);
  const emptiedAfter =
    visibleAfter === 0 && structureAfter - cb.bodyless.length + keptBodyless === 0;
  // Headings and links alone do not count: emptying a "<h2>TBD</h2>" stub is not a wipe.
  const hadContent = visibleBefore >= WIPE_MIN_BEFORE_CHARS || structureBefore > 0;
  // Below the same 40-char floor a text ratio is noise: a stub that shrinks is not a risky edit.
  const substantialText = visibleBefore >= WIPE_MIN_BEFORE_CHARS;
  const lostAllImages = a.stats.images >= LOST_ALL_IMAGES_MIN && b.stats.images === 0;
  const lostAllTables = a.stats.tables > 0 && lostTables === a.stats.tables;
  const sectionsLost = SECTION_LOSS[sensitivity].some(
    (r) => lost.headings >= r.headings && textRemovedRatio >= r.textRatio,
  );
  const lostCode = cb.codeBlocks < ca.codeBlocks;

  const wipeLike =
    hadContent &&
    (emptiedAfter ||
      (substantialText &&
        textRemovedRatio >= WIPE_RATIO &&
        retained() <= WIPE_RETAINED_STRUCTURE * structureBefore));
  // A short note left in place of the page: a person may well mean it, so it is flagged, not restored.
  const stub = wipeLike && visibleAfter >= STUB_MIN_CHARS && visibleAfter <= STUB_MAX_CHARS;
  const elsewhere = wipeLike && addedFromElsewhere;

  let level: Level = 'ignore';
  if (wipeLike) {
    level = stub || elsewhere ? 'flag' : 'wipe';
  } else if (
    lostCode ||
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
    removedHeadings: headings.names.slice(0, REMOVED_HEADINGS_MAX).map((h) => h.slice(0, HEADING_MAX)),
    ...(stub ? { stub: true as const } : {}),
    ...(elsewhere ? { elsewhere: true as const } : {}),
  };
}
