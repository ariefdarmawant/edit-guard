import { messageHash, type IncidentStore, type WriteMarker, type Writer } from '../store/incidents';

/*
 * Write markers: how the trigger tells Edit Guard's own writes (restore, keep, undo) from anyone else's.
 * The restore prefix in a version message proves nothing, since anyone can type it. A version is Edit
 * Guard's own only when a marker exists for that page and version number, its message hash matches, and
 * the version's author is the writer the marker names: the app's own account for an auto-restore, the
 * clicking user for a manual restore or Keep.
 */

/** The author of a version as Confluence reports it. `accountType` comes from the event, when there is one. */
export type Author = { accountId?: string; accountType?: string };

/** Once the trigger has matched a marker, it is kept this long, so duplicate or redelivered events match too. */
export const CONFIRMED_MARKER_TTL_SECONDS = 3600;

/**
 * Whether `author` is the writer `m` names. The app's account id is learned from its first restore
 * (restoreVersion's `by`); until then an app marker matches an author whose account type is `app`. A user
 * write needs the clicking user's account id: a user marker without one matches no author (fails closed).
 */
export async function writerMatches(
  store: Pick<IncidentStore, 'getAppAccountId'>,
  m: { writer: Writer; accountId?: string },
  author: Author,
): Promise<boolean> {
  const expected = m.accountId ?? (m.writer === 'app' ? await store.getAppAccountId() : undefined);
  if (expected) return author.accountId === expected;
  return m.writer === 'app' && author.accountType === 'app';
}

/** The marker of `version` when it carries `message`; whether its author matches is a separate check. */
export async function markerFor(
  store: Pick<IncidentStore, 'getWriteMarker'>,
  pageId: string,
  version: number,
  message: string,
): Promise<WriteMarker | undefined> {
  const m = await store.getWriteMarker(pageId, version);
  return m && m.hash === messageHash(message) ? m : undefined;
}

/**
 * True when `version` of the page is Edit Guard's own write. A match extends the marker to
 * CONFIRMED_MARKER_TTL_SECONDS (best effort), and binds it to the author's account id if it had none.
 */
export async function isOwnWrite(
  store: Pick<IncidentStore, 'getWriteMarker' | 'putWriteMarker' | 'getAppAccountId'>,
  pageId: string,
  version: number,
  message: string,
  author: Author,
): Promise<boolean> {
  const m = await markerFor(store, pageId, version, message);
  if (!m || !(await writerMatches(store, m, author))) return false;
  await store
    .putWriteMarker(
      pageId,
      version,
      { message, writer: m.writer, accountId: m.accountId ?? author.accountId },
      CONFIRMED_MARKER_TTL_SECONDS,
    )
    .catch(() => undefined);
  return true;
}
