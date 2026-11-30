import { lossSummary } from '../score/summary';
import type { CommentsSetting, Incident } from '../store/incidents';

/* Pure: the page comment Edit Guard posts so the editor hears about it. No @forge/api import. */

export type CommentKind = 'restored' | 'flagged';

/** Whether a space's comments setting allows this comment: after an auto-restore, on a flag, or never. */
export function shouldComment(setting: CommentsSetting, kind: CommentKind): boolean {
  if (setting === 'off') return false;
  return setting === 'all' || kind === 'restored';
}

const escapeXml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

/** " by @editor" as a storage-format mention, which Confluence turns into a notification; "" if unknown. */
const byEditor = (accountId: string): string =>
  accountId ? ` by <ac:link><ri:user ri:account-id="${escapeXml(accountId)}" /></ac:link>` : '';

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
  const text =
    kind === 'restored'
      ? `${putBack(i)} Edit ${i.version}${by} removed ${lost}. ` +
        'If that was on purpose, open Edit Guard on this page and choose Keep the edit instead.'
      : `Edit Guard flagged edit ${i.version}${by}: it removed ${lost}. Review it from Edit Guard on this page.`;
  return `<p>${text}</p>`;
}
