import type { IncidentStore } from '../store/incidents';

/*
 * The restore cap: a page Edit Guard keeps putting back is in a restore war (a person or agent who keeps
 * wiping it). After RESTORE_CAP auto-restores of one page within AUTO_RESTORE_WINDOW_SECONDS, the next
 * wipe is flagged for a person instead of restored. Pure apart from the store it is given (no runtime
 * import of the store, so the comment text can use it).
 */

export const RESTORE_CAP = 3;
/** How long an auto-restore counts towards the cap; the store keeps each record this long. */
export const AUTO_RESTORE_WINDOW_SECONDS = 3600;
export const CAP_NOTE = `Edit Guard stopped restoring this page after ${RESTORE_CAP} restores in an hour.`;
/** At most one cap comment per page while the window lasts. */
export const CAP_COMMENT_TTL_SECONDS = AUTO_RESTORE_WINDOW_SECONDS;
export const capClaimId = (pageId: string): string => `cap:${pageId}`;

/** Whether the page has had RESTORE_CAP auto-restores within the window. */
export async function restoreCapReached(
  store: Pick<IncidentStore, 'autoRestoresSince'>,
  pageId: string,
  now = Date.now(),
): Promise<boolean> {
  return (await store.autoRestoresSince(pageId, now - AUTO_RESTORE_WINDOW_SECONDS * 1000)) >= RESTORE_CAP;
}
