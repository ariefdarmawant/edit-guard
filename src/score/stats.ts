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

// Elements whose text flows into the surrounding block. Every other tag (p, li,
// td, h1-h6, macro wrappers, bodies, ...) ends the current block.
const INLINE = new Set([
  'a', 'abbr', 'b', 'big', 'cite', 'code', 'del', 'em', 'i', 'ins', 'kbd', 'mark', 'q', 's',
  'small', 'span', 'strike', 'strong', 'sub', 'sup', 'time', 'u', 'ac:link', 'ac:link-body',
  'ac:plain-text-link-body', 'ac:inline-comment-marker', 'ac:emoticon',
]);

// Elements whose text is configuration or bookkeeping, not page content.
const NON_CONTENT = new Set(['ac:parameter', 'ac:task-id', 'ac:task-uuid', 'ac:task-status']);

// Macros that only decorate or navigate the page (a table of contents, an anchor, a status lozenge).
// They are neither content nor structure: a page left with only these is empty, and removing them is
// no loss. Emoticons (ac:emoticon) are never counted anywhere, so they need no entry.
const DECORATIVE_MACROS = new Set(['toc', 'anchor', 'status']);

// Targets of an ac:link that lead to other content. ri:user (a mention) and ri:attachment do not.
const OUTBOUND_TARGETS = new Set(['ri:page', 'ri:blog-post', 'ri:url', 'ri:space', 'ri:content-entity']);

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
};

const decodeEntities = (text: string): string =>
  text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z][a-z0-9]*);/gi, (match, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    }
    // Unknown named entities (&mdash;, &rsquo;, ...) are rendered as one character. The
    // bullet is only a stand-in for that one character: we do not ship an entity table,
    // and the exact glyph never matters because only the length is counted.
    return NAMED_ENTITIES[body.toLowerCase()] ?? '•';
  });

// Zero-width space, non-joiner and joiner, word joiner, and the byte-order mark: no visible text.
const INVISIBLE = /[\u200b-\u200d\u2060\ufeff]/g;

const isNameStart = (c: string): boolean => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');

const isHeading = (name: string): boolean =>
  name.length === 2 && name[0] === 'h' && name[1] >= '1' && name[1] <= '6';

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

/** Index of the '>' that closes the tag starting at `from`, skipping quoted attribute values; -1 if none. */
const findTagEnd = (s: string, from: number): number => {
  let quote = '';
  for (let i = from; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === quote) quote = '';
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === '>') {
      return i;
    }
  }
  return -1;
};

/**
 * Single linear scan over Confluence storage format (XHTML with ac:/ri: namespaces).
 * No DOM library: unknown or malformed markup is skipped, never thrown on.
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

  const n = storage.length;
  let i = 0;
  while (i < n) {
    const lt = storage.indexOf('<', i);
    if (lt === -1) {
      addText(storage.slice(i));
      break;
    }
    if (lt > i) addText(storage.slice(i, lt));

    if (storage.startsWith('<!--', lt)) {
      const end = storage.indexOf('-->', lt + 4);
      // Unterminated comment: skip only the opener and keep parsing, so nothing after it is lost.
      i = end === -1 ? lt + 4 : end + 3;
      continue;
    }
    if (storage.startsWith('<![CDATA[', lt)) {
      const end = storage.indexOf(']]>', lt + 9);
      // CDATA is literal: no entity decoding.
      // An unterminated section runs to the end of input and is kept as text.
      const body = storage.slice(lt + 9, end === -1 ? n : end);
      if (skipDepth > 0) skipped += body;
      else current += body;
      i = end === -1 ? n : end + 3;
      continue;
    }
    if (storage[lt + 1] === '!' || storage[lt + 1] === '?') {
      const end = storage.indexOf('>', lt + 2);
      i = end === -1 ? lt + 2 : end + 1; // unterminated declaration: skip the opener only
      continue;
    }

    const closing = storage[lt + 1] === '/';
    const nameStart = lt + (closing ? 2 : 1);
    if (!isNameStart(storage[nameStart] ?? '')) {
      // A lone '<' such as "a < b": literal text.
      addText('<');
      i = lt + 1;
      continue;
    }

    let end = findTagEnd(storage, nameStart);
    if (end === -1) end = storage.indexOf('>', nameStart); // unbalanced quote in an attribute
    if (end === -1) {
      // Truncated tag at end of input: keep the tail as text rather than dropping it.
      addText(storage.slice(lt));
      break;
    }
    let nameEnd = nameStart;
    while (nameEnd < end && !/[\s/>]/.test(storage[nameEnd])) nameEnd++;
    const name = storage.slice(nameStart, nameEnd).toLowerCase();
    const selfClosing = storage[end - 1] === '/';
    i = end + 1;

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
    const tag = storage.slice(nameEnd, end);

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
