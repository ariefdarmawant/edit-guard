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
  /** The blocks a reader sees: `blocks` without those inside ac:adf-attribute (node settings). */
  visibleBlocks: string[];
  /** Normalised text of each h1-h6 that has text, in document order. */
  headings: string[];
  /**
   * For each entry of `headings`: the range [start, end) in `blocks` of the section's own body, from the
   * end of the heading to the next heading of any level (or the end of the page).
   */
  headingBodies: Array<[number, number]>;
  /** The visible blocks outside headings: text a reader sees as a paragraph, list item, cell or code body. */
  bodyBlocks: string[];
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
  /** What on the page carries content besides its text (see ContentStructure). */
  content: ContentStructure;
  /** Characters of `stats.textChars` inside ac:adf-attribute: node settings, not text a reader sees. */
  attributeChars: number;
};

/**
 * The page's content-bearing structure, which the wipe rule weighs (src/score/damage.ts), identified so an
 * item counts as kept only when the same one is still there: a new image, table or panel never stands in
 * for an old one. Every image counts (its file name or URL). A table counts when it holds text, an image
 * or a content-bearing macro (kept when most of its cells survive, see damage.ts). A macro counts when its
 * body holds any of those (signature: name, parameters and text), or when it has no body and has
 * parameters (signature: name and parameters), whatever its name: a draw.io diagram or an app's macro is
 * content. An empty panel, an empty code block, an empty table and a bare macro with no body and no
 * parameters do not count. Decorative macros never count.
 */
export type ContentStructure = {
  images: string[];
  /**
   * Each table's blocks (cell text, nested tables included), whether each is a header cell (a th, or in
   * the first row of a table with more than one row), and its images.
   */
  tables: Array<{ blocks: string[]; header: boolean[]; images: string[] }>;
  /** Signature of every content-bearing macro, nested ones included. */
  macros: string[];
  /** Names of the content-bearing macros among them that have no body (a diagram, a Jira list). */
  bodyless: string[];
  /** The FROM_ELSEWHERE_MACROS among them: they show content kept somewhere else (a page, a Jira project). */
  fromElsewhere: string[];
  /** Code and noformat macros whose body has text. */
  codeBlocks: number;
};

// Macros that only decorate or navigate the page (a table of contents, an anchor, a status lozenge).
// They are neither content nor structure: a page left with only these is empty, and removing them is
// no loss. Emoticons (ac:emoticon) are never counted anywhere, so they need no entry.
export const DECORATIVE_MACROS = new Set(['toc', 'anchor', 'status']);

/** Macros whose content is their body: without a body, or with an empty one, they show nothing. */
const BODY_MACROS = new Set([
  'info', 'note', 'warning', 'tip', 'panel', 'expand', 'code', 'noformat', 'section', 'column', 'excerpt', 'details',
]);
const CODE_MACROS = new Set(['code', 'noformat']);
/**
 * Body-less macros known to show content kept elsewhere: another page, a Jira project, a label, the page
 * tree. Replacing a page with one of them may be a move, so it can lower a wipe to a flag (marked
 * `elsewhere`). Any other body-less macro proves nothing about where the content went.
 */
const FROM_ELSEWHERE_MACROS = new Set([
  'include', 'excerpt-include', 'jira', 'children', 'pagetree', 'contentbylabel', 'recently-updated',
  'detailssummary', 'attachments', 'blog-posts',
]);
/** Those of them that show something with no parameters at all (lists of pages or files). */
const PARAMETERLESS_CONTENT_MACROS = new Set(['children', 'pagetree', 'recently-updated', 'attachments', 'blog-posts']);

/** A table or macro still open during the scan, with what has been seen inside it so far. */
type OpenStructure = {
  kind: 'table' | 'macro';
  /** Macro name, lower case. */
  name: string;
  /** Holds text, an image or a content-bearing macro. */
  filled: boolean;
  /** A macro with an ac:rich-text-body or ac:plain-text-body of its own. */
  hasBody: boolean;
  /** Raw markup of the macro's own parameters, for its signature. */
  params: string;
  /** Start of the macro's own ac:parameter being read, or -1. */
  paramStart: number;
  /** Index in `blocks` of the first block inside it. */
  blockStart: number;
  /** Index in `content.images` of the first image inside it. */
  imageStart: number;
  /** Tables: rows opened directly in it so far. */
  rows: number;
  /** Tables: indices in `blocks` of the cells in its first row, and of its th cells. */
  firstRowBlocks: Set<number>;
  thBlocks: Set<number>;
};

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
 * bodies count), entities decoded, whitespace and zero-width characters ignored. Text inside ac:parameter,
 * ac:placeholder and task bookkeeping elements is not content and is skipped. Comments are skipped.
 *
 * Malformed markup cannot hide content: when such an element is never closed, its opening tag is dropped
 * and the page read again, so its text and everything after it count as usual.
 */
