import { analyzeStorage } from './stats';

/* Pure: shared by the MCP tools (where a proposal is stored) and the UI bundles. No @forge import. */

/** A proposal keeps at most this many characters of what the proposed page would say. */
export const PREVIEW_CHARS = 1500;

/**
 * What a proposed page would say, for the person deciding on it: the visible text the scorer counts (no
 * markup, macro parameters, placeholders or ac:adf-attribute settings), one line per block (heading,
 * paragraph, list item, table cell, code body), whitespace collapsed, cut to PREVIEW_CHARS. Page content:
 * shown only to people who can view the page, never in a comment, a log line or an MCP result.
 */
export type ProposalPreview = {
  text: string;
  /** Length of the whole preview before the cut, so the card can say how much is not shown. */
  total: number;
  /** Images and body-less macros with content (a diagram, a Jira list) the page would keep. */
  embeds: number;
};

export function proposalPreview(storage: string): ProposalPreview {
  const { visibleBlocks, content } = analyzeStorage(storage);
  const full = visibleBlocks.join('\n');
  let end = Math.min(PREVIEW_CHARS, full.length);
  const last = full.charCodeAt(end - 1);
  // Never between the two halves of a surrogate pair.
  if (end < full.length && last >= 0xd800 && last <= 0xdbff) end--;
  return { text: full.slice(0, end), total: full.length, embeds: content.images.length + content.bodyless.length };
}
