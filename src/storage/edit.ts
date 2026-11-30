import { DECORATIVE_MACROS } from '../score/stats';
import { decodeEntities, ENTITY, INLINE, INVISIBLE, isHeading, NON_CONTENT, tokens } from './tokens';

/*
 * Pure edits of one part of a page's storage, for the MCP edit tools: they build the full new body on
 * the server, so an agent never sends a whole page back. Everything here works on well-formed storage
 * only: the page is checked before it is cut, and the agent's content before it is spliced in, so a
 * stray tag can never swallow what follows it. Confluence storage is XHTML, so a well-formed page and a
 * well-formed piece give a well-formed result.
 *
 * Sections: a heading (h1-h6) at the top level of the page or directly in a layout cell starts one. It
 * runs to the next such heading of the same or a higher level in the same place (the top level or the
 * same cell), or to the end of that place. A section never spans another place that holds sections: a
 * top-level section also ends where a layout with headings in its cells starts. Headings inside tables,
 * lists and macros (expand, panel, info, ...) are part of the section around them, not sections.
 */

export type OutlineEntry = { index: number; level: number; title: string };
export type Target = { heading?: string; sectionIndex?: number };
export type Edited = {
  storage: string;
  sectionIndex?: number;
  replaced?: number;
  /**
   * edit-section only: names of the macros in the replaced range that the new body does not have, one per
   * macro, in page order (decorative ones left out). Absent when none.
   */
  droppedMacros?: string[];
};
export type EditProblem =
  | { status: 'invalid' | 'unsupported' | 'no-match'; message: string }
  | { status: 'ambiguous'; message: string; sectionIndexes: number[] }
  | { status: 'ambiguous'; message: string; count: number };

/** Outline titles are cut to this many characters. */
export const MAX_TITLE_CHARS = 120;
export const MIN_FIND_CHARS = 3;

export const EDIT_MESSAGES = {
  malformed: (problem: string) => `storage is not well-formed Confluence storage format: ${problem}. Nothing was written.`,
  unreadable:
    "Edit Guard could not read this page's storage format, so it cannot change one part of it. Nothing was " +
    'written. Use safe-update-page with the full new body instead.',
  needTarget: 'Pass heading (the exact heading text) or sectionIndex (from the get-page outline).',
  noHeading: (heading: string) =>
    `No section has the heading "${heading}". Read the outline with get-page (outlineOnly: true) and pass the ` +
    'exact heading or its sectionIndex. Headings inside tables and macros are not sections.',
  noIndex: (index: number, count: number) =>
    `There is no section ${index}: the page has ${count} section${count === 1 ? '' : 's'}, numbered from 0. ` +
    'Read the outline with get-page.',
  mismatch: (index: number) =>
    `Section ${index} has a different heading. Read the outline with get-page again and pass a matching pair.`,
  ambiguousHeading: (heading: string, indexes: number[]) =>
    `${indexes.length} sections have the heading "${heading}" (sectionIndex ${indexes.join(', ')}). ` +
    'Call again with sectionIndex to say which one.',
  badNewHeading: 'newHeading must be plain text that is not empty.',
  emptyAppend: 'storage is empty. Pass the content to add.',
  findTooShort: `find must be at least ${MIN_FIND_CHARS} characters, not counting spaces at either end.`,
  textNotFound:
    'The text was not found. Matching is exact and case-sensitive, and only looks at page text: not tags, ' +
    'attributes, macro parameters or code blocks.',
  textSplit:
    'The text is on the page, but split by formatting such as bold or a link, so replace-text cannot change ' +
    'it. Use edit-section for that part of the page.',
  ambiguousText: (count: number) =>
    `The text occurs ${count} times. Call again with all: true to replace every one, or make find longer so ` +
    'it occurs once.',
} as const;

type Heading = {
  level: number;
  /** Start of the open tag, end of the open tag, start of the close tag (-1 if self-closing), end of it. */
  start: number;
  openEnd: number;
  closeStart: number;
  end: number;
  /** Full title, decoded and with whitespace collapsed. */
  title: string;
  /** -1 for the top level, else the start of the layout cell's open tag. */
  container: number;
  /**
   * Where the section ends: the next heading of its level or higher in the same place, or the place's
   * end; for a top-level section, also where a top-level element holding sections (a layout) starts.
   */
  sectionEnd: number;
};

