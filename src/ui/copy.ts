/* Pure UI copy helpers, kept free of UI Kit imports so they can be unit tested. */
import type { CommentsSetting, Incident, IncidentStatus, SettingsSource, SpaceSettings } from '../store/incidents';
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
  `${i.restoredVersion === undefined ? '' : ` as version ${i.restoredVersion}`}. The edit is still in the page history.`;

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

/**
 * The Keep button: for an agent's confirmed change that Edit Guard put back, a person keeps the agent's
 * change (the agent proposes, a person decides); for anyone else's edit, the edit.
 */
export const keepLabel = (i: { agentReason?: string }): string =>
  i.agentReason !== undefined ? "Keep the agent's change" : 'Keep the edit instead';

/** Under an agent's change that Edit Guard put back until a person decides. */
export const AGENT_HELD_TEXT =
  "An AI agent made this change through Edit Guard and marked it as intended. A person decides: keep the agent's change, or leave the page as it is.";

/** An edit that replaced the page with a few words (scored a flag, src/score/damage.ts `stub`). */
export const STUB_TEXT = 'The page was replaced by a short note.';

/** An edit that replaced the page with an include, a Jira list or the like (src/score/damage.ts `elsewhere`). */
export const ELSEWHERE_TEXT = 'The page was replaced by a macro that shows content from elsewhere.';

const SOURCE: Record<SettingsSource, string> = {
  space: 'This space has its own settings.',
  site: 'This space uses the site default, set by a Confluence admin.',
  default:
    "This space uses the site default. No Confluence admin has changed it, so it is Edit Guard's built-in one: flag only, no automatic restore.",
};

/** Where a space's settings come from, for the space page (src/store/incidents.ts `resolveSettings`). */
export const settingsSourceText = (source: SettingsSource): string => SOURCE[source];

type Option<T extends string> = { name: string; value: T; label: string };

/** The space page's choices for page comments, the default first. Values match COMMENTS_SETTINGS. */
export const COMMENT_OPTIONS: Option<CommentsSetting>[] = [
  { name: 'comments', value: 'auto-restores', label: 'Only after Edit Guard restores a page automatically' },
  { name: 'comments', value: 'all', label: 'Also when Edit Guard flags an edit for review' },
  { name: 'comments', value: 'off', label: 'Never' },
];

/** The sensitivity levels in plain words, matching the thresholds in src/score/damage.ts. */
export const SENSITIVITY_OPTIONS: Option<SpaceSettings['sensitivity']>[] = [
  {
    name: 'sensitivity',
    value: 'normal',
    label:
      'Normal: flag an edit that removes half of the text, 2 sections with a quarter of the text, or 3 headings, ' +
      'tables, images or macros (2 links count as one)',
  },
  {
    name: 'sensitivity',
    value: 'strict',
    label:
      'Strict: flag an edit that removes 30% of the text, 1 section with 15% of the text, or 2 headings, tables, ' +
      'images or macros (2 links count as one)',
  },
];
