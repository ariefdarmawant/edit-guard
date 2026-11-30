import * as confluence from '../confluence/client';
import { isNotWritten } from '../confluence/client';
import { lossSummary } from '../score/summary';
import { createKvsStore, type Incident, type IncidentStore, type Writer } from '../store/incidents';
import { markerFor, writerMatches } from './markers';
import { realSleep, retrier, type Retry, type Sleep } from './retry';

export { lossSummary };

/**
 * Every restore the app makes carries this prefix. The update handler skips a version that does only when
 * the write marker stored for that version matches its message and author (src/guard/markers.ts): anyone
 * can type the prefix.
 */
export const RESTORE_PREFIX = 'Restored by Edit Guard';
/**
 * Message of the restore that puts a newer edit back after Edit Guard's restore (version
 * `restoredVersion`) overwrote it. The version number keeps two undos on one page apart.
 */
export const undoMessage = (restoredVersion: number): string =>
  `${RESTORE_PREFIX} (undo of version ${restoredVersion}: a newer edit landed during the restore)`;

const NOTE_UNDONE =
  'A newer edit landed while Edit Guard was restoring, so the restore was undone and the newer edit is back.';
const NOTE_NOT_UNDONE =
  'A newer edit landed while Edit Guard was restoring, and more edits followed, so the restore was not undone. Check the page history.';

export type RestoreClient = Pick<typeof confluence, 'getCurrent' | 'restoreVersion'>;
export type RestoreDeps = {
  client: RestoreClient;
  store: IncidentStore;
  sleep?: Sleep;
  /** A retrier whose wait budget is shared with the caller's other calls. */
  retry?: Retry;
};

/**
 * What a restore attempt did. `recorded` is false when the incident's status write was refused (a
 * person decided meanwhile) or the incident is gone, so the caller never reports a status it lacks.
 */
export type RestoreOutcome =
  | { kind: 'restored'; restoredVersion: number; recorded: boolean }
  | { kind: 'changed-since'; recorded: boolean }
  | {
      /** An edit landed between the latest-version check and the restore, which overwrote it. */
      kind: 'raced';
      restoredVersion: number;
      newerVersion: number;
      /** The version that put the newer edit back; absent when yet another edit made undoing unsafe. */
      undoVersion?: number;
      recorded: boolean;
    };

/** Deterministic for an incident, so a retried restore can recognise one that already landed. */
export const restoreMessage = (i: Pick<Incident, 'version' | 'report'>): string =>
  `${RESTORE_PREFIX} (edit ${i.version} removed ${lossSummary(i.report)})`;

/**
 * Restores `target` only while `latest` is the page's latest version, retried as one step. Undefined:
 * `latest` is stale, so a person should look.
 *
 * Before the write it stores a write marker for version `latest + 1` (message and writer: the app's own
 * account for `as: 'app'`, user `by` for `as: 'user'`); no marker, no write. Once Confluence answers, or
 * the write is found behind a lost response, the marker is bound to the version written and its author. It is dropped when no write can have
 * landed (none was sent, or every one was answered 4xx); after a 5xx or timeout it stays for its TTL.
 *
 * A newer latest version carrying `message` is taken as this write having landed behind a lost response
 * only when this call sent a write that may have landed or a marker exists for that version, and its
 * author is the expected writer. Anyone can write that message, so otherwise it is "changed since".
 */
