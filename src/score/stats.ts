import { decodeEntities, INLINE, INVISIBLE, isHeading, NON_CONTENT, tokens } from '../storage/tokens';

export type StorageStats = {
  textChars: number;
  images: number;
  tables: number;
  macros: number;
  headings: number;
  links: number;
};

export type StorageAnalysis = {
  stats: StorageStats;
  /** Normalised text of each block (paragraph, list item, table cell, heading, code body), in document order. */
  blocks: string[];
  /** Normalised text of each h1-h6 that has text, in document order. */
  headings: string[];
  /**
   * For each table, in the order the tables open: the indices in `blocks` of the text inside it. A block
   * in a nested table belongs to the outer table too. Lets the scorer tell a deleted table from one whose
   * text moved (into a list, say).
   */
  tableBlocks: number[][];
  /**
   * Links that lead somewhere else: an `a` to a web URL or path, or an `ac:link` to a page, blog post,
   * URL, space or other content. Anchors, mailto:/tel: and other schemes (in an href or a ri:url), people and
   * attachments do not count.
   */
  outboundLinks: number;
};

// Macros that only decorate or navigate the page (a table of contents, an anchor, a status lozenge).
// They are neither content nor structure: a page left with only these is empty, and removing them is
// no loss. Emoticons (ac:emoticon) are never counted anywhere, so they need no entry.
const DECORATIVE_MACROS = new Set(['toc', 'anchor', 'status']);

// Targets of an ac:link that lead to other content. ri:user (a mention) and ri:attachment do not.
const OUTBOUND_TARGETS = new Set(['ri:page', 'ri:blog-post', 'ri:url', 'ri:space', 'ri:content-entity']);

/**
 * Whether an href leads to another page or site: a web URL or a path. Not a same-page anchor, and not
 * mailto:, tel: or any other scheme, which point at a person or a program rather than where content moved.
 */
function leadsElsewhere(href: string | undefined): boolean {
  const h = decodeEntities(href ?? '').trim().toLowerCase();
  if (h === '' || h.startsWith('#')) return false;
  const scheme = /^([a-z][a-z0-9+.-]*):/.exec(h)?.[1];
  return scheme === undefined || scheme === 'http' || scheme === 'https';
}

/** Value of attribute `name` in the text of one start tag, entities left as they are; undefined if absent. */
function attribute(tag: string, name: string): string | undefined {
  const re = new RegExp(`\\s${name.replace(/[.:-]/g, '\\$&')}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const m = re.exec(tag);
  return m ? (m[1] ?? m[2]) : undefined;
}

/**
 * Single linear scan over Confluence storage format (XHTML with ac:/ri: namespaces), on the shared lexer
 * (src/storage/tokens.ts). Unknown or malformed markup is skipped, never thrown on.
 *
 * Text counted: everything between tags, CDATA sections included (so code macro
 * bodies count), entities decoded, whitespace and zero-width characters ignored. Text inside ac:parameter and
 * task bookkeeping elements is not content and is skipped. Comments are skipped.
 */
export function analyzeStorage(storage: string): StorageAnalysis {
  const stats: StorageStats = { textChars: 0, images: 0, tables: 0, macros: 0, headings: 0, links: 0 };
  const blocks: string[] = [];
  const headings: string[] = [];
  const tableBlocks: number[][] = [];
  // Indices in `tableBlocks` of the tables open at this point, outermost first.
  const openTables: number[] = [];
  let outboundLinks = 0;
  // Index in `blocks` where the open heading's text starts, or -1 outside a heading.
  let headingStart = -1;
  // Inside an ac:link whose target has not been seen yet.
  let linkTargetPending = false;
  let current = '';
  let skipDepth = 0;
  // Text seen while inside a skipped element. Normally discarded; if the element is
  // never closed, it is restored at end of input so malformed markup cannot hide text.
  let skipped = '';

  const flush = (): void => {
    if (current === '') return;
    const block = current.replace(INVISIBLE, '').replace(/\s+/g, ' ').trim();
    current = '';
    if (block === '') return;
    for (const t of openTables) tableBlocks[t].push(blocks.length);
    blocks.push(block);
    stats.textChars += block.replace(/ /g, '').length;
  };

  const addText = (raw: string): void => {
    if (raw === '') return;
    const text = raw.includes('&') ? decodeEntities(raw) : raw;
    if (skipDepth > 0) skipped += text;
    else current += text;
  };

  for (const t of tokens(storage)) {
    if (t.kind === 'text' || t.kind === 'stray') {
      // A stray '<' ("a < b") or a tag cut off at the end of input is kept as text, so nothing is lost.
      addText(storage.slice(t.start, t.end));
      continue;
    }
    if (t.kind === 'cdata') {
      // CDATA is literal: no entity decoding. An unclosed section runs to the end of input.
      const body = storage.slice(t.bodyStart, t.bodyEnd);
      if (skipDepth > 0) skipped += body;
      else current += body;
      continue;
    }
    if (t.kind !== 'tag') continue; // comments and declarations; an unclosed one skips only its opener

    const { name, closing, selfClosing } = t;
    if (!INLINE.has(name)) flush();

    if (closing) {
      if (NON_CONTENT.has(name) && skipDepth > 0) skipDepth--;
      if (name === 'ac:link') linkTargetPending = false;
      if (name === 'table') openTables.pop();
      if (isHeading(name) && headingStart !== -1) {
        const title = blocks.slice(headingStart).join(' ');
        if (title !== '') headings.push(title);
        headingStart = -1;
      }
      continue;
    }
    if (NON_CONTENT.has(name) && !selfClosing) skipDepth++;
    const tag = storage.slice(t.nameEnd, t.end - 1);

    switch (name) {
      case 'ac:image': stats.images++; break;
      case 'table':
        stats.tables++;
        tableBlocks.push([]);
        if (!selfClosing) openTables.push(tableBlocks.length - 1);
        break;
      case 'ac:structured-macro':
        if (!DECORATIVE_MACROS.has((attribute(tag, 'ac:name') ?? '').trim().toLowerCase())) stats.macros++;
        break;
      case 'a': {
        stats.links++;
        if (leadsElsewhere(attribute(tag, 'href'))) outboundLinks++;
        break;
      }
      case 'ac:link':
        stats.links++;
        linkTargetPending = !selfClosing;
        break;
      default:
        if (isHeading(name)) {
          stats.headings++;
          if (!selfClosing) headingStart = blocks.length;
        } else if (linkTargetPending && OUTBOUND_TARGETS.has(name)) {
          // A ri:url is an href by another name: mailto:, tel: and anchors lead nowhere else.
          if (name !== 'ri:url' || leadsElsewhere(attribute(tag, 'ri:value'))) outboundLinks++;
          linkTargetPending = false;
        }
    }
  }
  flush();
  if (skipDepth > 0) {
    // An ac:parameter (or similar) was never closed: its suppressed text is page content after all.
    skipDepth = 0;
    current = skipped;
    flush();
  }
  return { stats, blocks, headings, tableBlocks, outboundLinks };
}

export const storageStats = (storage: string): StorageStats => analyzeStorage(storage).stats;
