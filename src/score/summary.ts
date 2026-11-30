import type { DamageReport } from './damage';

/* Pure: shared by the trigger (restore messages) and the UI bundles, so it must not import @forge/api. */

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** What an edit removed, in short plain words: "92% of text, 2 tables". */
export function lossSummary(report: DamageReport): string {
  const parts: string[] = [];
  const pct = Math.round(report.textRemovedRatio * 100);
  if (pct > 0) parts.push(`${pct}% of text`);
  const { tables, images, macros, headings, links } = report.lost;
  if (tables) parts.push(plural(tables, 'table'));
  if (images) parts.push(plural(images, 'image'));
  if (macros) parts.push(plural(macros, 'macro'));
  if (headings) parts.push(plural(headings, 'heading'));
  if (links) parts.push(plural(links, 'link'));
  return parts.length ? parts.join(', ') : 'content';
}