export function analyzeStorage(storage: string): StorageAnalysis {
  const first = scan(storage);
  if (first.unclosed.length === 0) return first.analysis;
  let cut = '';
  let from = 0;
  for (const [start, end] of first.unclosed) {
    cut += storage.slice(from, start);
    from = end;
  }
  return scan(cut + storage.slice(from)).analysis;
}

function scan(storage: string): { analysis: StorageAnalysis; unclosed: Array<[number, number]> } {
  const stats: StorageStats = { textChars: 0, images: 0, tables: 0, macros: 0, headings: 0, links: 0 };
  const blocks: string[] = [];
  const visibleBlocks: string[] = [];
  const headings: string[] = [];
  const bodyBlocks: string[] = [];
  const headingBodies: Array<[number, number]> = [];
  // Index in `headingBodies` of the body still being read, or -1.
  let openBody = -1;
  const endBody = (): void => {
    if (openBody !== -1) headingBodies[openBody][1] = blocks.length;
    openBody = -1;
  };
  const tableBlocks: number[][] = [];
  // Indices in `tableBlocks` of the tables open at this point, outermost first.
  const openTables: number[] = [];
  let outboundLinks = 0;
  const content: ContentStructure = { images: [], tables: [], macros: [], bodyless: [], fromElsewhere: [], codeBlocks: 0 };
  // The table each open th belongs to, innermost last.
  const thOwners: Array<OpenStructure | undefined> = [];
  const innermostTable = (): OpenStructure | undefined => {
    for (let k = open.length - 1; k >= 0; k--) if (open[k].kind === 'table') return open[k];
    return undefined;
  };
  let attributeChars = 0;
  // Depth of open ac:adf-attribute elements, and the index in content.images of the open ac:image, or -1.
  let attributeDepth = 0;
  let openImage = -1;
  const open: OpenStructure[] = [];
  const top = (): OpenStructure | undefined => open[open.length - 1];
  const fill = (): void => {
    for (const o of open) o.filled = true;
  };
  const finish = (o: OpenStructure): void => {
    if (o.kind === 'table') {
      if (o.filled) {
        const inside = blocks.slice(o.blockStart);
        content.tables.push({
          blocks: inside,
          // The first row is a header row only when the table has more rows: a one-row table is all data,
          // unless its cells are th.
          header: inside.map(
            (_, k) => o.thBlocks.has(o.blockStart + k) || (o.rows >= 2 && o.firstRowBlocks.has(o.blockStart + k)),
          ),
          images: content.images.slice(o.imageStart),
        });
        fill();
      }
      return;
    }
    if (DECORATIVE_MACROS.has(o.name)) return;
    const bodyMacro = o.hasBody || BODY_MACROS.has(o.name);
    if (bodyMacro && !o.filled) return;
    const elsewhere = !bodyMacro && FROM_ELSEWHERE_MACROS.has(o.name);
    if (!bodyMacro && o.params === '' && !(elsewhere && PARAMETERLESS_CONTENT_MACROS.has(o.name))) return;
    // A body macro is the same one only with the same text: a new panel does not stand in for an old one.
    const body = bodyMacro ? blocks.slice(o.blockStart).join(' ') : '';
    const signature = `${o.name}|${o.params.replace(/\s+/g, ' ').trim()}|${body}`;
    content.macros.push(signature);
    if (!bodyMacro) content.bodyless.push(o.name);
    if (elsewhere) content.fromElsewhere.push(signature);
    if (CODE_MACROS.has(o.name)) content.codeBlocks++;
    fill();
  };
  /** Closes the innermost open structure of `kind` and everything opened inside it (malformed input). */
  const close = (kind: OpenStructure['kind']): void => {
    if (!open.some((o) => o.kind === kind)) return;
    for (let o = open.pop(); o; o = open.pop()) {
      finish(o);
      if (o.kind === kind) return;
    }
  };
  const structure = (kind: OpenStructure['kind'], name: string): OpenStructure => ({
    kind,
    name,
    filled: false,
    hasBody: false,
    params: '',
    paramStart: -1,
    blockStart: blocks.length,
    imageStart: content.images.length,
    rows: 0,
    firstRowBlocks: new Set<number>(),
    thBlocks: new Set<number>(),
  });
  // Index in `blocks` where the open heading's text starts, or -1 outside a heading.
  let headingStart = -1;
  // Inside an ac:link whose target has not been seen yet.
  let linkTargetPending = false;
  let current = '';
  // Open non-content elements (start and end of each opening tag), innermost last.
  const skipping: Array<[number, number]> = [];

  const flush = (): void => {
    if (current === '') return;
    const block = current.replace(INVISIBLE, '').replace(/\s+/g, ' ').trim();
    current = '';
    if (block === '') return;
    for (const t of openTables) tableBlocks[t].push(blocks.length);
    const th = thOwners[thOwners.length - 1];
    for (const o of open) {
      if (o.kind !== 'table') continue;
      if (o.rows <= 1) o.firstRowBlocks.add(blocks.length);
      if (th === o) o.thBlocks.add(blocks.length);
    }
    fill();
    blocks.push(block);
    const chars = block.replace(/ /g, '').length;
    stats.textChars += chars;
    if (attributeDepth > 0) attributeChars += chars;
    else {
      visibleBlocks.push(block);
      if (headingStart === -1) bodyBlocks.push(block);
    }
  };

  for (const t of tokens(storage)) {
    if (t.kind === 'text' || t.kind === 'stray') {
      // A stray '<' ("a < b") or a tag cut off at the end of input is kept as text, so nothing is lost.
      const raw = storage.slice(t.start, t.end);
      if (skipping.length === 0 && raw !== '') current += raw.includes('&') ? decodeEntities(raw) : raw;
      continue;
    }
    if (t.kind === 'cdata') {
      // CDATA is literal: no entity decoding. An unclosed section runs to the end of input.
      if (skipping.length === 0) current += storage.slice(t.bodyStart, t.bodyEnd);
      continue;
    }
    if (t.kind !== 'tag') continue; // comments and declarations; an unclosed one skips only its opener

    const { name, closing, selfClosing } = t;
    if (!INLINE.has(name)) flush();

    if (closing) {
      if (name === 'ac:parameter') {
        const m = top();
        if (m?.kind === 'macro' && m.paramStart !== -1) {
          m.params += storage.slice(m.paramStart, t.end);
          m.paramStart = -1;
        }
      }
      if (name === 'table') close('table');
      if (name === 'ac:structured-macro') close('macro');
      if (name === 'ac:adf-attribute' && attributeDepth > 0) attributeDepth--;
      if (name === 'ac:image') openImage = -1;
      if (name === 'th') thOwners.pop();
      if (NON_CONTENT.has(name)) skipping.pop();
      if (name === 'ac:link') linkTargetPending = false;
      if (name === 'table') openTables.pop();
      if (isHeading(name) && headingStart !== -1) {
        const title = blocks.slice(headingStart).join(' ');
        if (title !== '') {
          headings.push(title);
          headingBodies.push([blocks.length, blocks.length]);
          openBody = headingBodies.length - 1;
        }
        headingStart = -1;
      }
      continue;
    }
    if (NON_CONTENT.has(name) && !selfClosing) skipping.push([t.start, t.end]);
    const tag = storage.slice(t.nameEnd, t.end - 1);

    switch (name) {
      case 'ac:image':
        stats.images++;
        content.images.push('');
        if (!selfClosing) openImage = content.images.length - 1;
        fill();
        break;
      case 'ri:attachment':
      case 'ri:url': {
        // What the open image shows: the same file or URL is the same image.
        if (openImage !== -1 && content.images[openImage] === '') {
          const target = name === 'ri:url' ? attribute(tag, 'ri:value') : attribute(tag, 'ri:filename');
          content.images[openImage] = `${name}|${decodeEntities(target ?? '').trim()}`;
        }
        if (linkTargetPending && name === 'ri:url') {
          if (leadsElsewhere(attribute(tag, 'ri:value'))) outboundLinks++;
          linkTargetPending = false;
        }
        break;
      }
      case 'ac:adf-attribute':
        if (!selfClosing) attributeDepth++;
        break;
      case 'tr': {
        const t = innermostTable();
        if (t) t.rows++;
        break;
      }
      case 'th': {
        const t = innermostTable();
        if (!selfClosing) thOwners.push(t);
        break;
      }
      case 'table':
        stats.tables++;
        tableBlocks.push([]);
        if (!selfClosing) {
          openTables.push(tableBlocks.length - 1);
          open.push(structure('table', name));
        }
        break;
      case 'ac:structured-macro': {
        const macro = (attribute(tag, 'ac:name') ?? '').trim().toLowerCase();
        if (!DECORATIVE_MACROS.has(macro)) stats.macros++;
        const m = structure('macro', macro);
        if (selfClosing) finish(m);
        else open.push(m);
        break;
      }
      case 'ac:rich-text-body':
      case 'ac:plain-text-body': {
        const m = top();
        if (m?.kind === 'macro') m.hasBody = true;
        break;
      }
      case 'ac:parameter': {
        const m = top();
        if (m?.kind === 'macro' && m.paramStart === -1 && !selfClosing) m.paramStart = t.start;
        break;
      }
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
          endBody();
          if (!selfClosing) headingStart = blocks.length;
        } else if (linkTargetPending && OUTBOUND_TARGETS.has(name)) {
          // A ri:url is an href by another name: mailto:, tel: and anchors lead nowhere else.
          if (name !== 'ri:url' || leadsElsewhere(attribute(tag, 'ri:value'))) outboundLinks++;
          linkTargetPending = false;
        }
    }
  }
  flush();
  endBody();
  // Tables and macros never closed end with the input.
  for (let o = open.pop(); o; o = open.pop()) finish(o);
  return { analysis: { stats, blocks, visibleBlocks, headings, headingBodies, bodyBlocks, tableBlocks, outboundLinks, content, attributeChars }, unclosed: skipping };
}

export const storageStats = (storage: string): StorageStats => analyzeStorage(storage).stats;
