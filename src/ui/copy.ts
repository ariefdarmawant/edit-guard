/* Pure UI copy helpers, kept free of UI Kit imports so they can be unit tested. */
import type { CommentsSetting, Incident, IncidentStatus, SettingsSource, SpaceSettings } from '../store/incidents';
import type { ProposalStatus } from '../store/proposals';
import type { ProposalPreview } from '../score/preview';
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

/** Under the page comments setting (space and site): what is commented on whatever the choice, short of Never. */
export const COMMENTS_HELP =
  'The comment mentions the person who made the edit, so Confluence tells them, and says what was removed in ' +
  "counts only, never the text. An AI agent's change, a page replaced by a short note or by content from " +
  'elsewhere, and a wiped page Edit Guard did not put back (automatic restore off, the restore limit reached, ' +
  'or the page edited again first) always get a comment unless this is Never.';

/** Heading of an agent's change waiting for a person. */
export const PROPOSAL_HEADING = 'An AI agent proposes a change';

/** Under a proposal the page moved past: only Decline is offered. */
export const PROPOSAL_STALE_TEXT =
  'The page changed after the agent proposed this, so it can no longer be applied. Decline it, and ask the agent to read the page again.';

export const PROPOSAL_STATUS_LABELS: Record<ProposalStatus, string> = {
  proposed: 'Waiting for a person',
  approved: 'Approved',
  declined: 'Declined',
  stale: 'Page changed',
  expired: 'Expired',
};

/**
 * The sections the proposed change would leave: at most 10 titles and how many more; "" when Edit Guard
 * could not read the proposed body's structure.
 */
export function proposalKeepsText(keeps: readonly string[] | undefined, total: number | undefined): string {
  if (keeps === undefined) return '';
  if (!keeps.length) return 'It would leave no sections.';
  const more = (total ?? keeps.length) - keeps.length;
  return `It would leave these sections: ${keeps.join(', ')}${more > 0 ? `, and ${more} more` : ''}`;
}

/** Heading above what the proposed page would say. */
export const PREVIEW_HEADING = 'What the page would say';
/** The card shows at most this many lines of the preview; the rest counts as not shown. */
export const PREVIEW_LINES = 60;

/**
 * What the proposed page would say, for the card: at most PREVIEW_LINES lines and how much is not shown
 * ("and 2,700 more characters": what the stored cut left out plus the lines past the cap, line breaks
 * included), or one sentence when there is nothing to quote: an empty page, a page left with only
 * images or macros, or a proposal stored before previews existed.
 */
export function proposalPreviewCopy(p: ProposalPreview | undefined): { lines: string[]; more: string } | { message: string } {
  if (p === undefined) return { message: 'A preview is not available for this proposal.' };
  if (p.total === 0) {
    return { message: p.embeds > 0 ? 'The page would have no text, only images or macros.' : 'The page would be empty.' };
  }
  const lines = p.text.split('\n').slice(0, PREVIEW_LINES);
  const left = p.total - lines.join('\n').length;
  return {
    lines,
    more: left > 0 ? `and ${left.toLocaleString('en-US')} more character${left === 1 ? '' : 's'}` : '',
  };
}

/**
 * How a proposal ended: the words before the person for an approval or a decline ("Approved by"), or a
 * full sentence when no person decided; "" while it waits.
 */
export function proposalOutcomeText(p: { status: ProposalStatus; appliedVersion?: number }): string {
  switch (p.status) {
    case 'approved':
      return 'Approved by';
    case 'declined':
      return 'Declined by';
    case 'stale':
      return 'Could not be applied: the page changed after the agent proposed it.';
    case 'expired':
      return 'Expired: nobody decided within 7 days.';
    default:
      return '';
  }
}

/**
 * The Keep button: for an agent's confirmed change that Edit Guard put back, a person keeps the agent's
 * change (the agent proposes, a person decides); for anyone else's edit, the edit.
 */
export const keepLabel = (i: { agentReason?: string }): string =>
  i.agentReason !== undefined ? "Keep the agent's change" : 'Keep the edit instead';

/** Under an agent's change that Edit Guard put back until a person decides (records made before 6.3.0). */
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
      'Normal: flag an edit that removes half of the text, 1 section with 35% of the text, 2 sections with a ' +
      'quarter of the text, or 3 headings, tables, images or macros (2 links count as one)',
  },
  {
    name: 'sensitivity',
    value: 'strict',
    label:
      'Strict: flag an edit that removes 30% of the text, 1 section with 15% of the text, or 2 headings, tables, ' +
      'images or macros (2 links count as one)',
  },
];

/** Under the sensitivity choices: the rules both levels share, and what never counts as removed. */
export const SENSITIVITY_HELP =
  'At both levels, an edit is flagged too when it removes every table, or every image of a page that had 2 or ' +
  'more, or a code block with content. A table counts as removed only when the page has fewer tables and its ' +
  'words are gone, so editing a table that stays, or turning one into a list, is not flagged. A heading counts ' +
  'as removed when the page has fewer headings and its title, or the text under it, is gone, so renaming a ' +
  'heading or turning it into bold text is not flagged. Replacing text with the same amount of other text is not flagged at either level.';
