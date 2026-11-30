/* Pure UI copy helpers, kept free of UI Kit imports so they can be unit tested. */
import type { Incident } from '../store/incidents';
import { lossSummary } from '../score/summary';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** "just now", "12 min ago", "3 h ago", then a short date and time in the viewer's locale. */
export function when(at: string, now = Date.now()): string {
  const t = Date.parse(at);
  if (Number.isNaN(t)) return '';
  const ago = now - t;
  if (ago < MINUTE) return 'just now';
  if (ago < HOUR) return `${Math.floor(ago / MINUTE)} min ago`;
  if (ago < 24 * HOUR) return `${Math.floor(ago / HOUR)} h ago`;
  return new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/**
 * The auto-restore sentence after "Edit <n> by <user>": the time sits next to the edit it belongs to,
 * apart from the version number, so "version 12 16 min ago" never reads as one run of numbers.
 */
export const autoRestoredTail = (i: Pick<Incident, 'prevVersion' | 'at' | 'report'>, now = Date.now()): string =>
  `, ${when(i.at, now)}, removed ${lossSummary(i.report)}. Edit Guard put back version ${i.prevVersion}, so nothing was lost.`;