async function restoreOverLatest(
  { client, store }: Pick<RestoreDeps, 'client' | 'store'>,
  retry: Retry,
  pageId: string,
  latest: number,
  target: number,
  message: string,
  as: 'app' | 'user',
  by?: string,
): Promise<number | undefined> {
  const writer: Writer = as;
  const expected = latest + 1;
  let marked = false;
  let mayHaveLanded = false;
  const dropMarker = async () => {
    if (marked && !mayHaveLanded) await store.deleteWriteMarker(pageId, expected).catch(() => undefined);
  };
  let out: number | undefined;
  try {
    out = await retry(async () => {
      const cur = await client.getCurrent(pageId, as);
      if (cur.version > latest && cur.message === message) {
        const sent = mayHaveLanded || (await markerFor(store, pageId, cur.version, message)) !== undefined;
        const ours = sent && (await writerMatches(store, { writer, accountId: by }, { accountId: cur.authorId }));
        if (!ours) return undefined;
        // The write landed behind a lost response, possibly after a raced edit: bind the marker this call
        // stored to the version that holds the write, as after a normal answer.
        if (marked) {
          const res = { newVersion: cur.version, authorId: cur.authorId };
          await bindMarker(store, pageId, expected, res, message, writer, by, as);
        }
        return cur.version;
      }
      if (cur.version !== latest) return undefined;
      if (!marked) {
        const accountId = as === 'app' ? await store.getAppAccountId() : by;
        await store.putWriteMarker(pageId, expected, { message, writer, accountId });
        marked = true;
      }
      let res: Awaited<ReturnType<RestoreClient['restoreVersion']>>;
      try {
        res = await client.restoreVersion(pageId, target, message, as);
      } catch (e) {
        if (!isNotWritten(e)) mayHaveLanded = true;
        throw e;
      }
      await bindMarker(store, pageId, expected, res, message, writer, by, as);
      return res.newVersion;
    });
  } catch (e) {
    await dropMarker();
    throw e;
  }
  if (out === undefined) await dropMarker();
  return out;
}

/**
 * After a write landed: remember the app's account (from its own restore), and move the marker to the
 * version actually written with its actual author. Best effort: the write has landed, so a failure here
 * must not make the caller retry it.
 */
async function bindMarker(
  store: RestoreDeps['store'],
  pageId: string,
  expected: number,
  res: { newVersion: number; authorId?: string; authorType?: string },
  message: string,
  writer: Writer,
  by: string | undefined,
  as: 'app' | 'user',
): Promise<void> {
  try {
    if (as === 'app' && res.authorType === 'app' && res.authorId) {
      if ((await store.getAppAccountId()) !== res.authorId) await store.setAppAccountId(res.authorId);
    }
    const accountId = res.authorId ?? by;
    const current = await store.getWriteMarker(pageId, expected);
    if (res.newVersion !== expected) {
      await store.putWriteMarker(pageId, res.newVersion, { message, writer, accountId });
      await store.deleteWriteMarker(pageId, expected);
    } else if (accountId && current?.accountId !== accountId) {
      await store.putWriteMarker(pageId, expected, { message, writer, accountId });
    }
  } catch {
    // Without the binding the marker still names the writer kind; the trigger falls back to that.
  }
}

/** Who resolved an incident and when, for a person's or agent's decision; nothing for Edit Guard's own. */
const resolution = (by: string | undefined) => ({ resolvedBy: by, resolvedAt: new Date().toISOString() });

let defaultStore: IncidentStore | undefined;
const defaults = (): RestoreDeps => ({ client: confluence, store: (defaultStore ??= createKvsStore()) });

/**
 * The restore path with its full outcome; callers that log per event use this. Puts `prevVersion` back
 * as a new version only while the damaged version is the latest. The v1 restore has no expected-version
 * guard, so an edit can still land between the check and the write: the returned version number shows
 * it, and the restore is then undone at once by restoring the newer edit, never leaving it overwritten.
 * Status writes are guarded with the status the caller saw, so a person's concurrent decision wins.
 */
export async function restoreIncident(
  incident: Incident,
  as: 'app' | 'user',
  how: 'auto' | 'manual',
  deps: RestoreDeps = defaults(),
  /** Account id of the person (or agent's user) who asked for a manual restore. */
  by?: string,
): Promise<RestoreOutcome> {
  const { store } = deps;
  const retry = deps.retry ?? retrier(deps.sleep ?? realSleep);
  const write = async (patch: Partial<Incident>) =>
    Boolean(await store.update(incident.id, patch, { expect: incident.status }));

  const restoredVersion = await restoreOverLatest(
    deps,
    retry,
    incident.pageId,
    incident.version,
    incident.prevVersion,
    restoreMessage(incident),
    as,
    by,
  );
  if (restoredVersion === undefined) {
    return { kind: 'changed-since', recorded: await write({ status: 'changed-since' }) };
  }
  if (restoredVersion === incident.version + 1) {
    const patch: Partial<Incident> =
      how === 'auto'
        ? { status: 'auto-restored', restoredVersion }
        : { status: 'restored', restoredVersion, ...resolution(by) };
    return { kind: 'restored', restoredVersion, recorded: await write(patch) };
  }

  // Versions landed between the check and the restore; the newest of them is the one just before ours.
  const newerVersion = restoredVersion - 1;
  const undoVersion = await restoreOverLatest(
    deps,
    retry,
    incident.pageId,
    restoredVersion,
    newerVersion,
    undoMessage(restoredVersion),
    as,
    by,
  );
  const recorded = await write({
    status: 'changed-since',
    note: undoVersion === undefined ? NOTE_NOT_UNDONE : NOTE_UNDONE,
  });
  return { kind: 'raced', restoredVersion, newerVersion, undoVersion, recorded };
}

