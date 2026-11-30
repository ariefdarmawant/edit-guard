/* Pure UI copy helpers, kept free of UI Kit imports so they can be unit tested. */
import type { Incident, IncidentStatus } from '../store/incidents';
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
export const autoRestoredTail = (
  i: Pick<Incident, 'prevVersion' | 'restoredVersion' | 'at' | 'report'>,
  now = Date.now(),
): string =>
  `, ${when(i.at, now)}, removed ${lossSummary(i.report)}. Edit Guard put back version ${i.prevVersion}` +
  `${i.restoredVersion === undefined ? '' : ` as version ${i.restoredVersion}`}, so nothing was lost.`;

/** "Put back version 12 as version 15.", so history readers can match the two; "" while the new one is unknown. */
export const restoredAsText = (i: Pick<Incident, 'prevVersion' | 'restoredVersion'>): string =>
  i.restoredVersion === undefined ? '' : `Put back version ${i.prevVersion} as version ${i.restoredVersion}.`;

const DECIDED: Partial<Record<IncidentStatus, string>> = {
  restored: 'Restored by',
  kept: 'Kept by',
  dismissed: 'Dismissed by',
};

/** The words before the person who decided ("Restored by"), for a person's decision only. */
export const decidedBy = (status: IncidentStatus): string | undefined => DECIDED[status];

/** "Removed sections: Mitigation, Escalation", or "" when no heading was removed (or the record predates titles). */
export const removedSectionsText = (titles: readonly string[] | undefined): string =>
  titles?.length ? `Removed sections: ${titles.join(', ')}` : '';

/** An agent's reason is its own claim about its write: shown as such, never as a verified fact. */
export const agentReasonText = (reason: string): string => `The agent gave this reason (not checked): ${reason}`;