type Doc = {
  headings: Heading[];
  /**
   * Content text (not inside macro parameters or task bookkeeping): raw ranges, entities not decoded.
   * `newBlock` is true when a block tag (p, li, td, a macro, ...) came before it, not only formatting.
   */
  runs: Array<{ start: number; end: number; newBlock: boolean }>;
  /** Where "the end of the page" is: the end of the last layout cell when the page ends with a layout. */
  pageEnd: number;
};

/** HTML elements with no content: storage is XHTML, so each must be written self-closed, as <br/>. */
const VOID = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr',
]);
const LONE_AMP = /&(?!(?:#x[0-9a-f]+|#[0-9]+|[a-z][a-z0-9]*);)/i;
const ATTRIBUTES = /^(?:\s+[a-z_][\w:.-]*\s*=\s*(?:"[^"<]*"|'[^'<]*'))*\s*$/i;
const ATTRIBUTE = /([a-z_][\w:.-]*)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/gi;
/**
 * Text the edit tools never treat as page text: the scorer's non-content elements, plus ADF node
 * attributes (a panel's type, say), which are settings even though the scorer counts their text.
 */
const EDIT_NON_CONTENT = new Set([...NON_CONTENT, 'ac:adf-attribute']);

const collapse = (s: string): string => s.replace(INVISIBLE, '').replace(/\s+/g, ' ').trim();
const escapeText = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * One pass: well-formedness, the section headings and the content text runs. Returns a short description
 * of the first problem instead when the storage is not well-formed.
 */
function parse(storage: string): Doc | string {
  const n = storage.length;
  // `raw` is the name as written: XML names are case-sensitive, so <P> is not closed by </p>.
  const stack: Array<{ name: string; raw: string; start: number }> = [];
  const headings: Heading[] = [];
  const runs: Doc['runs'] = [];
  const containerEnds = new Map<number, number>([[-1, n]]);
  let nonContent = 0;
  // The boundary heading being read, and its title so far.
  let open: Omit<Heading, 'closeStart' | 'end' | 'title' | 'sectionEnd'> | undefined;
  let title = '';
  let lastTop: { name: string; start: number } | undefined;
  let lastCellClose = -1;
  let newBlock = true;
  // Starts of top-level elements that hold a section of their own (a layout with headings in its cells):
  // a top-level section ends where one starts, since a layout cannot be split.
  const barriers = new Set<number>();

  const container = (): number | undefined => {
    if (stack.length === 0) return -1;
    const top = stack[stack.length - 1];
    return top.name === 'ac:layout-cell' ? top.start : undefined;
  };

  for (const t of tokens(storage)) {
    switch (t.kind) {
      case 'stray':
        // A lone '<' is one character; a tag cut off at the end of input is longer.
        return t.end - t.start === 1 ? 'a < that starts no tag (write &lt;)' : 'a tag is cut off before its >';
      case 'comment':
        if (!t.closed) return 'a comment is never closed with -->';
        continue;
      case 'cdata':
        if (!t.closed) return 'a CDATA section is never closed with ]]>';
        if (open && nonContent === 0) title += storage.slice(t.bodyStart, t.bodyEnd);
        continue;
      case 'decl':
        return 'declarations such as <?xml ...?> or <!DOCTYPE ...> are not allowed';
      case 'text': {
        const raw = storage.slice(t.start, t.end);
        if (LONE_AMP.test(raw)) return 'a bare & in the text (write &amp;)';
        if (raw.includes(']]>')) return 'a ]]> in the text (write ]]&gt;)';
        if (nonContent === 0) {
          runs.push({ start: t.start, end: t.end, newBlock });
          newBlock = false;
          if (open) title += raw;
        }
        if (stack.length === 0 && raw.trim() !== '') lastTop = { name: '#text', start: t.start };
        continue;
      }
    }

    const { name } = t;
    if (!t.quotesClosed) return `an attribute quote in <${name}> is never closed`;
    const attrs = storage.slice(t.nameEnd, t.selfClosing ? t.end - 2 : t.end - 1);
    if (t.closing ? attrs.trim() !== '' : !ATTRIBUTES.test(attrs)) {
      return `an attribute of <${name}> is not written as name="value"`;
    }
    const seen = new Set<string>();
    for (const [, attr, double, single] of attrs.matchAll(ATTRIBUTE)) {
      if (seen.has(attr)) return `the attribute ${attr} is written twice in <${name}>`;
      seen.add(attr);
      if (LONE_AMP.test(double ?? single ?? '')) return `a bare & in an attribute of <${name}> (write &amp;)`;
    }
    const rawName = storage.slice(t.start + (t.closing ? 2 : 1), t.nameEnd);
    if (!INLINE.has(name)) {
      newBlock = true;
      if (open) title += ' ';
    }

    if (t.closing) {
      const top = stack.pop();
      if (!top) return `</${name}> closes nothing`;
      if (top.raw !== rawName) {
        return VOID.has(top.name)
          ? `<${top.raw}> is never closed: write it as <${top.raw}/>`
          : `</${rawName}> does not match the open <${top.raw}>`;
      }
      if (EDIT_NON_CONTENT.has(name)) nonContent--;
      if (name === 'ac:layout-cell') {
        containerEnds.set(top.start, t.start);
        lastCellClose = t.start;
      }
      if (open && top.start === open.start) {
        const full = collapse(decodeEntities(title));
        headings.push({ ...open, closeStart: t.start, end: t.end, title: full, sectionEnd: n });
        if (open.container !== -1 && lastTop) barriers.add(lastTop.start);
        open = undefined;
      }
      continue;
    }

    const place = container();
    if (stack.length === 0) lastTop = { name, start: t.start };
    if (isHeading(name) && place !== undefined && !open) {
      const level = Number(name[1]);
      if (t.selfClosing) {
        const empty = { closeStart: -1, end: t.end, title: '', sectionEnd: n };
        headings.push({ level, start: t.start, openEnd: t.end, container: place, ...empty });
        if (place !== -1 && lastTop) barriers.add(lastTop.start);
      } else {
        open = { level, start: t.start, openEnd: t.end, container: place };
        title = '';
      }
    }
    if (!t.selfClosing) {
      stack.push({ name, raw: rawName, start: t.start });
      if (EDIT_NON_CONTENT.has(name)) nonContent++;
    }
  }
  if (stack.length > 0) {
    const { name, raw } = stack[stack.length - 1];
    return VOID.has(name) ? `<${raw}> is never closed: write it as <${raw}/>` : `<${raw}> is never closed`;
  }

  const barrierStarts = [...barriers].sort((a, b) => a - b);
  headings.forEach((h, k) => {
    const next = headings.slice(k + 1).find((o) => o.container === h.container && o.level <= h.level);
    let end = next ? next.start : containerEnds.get(h.container) ?? n;
    if (h.container === -1) {
      const barrier = barrierStarts.find((b) => b > h.start);
      if (barrier !== undefined && barrier < end) end = barrier;
    }
    h.sectionEnd = end;
  });
  const pageEnd = lastTop?.name === 'ac:layout' && lastCellClose > lastTop.start ? lastCellClose : n;
  return { headings, runs, pageEnd };
}

/** Why `storage` is not well-formed, or undefined when it is. */
export function checkFragment(storage: string): string | undefined {
  const doc = parse(storage);
  return typeof doc === 'string' ? doc : undefined;
}

const outlineTitle = (title: string): string => title.slice(0, MAX_TITLE_CHARS);

/** The page's sections in order; undefined when the storage is not well-formed. */
export function outline(storage: string): OutlineEntry[] | undefined {
  const doc = parse(storage);
  if (typeof doc === 'string') return undefined;
  return doc.headings.map((h, index) => ({ index, level: h.level, title: outlineTitle(h.title) }));
}

function resolve(doc: Doc, target: Target): Heading | EditProblem {
  const wanted = target.heading === undefined ? undefined : collapse(target.heading);
  const matches = (h: Heading) => h.title === wanted || outlineTitle(h.title) === wanted;
  if (target.sectionIndex !== undefined) {
    const h = doc.headings[target.sectionIndex];
    if (!h) return { status: 'no-match', message: EDIT_MESSAGES.noIndex(target.sectionIndex, doc.headings.length) };
    if (wanted !== undefined && !matches(h)) {
      return { status: 'no-match', message: EDIT_MESSAGES.mismatch(target.sectionIndex) };
    }
    return h;
  }
  if (wanted === undefined) return { status: 'invalid', message: EDIT_MESSAGES.needTarget };
  const found = doc.headings.flatMap((h, i) => (matches(h) ? [i] : []));
  if (found.length === 0) return { status: 'no-match', message: EDIT_MESSAGES.noHeading(wanted) };
  if (found.length > 1) {
    return { status: 'ambiguous', sectionIndexes: found, message: EDIT_MESSAGES.ambiguousHeading(wanted, found) };
  }
  return doc.headings[found[0]];
}

/** The page, read for editing, or why it cannot be. Checks the agent's piece first: that one is its to fix. */
function prepare(page: string, piece?: string): Doc | EditProblem {
  if (piece !== undefined) {
    const problem = checkFragment(piece);
    if (problem) return { status: 'invalid', message: EDIT_MESSAGES.malformed(problem) };
  }
  const doc = parse(page);
  return typeof doc === 'string' ? { status: 'unsupported', message: EDIT_MESSAGES.unreadable } : doc;
}

const isProblem = (v: object): v is EditProblem => 'status' in v;

/**
 * The structured macros in `storage`, nested ones included, in order (decorative ones left out), each with
 * whether it holds anything: text or CDATA outside parameters, an image, or a macro that does.
 */
function macrosOf(storage: string): Array<{ name: string; filled: boolean }> {
  const out: Array<{ name: string; filled: boolean }> = [];
  const open: Array<{ name: string; filled: boolean }> = [];
  let nonContent = 0;
  const fill = () => {
    for (const o of open) o.filled = true;
  };
  for (const t of tokens(storage)) {
    if (t.kind === 'text' || t.kind === 'cdata') {
      const raw = t.kind === 'cdata' ? storage.slice(t.bodyStart, t.bodyEnd) : decodeEntities(storage.slice(t.start, t.end));
      if (nonContent === 0 && raw.replace(INVISIBLE, '').trim() !== '') fill();
      continue;
    }
    if (t.kind !== 'tag') continue;
    if (EDIT_NON_CONTENT.has(t.name)) {
      if (t.closing) nonContent = Math.max(0, nonContent - 1);
      else if (!t.selfClosing) nonContent++;
      continue;
    }
    if (t.name === 'ac:image' && !t.closing) fill();
    if (t.name !== 'ac:structured-macro') continue;
    if (t.closing) {
      const done = open.pop();
      if (done) {
        if (done.filled) fill();
        if (!DECORATIVE_MACROS.has(done.name)) out.push(done);
      }
      continue;
    }
    const attrs = storage.slice(t.nameEnd, t.end - 1);
    const m = /\sac:name\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
    const macro = { name: (m?.[1] ?? m?.[2] ?? '').trim().toLowerCase(), filled: false };
    if (t.selfClosing) {
      if (!DECORATIVE_MACROS.has(macro.name)) out.push(macro);
    } else open.push(macro);
  }
  return out;
}

/**
 * Macros of `before` with no counterpart left in `after`, by name, in page order. A filled macro needs a
 * filled counterpart: emptying an expand drops what it held. Moving one within the body is fine.
 */
function dropped(before: string, after: string): string[] {
  const left = macrosOf(after);
  const take = (name: string, filled: boolean): boolean => {
    const k = left.findIndex((m) => m.name === name && (m.filled || !filled));
    if (k === -1) return false;
    left.splice(k, 1);
    return true;
  };
  const had = macrosOf(before);
  // Filled ones first, so an empty one in `before` cannot take the filled counterpart a filled one needs.
  const missing = new Set<number>();
  had.forEach((m, k) => {
    if (m.filled && !take(m.name, true)) missing.add(k);
  });
  had.forEach((m, k) => {
    if (!m.filled && !take(m.name, false)) missing.add(k);
  });
  return had.filter((_, k) => missing.has(k)).map((m) => m.name);
}

/**
 * Replaces the body of one section (everything after its heading up to where the section ends, so its
 * subsections too) with `body`. `newHeading` renames it, as plain text, keeping the heading's attributes.
 */
export function editSection(page: string, target: Target, body: string, newHeading?: string): Edited | EditProblem {
  if (newHeading !== undefined && newHeading.trim() === '') {
    return { status: 'invalid', message: EDIT_MESSAGES.badNewHeading };
  }
  const doc = prepare(page, body);
  if (isProblem(doc)) return doc;
  const h = resolve(doc, target);
  if (isProblem(h)) return h;
  const index = doc.headings.indexOf(h);
  let heading = page.slice(h.start, h.end);
  if (newHeading !== undefined) {
    // A self-closing <h2/> gets a body: its open tag without the slash.
    const openTag =
      h.closeStart === -1 ? page.slice(h.start, h.end).replace(/\s*\/>$/, '>') : page.slice(h.start, h.openEnd);
    heading = `${openTag}${escapeText(collapse(newHeading))}</h${h.level}>`;
  }
  const droppedMacros = dropped(page.slice(h.end, h.sectionEnd), body);
  return {
    storage: page.slice(0, h.start) + heading + body + page.slice(h.sectionEnd),
    sectionIndex: index,
    ...(droppedMacros.length ? { droppedMacros } : {}),
  };
}

/** Adds `piece` at the end of one section, or at the end of the page (inside its last layout cell, if any). */
export function appendToPage(page: string, piece: string, target: Target = {}): Edited | EditProblem {
  if (piece.trim() === '') return { status: 'invalid', message: EDIT_MESSAGES.emptyAppend };
  const doc = prepare(page, piece);
  if (isProblem(doc)) return doc;
  let at = doc.pageEnd;
  let sectionIndex: number | undefined;
  if (target.heading !== undefined || target.sectionIndex !== undefined) {
    const h = resolve(doc, target);
    if (isProblem(h)) return h;
    at = h.sectionEnd;
    sectionIndex = doc.headings.indexOf(h);
  }
  return { storage: page.slice(0, at) + piece + page.slice(at), ...(sectionIndex !== undefined ? { sectionIndex } : {}) };
}

/* Matching decodes the characters people type for entities: &amp; is "&", &nbsp; a space, &mdash; an em dash. */
const MATCH_ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '\u2014', ndash: '\u2013',
  lsquo: '\u2018', rsquo: '\u2019', ldquo: '\u201c', rdquo: '\u201d', hellip: '\u2026', bull: '\u2022',
  middot: '\u00b7', copy: '\u00a9', reg: '\u00ae', trade: '\u2122', times: '\u00d7', deg: '\u00b0',
  laquo: '\u00ab', raquo: '\u00bb', euro: '\u20ac', pound: '\u00a3', rarr: '\u2192', larr: '\u2190',
};
/** Stands in for an entity not in the table: a noncharacter, so it matches nothing an agent sends. */
const UNMATCHABLE = '\uffff';
const forMatching = (s: string): string => s.replace(/\u00a0/g, ' ');
/** Keeps blocks apart in the joined page text; collapse() leaves it alone and no find contains it. */
const BLOCK_BREAK = '\u0000';

/** Decoded text of a raw run, with the raw range each decoded code unit came from. */
function decodeMapped(raw: string): { text: string; from: number[]; to: number[] } {
  let text = '';
  const from: number[] = [];
  const to: number[] = [];
  const entity = new RegExp(ENTITY.source, 'iy');
  for (let i = 0; i < raw.length; ) {
    let chars = raw[i];
    let len = 1;
    if (raw[i] === '&') {
      entity.lastIndex = i;
      const m = entity.exec(raw);
      if (m) {
        len = m[0].length;
        const body = m[1];
        if (body[0] === '#') {
          const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
          chars = code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
        } else {
          chars = MATCH_ENTITIES[body.toLowerCase()] ?? UNMATCHABLE;
        }
      }
    }
    for (const c of forMatching(chars).split('')) {
      text += c;
      from.push(i);
      to.push(i + len);
    }
    i += len;
  }
  return { text, from, to };
}

/**
 * Replaces plain text in the page text only: never in tags, attributes, macro parameters, comments or
 * CDATA (code macro bodies). A match must sit in one run of text, not across formatting. Without `all`
 * the text must occur exactly once.
 */
export function replaceText(page: string, find: string, replace: string, all: boolean): Edited | EditProblem {
  if (find.trim().length < MIN_FIND_CHARS) return { status: 'invalid', message: EDIT_MESSAGES.findTooShort };
  const doc = prepare(page);
  if (isProblem(doc)) return doc;
  const wanted = forMatching(find);
  const hits: Array<{ start: number; end: number }> = [];
  // The page text with formatting removed and blocks kept apart, to tell "split by formatting" from absent.
  let joined = '';
  for (const run of doc.runs) {
    const { text, from, to } = decodeMapped(page.slice(run.start, run.end));
    joined += (run.newBlock ? BLOCK_BREAK : '') + text;
    for (let at = text.indexOf(wanted); at !== -1; at = text.indexOf(wanted, at + wanted.length)) {
      hits.push({ start: run.start + from[at], end: run.start + to[at + wanted.length - 1] });
    }
  }
  if (hits.length === 0) {
    const split = collapse(joined).includes(collapse(wanted));
    return { status: 'no-match', message: split ? EDIT_MESSAGES.textSplit : EDIT_MESSAGES.textNotFound };
  }
  if (hits.length > 1 && !all) {
    return { status: 'ambiguous', count: hits.length, message: EDIT_MESSAGES.ambiguousText(hits.length) };
  }
  const escaped = escapeText(replace);
  const parts: string[] = [];
  let from = 0;
  for (const hit of hits) {
    parts.push(page.slice(from, hit.start), escaped);
    from = hit.end;
  }
  parts.push(page.slice(from));
  return { storage: parts.join(''), replaced: hits.length };
}
