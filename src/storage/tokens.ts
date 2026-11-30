/*
 * The one lexer for Confluence storage format (XHTML with ac:/ri: namespaces), shared by the scorer
 * (src/score/stats.ts) and the MCP edit tools (src/storage/edit.ts). Pure and linear, no DOM library.
 * It never throws: markup it cannot read becomes a `stray` token (text to the scorer, malformed to the
 * editor) or an unclosed comment, CDATA section or declaration.
 */

/** Offsets index the input string; `end` is exclusive. */
export type Token =
  /** Text between tags, entities not decoded. */
  | { kind: 'text'; start: number; end: number }
  /** `<![CDATA[...]]>`; the body is `[bodyStart, bodyEnd)`. Unclosed: runs to the end of input. */
  | { kind: 'cdata'; start: number; end: number; bodyStart: number; bodyEnd: number; closed: boolean }
  /** `<!-- ... -->`. Unclosed: only the opener, so what follows is still read. */
  | { kind: 'comment'; start: number; end: number; closed: boolean }
  /** `<!DOCTYPE ...>`, `<?xml ...?>` and the like. Unclosed: only the opener. */
  | { kind: 'decl'; start: number; end: number; closed: boolean }
  /** A '<' that opens no tag ("a < b"), or a tag cut off at the end of input (then it runs to the end). */
  | { kind: 'stray'; start: number; end: number }
  | {
      kind: 'tag';
      start: number;
      end: number;
      /** Lower case. */
      name: string;
      /** Where the attributes start: `[nameEnd, end - 1)` is the attribute text (with any trailing '/'). */
      nameEnd: number;
      closing: boolean;
      selfClosing: boolean;
      /** False when an attribute quote never closed and the tag was cut at the first '>'. */
      quotesClosed: boolean;
    };

// Elements whose text flows into the surrounding block. Every other tag (p, li,
// td, h1-h6, macro wrappers, bodies, ...) ends the current block.
export const INLINE = new Set([
  'a', 'abbr', 'b', 'big', 'cite', 'code', 'del', 'em', 'i', 'ins', 'kbd', 'mark', 'q', 's',
  'small', 'span', 'strike', 'strong', 'sub', 'sup', 'time', 'u', 'ac:link', 'ac:link-body',
  'ac:plain-text-link-body', 'ac:inline-comment-marker', 'ac:emoticon',
]);

// Elements whose text is configuration or bookkeeping, not page content. An ac:placeholder holds the
// editor's prompt text ("Type here"), which readers of the page never see.
export const NON_CONTENT = new Set(['ac:parameter', 'ac:task-id', 'ac:task-uuid', 'ac:task-status', 'ac:placeholder']);

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0',
};

export const ENTITY = /&(#x[0-9a-f]+|#[0-9]+|[a-z][a-z0-9]*);/gi;

/**
 * Decodes character references for counting. Unknown named entities (&mdash;, &rsquo;, ...) become one
 * stand-in character: no entity table is shipped, and only the length matters to the scorer.
 */
export const decodeEntities = (text: string): string =>
  text.replace(ENTITY, (match, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? '\u2022';
  });

/** Zero-width space, non-joiner and joiner, word joiner, and the byte-order mark: no visible text. */
export const INVISIBLE = /[\u200b-\u200d\u2060\ufeff]/g;

const isNameStart = (c: string): boolean => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');

export const isHeading = (name: string): boolean =>
  name.length === 2 && name[0] === 'h' && name[1] >= '1' && name[1] <= '6';

/** Index of the '>' that closes the tag starting at `from`, skipping quoted attribute values; -1 if none. */
function findTagEnd(s: string, from: number): number {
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
}

export function* tokens(storage: string): Generator<Token> {
  const n = storage.length;
  let i = 0;
  while (i < n) {
    const lt = storage.indexOf('<', i);
    if (lt === -1) {
      yield { kind: 'text', start: i, end: n };
      return;
    }
    if (lt > i) yield { kind: 'text', start: i, end: lt };

    if (storage.startsWith('<!--', lt)) {
      const close = storage.indexOf('-->', lt + 4);
      const end = close === -1 ? lt + 4 : close + 3;
      yield { kind: 'comment', start: lt, end, closed: close !== -1 };
      i = end;
      continue;
    }
    if (storage.startsWith('<![CDATA[', lt)) {
      const close = storage.indexOf(']]>', lt + 9);
      const bodyEnd = close === -1 ? n : close;
      const end = close === -1 ? n : close + 3;
      yield { kind: 'cdata', start: lt, end, bodyStart: lt + 9, bodyEnd, closed: close !== -1 };
      i = end;
      continue;
    }
    if (storage[lt + 1] === '!' || storage[lt + 1] === '?') {
      const close = storage.indexOf('>', lt + 2);
      const end = close === -1 ? lt + 2 : close + 1;
      yield { kind: 'decl', start: lt, end, closed: close !== -1 };
      i = end;
      continue;
    }

    const closing = storage[lt + 1] === '/';
    const nameStart = lt + (closing ? 2 : 1);
    if (!isNameStart(storage[nameStart] ?? '')) {
      yield { kind: 'stray', start: lt, end: lt + 1 };
      i = lt + 1;
      continue;
    }

    let gt = findTagEnd(storage, nameStart);
    const quotesClosed = gt !== -1;
    if (gt === -1) gt = storage.indexOf('>', nameStart);
    if (gt === -1) {
      yield { kind: 'stray', start: lt, end: n };
      return;
    }
    let nameEnd = nameStart;
    while (nameEnd < gt && !/[\s/>]/.test(storage[nameEnd])) nameEnd++;
    yield {
      kind: 'tag',
      start: lt,
      end: gt + 1,
      name: storage.slice(nameStart, nameEnd).toLowerCase(),
      nameEnd,
      closing,
      selfClosing: storage[gt - 1] === '/',
      quotesClosed,
    };
    i = gt + 1;
  }
}
