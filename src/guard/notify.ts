import { lossSummary } from '../score/summary';
import type { CommentsSetting, Incident } from '../store/incidents';
import type { Proposal } from '../store/proposals';
import { CAP_NOTE } from './cap';

/* Pure: the page comment Edit Guard posts so the editor hears about it. No @forge/api import. */

/**
 * `restored`: Edit Guard put the page back. `flagged`: a person must look. `left`: a wipe Edit Guard did
 * not put back because the space's automatic restore is off (see commentKind). `changed`: a wipe Edit
 * Guard did not put back because the page changed again before the auto-restore (or during it, and the
 * restore was undone so the newer edit is back).
 */
export type CommentKind = 'restored' | 'flagged' | 'left' | 'changed';

type Told = Pick<Incident, 'report' | 'restoreCapped'>;

/** A wipe lowered to a flag (short note, content from elsewhere). */
const lowered = (i: Told): boolean => i.report.stub === true || i.report.elsewhere === true;

/**
 * Edits Edit Guard always tells the editor about, whatever the comments setting short of off: a wipe
 * lowered to a flag (a short note, or a macro that shows content from elsewhere), and a wipe left in place
 * because the page hit the restore cap.
 */
const mustTell = (i: Told): boolean => lowered(i) || i.restoreCapped === true;

/**
 * Whether the comment shares the page's one cap comment per hour: only a plain wipe left at the restore
 * cap does. A lowered wipe is told on its own, so a war of plain wipes cannot hide it.
 */
export const sharesCapComment = (i: Told): boolean => i.restoreCapped === true && !lowered(i);

/**
 * Whether a space's comments setting allows this comment: after an auto-restore, on a flag, or never. An
 * incident that mustTell is commented on unless the setting is off.
 */
export function shouldComment(setting: CommentsSetting, kind: CommentKind, i?: Told): boolean {
  if (setting === 'off') return false;
  if (kind === 'left' || kind === 'changed' || (i && mustTell(i))) return true;
  return setting === 'all' || kind === 'restored';
}

/**
 * The comment a flagged incident gets: `left` for a wipe Edit Guard did not put back because automatic
 * restore is off in the space, so the editor always hears that the page stays emptied. A wipe left at the
 * restore cap keeps its own wording (and its shared cap comment); any other kind is unchanged.
 */
export function commentKind(kind: CommentKind, i: Told, autoRestore: boolean): CommentKind {
  return kind === 'flagged' && i.report.level === 'wipe' && !autoRestore && !i.restoreCapped ? 'left' : kind;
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

/**
 * The comment body in storage format. It names the edit, mentions its editor and says what was removed in
 * counts only (lossSummary): never the removed text or section titles, which only page viewers may see in
 * Edit Guard, while a comment can reach watchers and e-mail.
 */
export function commentBody(kind: CommentKind, i: Incident): string {
  const lost = escapeXml(lossSummary(i.report));
  const by = byEditor(i.editorId);
  let text: string;
  if (kind === 'restored') {
    text =
      `${putBack(i)} Edit ${i.version}${by} removed ${lost}. ` +
      'If that was on purpose, open Edit Guard on this page and choose Keep the edit instead.';
  } else if (kind === 'left') {
    text =
      `Edit ${i.version}${by} emptied this page or removed most of it (${lost}). ` +
      'Edit Guard did not put it back because automatic restore is off in this space. ' +
      'To put the page back, open Edit Guard on this page and choose Restore.';
  } else if (kind === 'changed') {
    // No Restore button here: Edit Guard does not restore over later edits (src/ui/byline.tsx).
    text =
      `Edit ${i.version}${by} emptied this page or removed most of it (${lost}). ` +
      'Edit Guard did not put it back because the page changed again before Edit Guard could restore it. ' +
      'Open Edit Guard on this page to compare the versions, and restore by hand if needed.';
  } else {
    const what = i.report.stub
      ? `replaced the page with a short note, removing ${lost}`
      : i.report.elsewhere
        ? `replaced the page with a macro that shows content from elsewhere, removing ${lost}`
        : `removed ${lost}`;
    text =
      `Edit Guard flagged edit ${i.version}${by}: it ${what}.` +
      (i.restoreCapped ? ` ${CAP_NOTE}` : '') +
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

/**
 * The comment posted when an agent's change is stored as a proposal: who ran the agent, what the change
 * would remove in counts only, and that nothing changed. Never the page text, the removed section titles,
 * the proposed body or the agent's reason (a comment can reach watchers and e-mail).
 */
export function proposalCommentBody(p: Pick<Proposal, 'accountId' | 'report'>): string {
  const who = p.accountId ? ` working for ${mention(p.accountId)}` : '';
  return (
    `<p>An AI agent${who} proposes a change to this page that would remove ${escapeXml(lossSummary(p.report))}. ` +
    'Nothing has been changed. Approve or decline it from Edit Guard on this page.</p>'
  );
}

/** How a proposal ended, for the line added to its comment. */
export type ProposalFollowUp =
  | { kind: 'approved'; by: string; version: number }
  | { kind: 'declined'; by: string }
  | { kind: 'stale' };

/** The one line added to a proposal's comment once it is decided, or found stale. */
export function proposalFollowUpLine(f: ProposalFollowUp): string {
  switch (f.kind) {
    case 'approved':
      return `<p>Update: approved by ${mention(f.by)}, now version ${f.version}.</p>`;
    case 'declined':
      return `<p>Update: declined by ${mention(f.by)}.</p>`;
    case 'stale':
      return '<p>Update: could not be applied because the page changed.</p>';
  }
}