/**
 * The one restore path for single restores (Task 5's button, MCP `restore_page`). Same behaviour as
 * `restoreIncident`; logs one structured line when the outcome needs a look (a race, or a status write
 * that was refused), since these callers have no per-event line of their own.
 */
export async function restoreIfLatest(
  incident: Incident,
  as: 'app' | 'user',
  how: 'auto' | 'manual',
  deps: RestoreDeps = defaults(),
  by?: string,
): Promise<{ status: 'restored'; restoredVersion: number } | { status: 'changed-since' }> {
  const out = await restoreIncident(incident, as, how, deps, by);
  const base = { pageId: incident.pageId, version: incident.version };
  if (out.kind === 'raced') {
    const { restoredVersion, newerVersion, undoVersion } = out;
    console.log(JSON.stringify({ ...base, action: 'restore-raced', restoredVersion, newerVersion, undoVersion }));
  } else if (out.kind === 'restored' && !out.recorded) {
    console.log(JSON.stringify({ ...base, action: 'restored-not-recorded', restoredVersion: out.restoredVersion }));
  }
  return out.kind === 'restored' ? { status: 'restored', restoredVersion: out.restoredVersion } : { status: 'changed-since' };
}

/** Message of the restore that puts a damaging edit back on request ("Keep the edit instead"). */
export const keepMessage = (version: number): string => `${RESTORE_PREFIX} (kept edit ${version} on request)`;

export type KeepOutcome =
  | { kind: 'kept'; keptVersion: number; recorded: boolean }
  /** Edit Guard's restore is no longer the latest version; nothing was written. */
  | { kind: 'changed-since' }
  /** An edit landed between the check and the write; the keep was undone so that edit is latest again. */
  | { kind: 'raced'; keptVersion: number; newerVersion: number; undoVersion?: number };

/**
 * "Keep the edit instead": restores the damaged version (`incident.version`) over Edit Guard's own
 * restore, only while that restore is still the latest version, and marks the incident `kept`. The
 * message carries RESTORE_PREFIX, so the trigger does not flag or restore it again. Same race handling
 * as `restoreIncident`; on a race the incident keeps its status, since Edit Guard's restore (with a
 * newer edit on top) is what the page shows again.
 */
export async function keepIncident(
  incident: Incident,
  as: 'app' | 'user',
  deps: RestoreDeps,
  /** Account id of the person who chose Keep. */
  by?: string,
): Promise<KeepOutcome> {
  const { store } = deps;
  const latest = incident.restoredVersion;
  if (latest === undefined) throw new Error(`incident ${incident.id} has no restore to undo`);
  const retry = deps.retry ?? retrier(deps.sleep ?? realSleep);

  const keptVersion = await restoreOverLatest(
    deps,
    retry,
    incident.pageId,
    latest,
    incident.version,
    keepMessage(incident.version),
    as,
    by,
  );
  if (keptVersion === undefined) return { kind: 'changed-since' };
  if (keptVersion === latest + 1) {
    const recorded = Boolean(
      await store.update(incident.id, { status: 'kept', ...resolution(by) }, { expect: incident.status }),
    );
    return { kind: 'kept', keptVersion, recorded };
  }
  const newerVersion = keptVersion - 1;
  const undoVersion = await restoreOverLatest(
    deps,
    retry,
    incident.pageId,
    keptVersion,
    newerVersion,
    undoMessage(keptVersion),
    as,
    by,
  );
  return { kind: 'raced', keptVersion, newerVersion, undoVersion };
}
