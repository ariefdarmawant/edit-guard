import { lossSummary } from '../score/summary';
import type { CommentsSetting, Incident } from '../store/incidents';
import { CAP_NOTE } from './cap';

/* Pure: the page comment Edit Guard posts so the editor hears about it. No @forge/api import. */

export type CommentKind = 'restored' | 'flagged';

type Told = Pick<Incident, 'agentReason' | 'report' | 'restoreCapped'>;

/** An agent's confirmed change, or a wipe lowered to a flag (short note, content from elsewhere). */
const lowered = (i: Told): boolean =>
  i.agentReason !== undefined || i.report.stub === true || i.report.elsewhere === true;

/**
 * Edits Edit Guard always tells the editor about, whatever the comments setting short of off: an agent's
 * confirmed change (a person decides on it), a wipe lowered to a flag (a short note, or a macro that shows
 * content from elsewhere), and a wipe left in place because the page hit the restore cap.
 */
const mustTell = (i: Told): boolean => lowered(i) || i.restoreCapped === true;

/**
 * Whether the comment shares the page's one cap comment per hour: only a plain wipe left at the restore
 * cap does. A lowered wipe or an agent's change is told on its own, so a war of plain wipes cannot hide it.
 */
export const sharesCapComment = (i: Told): boolean => i.restoreCapped === true && !lowered(i);

/**
 * Whether a space's comments setting allows this comment: after an auto-restore, on a flag, or never. An
 * incident that mustTell is commented on unless the setting is off.
 */
export function shouldComment(setting: CommentsSetting, kind: CommentKind, i?: Told): boolean {
  if (setting === 'off') return false;
  if (i && mustTell(i)) return true;
  return setting === 'all' || kind === 'restored';
}

const escapeXml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

/** A storage-format mention, which Confluence turns into a notification. */
const mention = (accountId: string): string => `<ac:link><ri:user ri:account-id="${escapeXml(accountId)}" /></ac:link>`;

/** " by @editor"; "" if unknown. */
const byEditor = (accountId: string): string => (accountId ? ` by ${mention(accountId)}` : '');

/** Names both versions when the restore's version is known, so history readers can match them. */
const putBack = (i: Incident): string =>
  i.restoredVersion === undefined
    ? 'Edit Guard put this page back.'
    : `Edit Guard put back version ${i.prevVersion} as version ${i.restoredVersion}.`;

const AGENT = ', made by an AI agent through Edit Guard';
const AGENT_INTENDED = 'The agent marked the change as intended and gave a reason';

/**
 * The comment body in storage format. It names the edit, mentions its editor and says what was removed in
 * counts only (lossSummary): never the removed text, section titles or an agent's reason, which only page
 * viewers may see in Edit Guard, while a comment can reach watchers and e-mail.
 */
export function commentBody(kind: CommentKind, i: Incident): string {
  const lost = escapeXml(lossSummary(i.report));
  const by = byEditor(i.editorId);
  const agent = i.agentReason !== undefined;
  let text: string;
  if (kind === 'restored') {
    text = agent
      ? `${putBack(i)} Edit ${i.version}${by}${AGENT}, removed ${lost}. ${AGENT_INTENDED}, so a person decides: ` +
        "open Edit Guard on this page and choose Keep the agent's change, or leave the page as it is."
      : `${putBack(i)} Edit ${i.version}${by} removed ${lost}. ` +
        'If that was on purpose, open Edit Guard on this page and choose Keep the edit instead.';
  } else {
    const what = i.report.stub
      ? `replaced the page with a short note, removing ${lost}`
      : i.report.elsewhere
        ? `replaced the page with a macro that shows content from elsewhere, removing ${lost}`
        : `removed ${lost}`;
    text =
      `Edit Guard flagged edit ${i.version}${by}${agent ? AGENT : ''}: it ${what}.` +
      (i.restoreCapped ? ` ${CAP_NOTE}` : '') +
      (agent ? ` ${AGENT_INTENDED}.` : '') +
      ' Review it from Edit Guard on this page.';
  }
  return `<p>${text}</p>`;
}

/** How a person or agent resolved an incident, for the line added to Edit Guard's comment. */
export type FollowUp =
  | { kind: 'kept' | 'dismissed'; version: number; by: string }
  | { kind: 'restored'; version: number; by: string; restoredVersion: number };

/** The one line added to the comment once the incident is resolved, in storage format. */
export function followUpLine(f: FollowUp): string {
  const who = mention(f.by);
  switch (f.kind) {
    case 'kept':
      return `<p>Update: edit ${f.version} was kept by ${who}.</p>`;
    case 'dismissed':
      return `<p>Update: edit ${f.version} was dismissed by ${who}.</p>`;
    case 'restored':
      return `<p>Update: edit ${f.version} was put back by ${who} (version ${f.restoredVersion}).</p>`;
  }
}
