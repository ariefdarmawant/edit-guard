import { InvocationError, InvocationErrorCode } from '@forge/events';
import { ForgeKvsAPIError, ForgeKvsError } from '@forge/kvs';
import * as confluence from '../confluence/client';
import { ConfluenceError, isRefusal } from '../confluence/client';
import { scoreEdit, wipeShaped, type Level } from '../score/damage';
import {
  createKvsStore,
  type Incident,
  type IncidentStore,
  type SpaceSettings,
} from '../store/incidents';
import { CAP_COMMENT_TTL_SECONDS, CAP_NOTE, capClaimId, restoreCapReached } from './cap';
import { isOwnWrite } from './markers';
import { commentBody, sharesCapComment, shouldComment, type CommentKind } from './notify';
import { RESTORE_PREFIX, restoreIncident, type RestoreOutcome } from './restore';
import { isTransient, realSleep, retrier, type Retry, type Sleep } from './retry';

export type GuardDeps = {
  client: Pick<typeof confluence, 'getPageVersion' | 'getCurrent' | 'restoreVersion' | 'createFooterComment'>;
  store: IncidentStore;
  sleep?: Sleep;
};

type PageEvent = {
  eventType?: string;
  eventCreatedDate?: string;
  pageId: string;
  version: number;
  /** A number in the event payload; stored as a string to match the v2 API (docs/spikes.md S1). */
  spaceId?: string;
  editorId?: string;
  /** `atlassian` for a person, `app` for an app account. */
  editorType?: string;
  /** Incident time: the event's own timestamp, so a redelivered event yields the same record. */
  at?: string;
  /** How often Forge has redelivered this event at the app's request (`retryContext.retryCount`). */
  retryCount: number;
};

const str = (v: unknown): string | undefined =>
  typeof v === 'string' && v !== '' ? v : typeof v === 'number' ? String(v) : undefined;
const date = (v: unknown): string | undefined => {
  const s = str(v);
  return s !== undefined && !Number.isNaN(Date.parse(s)) ? s : undefined;
};

/** Reads only the fields named in docs/spikes.md S1; never keeps the rest (it holds a context token). */
function parse(event: unknown): PageEvent | undefined {
  const e = (event ?? {}) as Record<string, any>;
  const pageId = str(e.content?.id);
  const version = e.content?.version?.number;
  if (!pageId || !Number.isInteger(version)) return undefined;
  return {
    eventType: str(e.eventType),
    eventCreatedDate: str(e.eventCreatedDate),
    pageId,
    version,
    spaceId: str(e.content?.space?.id),
    editorId: str(e.content?.version?.by?.accountId),
    editorType: str(e.content?.version?.by?.accountType),
    at: date(e.eventCreatedDate) ?? date(e.content?.version?.when),
    retryCount: Number.isInteger(e.retryContext?.retryCount) ? e.retryContext.retryCount : 0,
  };
}

/*
 * Redelivery (developer.atlassian.com/platform/forge/events-reference/product_events/, "Retry Atlassian
 * app events"): a trigger that returns an InvocationError gets the same event again after `retryAfter`
 * seconds, at most four times, with `retryContext.retryCount` set. Edit Guard asks for it only while
 * nothing is recorded, so a burst of Confluence or KVS failures cannot leave a wipe unrecorded. Once the
 * incident exists it stays open for a person instead, as before.
 */
export const MAX_REDELIVERIES = 4;
/** Forge lowers a longer `retryAfter` to this. */
export const MAX_REDELIVERY_DELAY_S = 900;
const REDELIVERY_BASE_S = 30;

/**
 * A failure that may pass: a 429 or 5xx (already retried within the budget), or an error that is no
 * answer at all from Confluence or KVS (the call itself failed). A definite answer (403, 404, a KVS
 * validation error, a malformed response) would only come back the same.
 */
const mayPass = (err: unknown) =>
  isTransient(err) || !(err instanceof ConfluenceError || err instanceof ForgeKvsError);

/** Seconds until redelivery: Confluence's Retry-After when it sent one, else 30, 60, 120, 240. */
function redeliveryDelay(err: unknown, retryCount: number): number {
  const ms = err instanceof ConfluenceError ? err.retryAfterMs : undefined;
  const s = ms !== undefined ? Math.ceil(ms / 1000) : REDELIVERY_BASE_S * 2 ** retryCount;
  return Math.min(Math.max(s, 1), MAX_REDELIVERY_DELAY_S);
}

type Action =
  | 'invalid-event'
  | 'first-version'
  | 'own-restore'
  | 'prefix-without-marker'
  | 'ignored'
  | 'flagged'
  | 'duplicate'
  | 'auto-restored'
  | 'restored-not-recorded'
  | 'changed-since'
  | 'restore-raced'
  | 'error';

type Line = {
  pageId?: string;
  version?: number;
  level?: Level;
  action: Action;
  /** The edit is a destructive change an agent confirmed through an Edit Guard tool. */
  agent?: true;
  /** The page hit the restore cap, so this wipe was flagged instead of restored (src/guard/cap.ts). */
  capped?: true;
  restoredVersion?: number;
  newerVersion?: number;
  undoVersion?: number;
  /** The page comment that tells the editor: posted, failed, or already posted by another copy. */
  notify?: 'posted' | 'failed' | 'duplicate';
  /** HTTP or KVS status of a failed comment, when there was one. */
  notifyStatus?: number;
};

/** What the trigger returns: nothing, or Forge's request to deliver the event again. */
export type TriggerResult = ReturnType<typeof redeliver> | undefined;
const redeliver = (retryAfter: number, err: unknown) =>
  new InvocationError({
    retryAfter,
    retryReason:
      err instanceof ConfluenceError && err.status === 429
        ? InvocationErrorCode.FUNCTION_UPSTREAM_RATE_LIMITED
        : InvocationErrorCode.FUNCTION_RETRY_REQUEST,
  });

/** One structured line per handled event. No page content, excerpts, tokens or e-mails. */
const info = (line: Line) => console.log(JSON.stringify(line));

/** The log line for a restore outcome. It never claims a status the incident does not have. */
function outcomeLine(o: RestoreOutcome): Pick<Line, 'action' | 'restoredVersion' | 'newerVersion' | 'undoVersion'> {
  switch (o.kind) {
    case 'restored':
      return o.recorded
        ? { action: 'auto-restored' }
        : { action: 'restored-not-recorded', restoredVersion: o.restoredVersion };
    case 'changed-since':
      return { action: 'changed-since' };
    case 'raced':
      return {
        action: 'restore-raced',
        restoredVersion: o.restoredVersion,
        newerVersion: o.newerVersion,
        undoVersion: o.undoVersion,
      };
  }
}

/**
 * A redelivered event continues an auto-restore that a crash interrupted, and the trigger restores a wipe
 * an agent's tool recorded first (an agent's confirmed wipe is restored like any other). A wipe flagged at
 * the restore cap stays for a person.
 */
const unfinishedAutoRestore = (i: Incident, s: SpaceSettings) =>
  i.status === 'open' &&
  i.report.level === 'wipe' &&
  i.restoredVersion === undefined &&
  !i.restoreCapped &&
  s.autoRestore;

const statusOf = (err: unknown): number | undefined =>
  err instanceof ConfluenceError
    ? err.status
    : err instanceof ForgeKvsAPIError
      ? err.responseDetails.status
      : undefined;

/** Which comment an outcome calls for: the page is back, a person must look, or none. */
function commentFor(o: RestoreOutcome): CommentKind | undefined {
  if (!o.recorded) return undefined; // a person decided meanwhile; they need no comment
  return o.kind === 'restored' ? 'restored' : 'flagged';
}

/**
 * Posts the page comment that mentions the editor, if the space's comments setting allows this kind
 * (shouldComment), at most once per incident (a KVS claim taken before
 * posting, so a redelivered or duplicate event never posts twice), and at most once per page per hour for
 * wipes flagged at the restore cap. As the app. Keeps the comment's id and body, so a person's decision can
 * be added to it later (src/ui/resolvers.ts). Never throws: a failed comment must not fail or undo the
 * restore, so it only shows in the log line.
 */
export async function notifyEditor(
  kind: CommentKind,
  incident: Incident,
  settings: SpaceSettings,
  { client, store }: { client: Pick<typeof confluence, 'createFooterComment'>; store: IncidentStore },
  retry: Retry,
): Promise<Pick<Line, 'notify' | 'notifyStatus'>> {
  if (!shouldComment(settings.comments, kind, incident)) return {};
  try {
    if (!(await retry(() => store.claimNotification(incident.id)))) return { notify: 'duplicate' };
    if (sharesCapComment(incident)) {
      const first = await retry(() => store.claimNotification(capClaimId(incident.pageId), CAP_COMMENT_TTL_SECONDS));
      if (!first) return { notify: 'duplicate' };
    }
    // Only a 429 is retried: after a 5xx or a timeout the comment may have been posted.
    const rateLimited = (e: unknown) => e instanceof ConfluenceError && e.status === 429;
    const body = commentBody(kind, incident);
    const posted = await retry(() => client.createFooterComment(incident.pageId, body, 'app'), rateLimited);
    // Best effort: without the reference the comment only misses its follow-up line.
    await store.putComment(incident.id, { id: posted.id, version: posted.version ?? 1, body }).catch((e) =>
      console.error(
        JSON.stringify({
          action: 'comment-ref',
          pageId: incident.pageId,
          version: incident.version,
          result: 'error',
          errorKind: e instanceof Error ? e.name : typeof e,
          status: statusOf(e),
        }),
      ),
    );
    return { notify: 'posted' };
  } catch (err) {
    return { notify: 'failed', notifyStatus: statusOf(err) };
  }
}

let defaultStore: IncidentStore | undefined;
const defaults = (): GuardDeps => ({ client: confluence, store: (defaultStore ??= createKvsStore()) });

/**
 * Trigger handler for `avi:confluence:updated:page` and `avi:confluence:snapshotted:page`.
 * Scores the edit against the previous version, records damaging edits, and auto-restores wipes.
 * Safe to run more than once for the same event. Returns a redelivery request when it failed before
 * recording anything and the failure may pass (see MAX_REDELIVERIES).
 */
export async function onPageUpdate(event: unknown, deps: GuardDeps = defaults()): Promise<TriggerResult> {
  const e = parse(event);
  if (!e) {
    info({ action: 'invalid-event' });
    return;
  }
  const { pageId, version } = e;
  if (version < 2) {
    info({ pageId, version, action: 'first-version' });
    return;
  }

  const { client, store } = deps;
  const retry = retrier(deps.sleep ?? realSleep);
  let level: Level | undefined;
  // True once an incident for this edit exists, whoever wrote it. From then on a failure leaves it
  // open for a person rather than asking for the event again.
  let recorded = false;
  try {
    const [cur, prev] = await Promise.allSettled([
      retry(() => client.getPageVersion(pageId, version, 'app')),
      retry(() => client.getPageVersion(pageId, version - 1, 'app')),
    ]);
    if (cur.status === 'rejected') throw cur.reason;
    // Loop guard: the event carries no message, so it is read from the version itself (S3). The prefix
    // alone proves nothing (anyone can type it): only a version Edit Guard marked before writing is skipped.
    if (cur.value.message.startsWith(RESTORE_PREFIX)) {
      const message = cur.value.message;
      const author = { accountId: cur.value.authorId || e.editorId, accountType: e.editorType };
      if (await retry(() => isOwnWrite(store, pageId, version, message, author))) {
        info({ pageId, version, level: 'ignore', action: 'own-restore' });
        return;
      }
      info({ pageId, version, action: 'prefix-without-marker' });
    }
    if (prev.status === 'rejected') throw prev.reason;

    const spaceId = e.spaceId ?? cur.value.spaceId;
    const settings = await retry(() => store.getSettings(spaceId));
    const report = scoreEdit(prev.value.storage, cur.value.storage, settings.sensitivity);
    level = report.level;
    if (level === 'ignore') {
      info({ pageId, version, level, action: 'ignored' });
      return;
    }

    let incident: Incident = {
      id: `${pageId}:${version}`,
      pageId,
      spaceId,
      version,
      prevVersion: version - 1,
      editorId: e.editorId ?? cur.value.authorId,
      // Handling time only when the event has no usable timestamp: a record with a slightly
      // different time beats no record (put() rejects an invalid date) and a wipe left in place.
      at: e.at ?? new Date().toISOString(),
      report,
      status: 'open',
    };
    // A destructive write an agent confirmed through an Edit Guard tool: the tool stored its intent before
    // writing. The reason is recorded, and the write is handled like anyone's: the agent proposes, a person
    // decides (a wipe is put back until a person keeps it).
    const intent = await retry(() => store.getIntent(incident.id));
    if (intent && (intent.accountId === undefined || intent.accountId === incident.editorId)) {
      incident = { ...incident, agentReason: intent.reason };
      // An agent's confirmed change is never lowered: a wipe left as a short note or a content-from-
      // elsewhere macro is held as a wipe (the marks stay, so the card still says what it was).
      if (wipeShaped(report) && report.level !== 'wipe') {
        incident = { ...incident, report: { ...report, level: 'wipe' } };
        level = 'wipe';
      }
    }
    // The restore cap: a page put back RESTORE_CAP times within the hour is in a restore war, so this
    // wipe goes to a person. Never for an agent's confirmed change: capping it would leave the agent's
    // wipe in place. A failed count must not leave a wipe in place, so it reads as not reached.
    const capped =
      level === 'wipe' &&
      settings.autoRestore &&
      incident.agentReason === undefined &&
      (await retry(() => restoreCapReached(store, pageId)).catch(() => false));
    if (capped) incident = { ...incident, restoreCapped: true, note: CAP_NOTE };
    // put() is idempotent by id (FAIL_IF_EXISTS, then a re-read), so retrying it is safe.
    const stored = await retry(() => store.put(incident));
    recorded = true;
    if (!stored) {
      const existing = await retry(() => store.get(incident.id));
      if (!existing || !unfinishedAutoRestore(existing, settings)) {
        // Still open: an agent's tool recorded it first, or a copy crashed before telling the editor. The
        // notification claim keeps it to one comment per incident.
        const notified =
          existing?.status === 'open' ? await notifyEditor('flagged', existing, settings, deps, retry) : {};
        info({ pageId, version, level, action: 'duplicate', ...notified });
        return;
      }
      incident = existing;
      // Recorded by a crashed copy before the cap was reached: mark it now. Not an agent's change, which the
      // tool recorded (and then dropped the intent, so `capped` did not see the reason).
      if (capped && existing.agentReason === undefined && (await retry(() => store.update(incident.id, { restoreCapped: true, note: CAP_NOTE }, { expect: 'open' })))) {
        incident = { ...incident, restoreCapped: true, note: CAP_NOTE };
      }
    }
    const tags: Pick<Line, 'agent' | 'capped'> = {
      ...(incident.agentReason !== undefined ? { agent: true } : {}),
      ...(incident.restoreCapped ? { capped: true } : {}),
    };

    if (incident.report.level !== 'wipe' || !settings.autoRestore || incident.restoreCapped) {
      const notified = await notifyEditor('flagged', incident, settings, deps, retry);
      info({ pageId, version, level, action: 'flagged', ...tags, ...notified });
      return;
    }
    // Two copies of one event can both get here (put() lost by one, incident still open). Only the
    // claim holder restores; the landed-restore check in restoreIncident is the second guard.
    // claimRestore() throws only when no claim exists, so a retry cannot take a claim twice.
    if (!(await retry(() => store.claimRestore(incident.id)))) {
      info({ pageId, version, level, action: 'duplicate' });
      return;
    }
    // The claim guards the restore while it runs. Once the outcome is recorded, give it back so a
    // person's Keep or Restore is not refused for the rest of the TTL; a late copy of this event then
    // stops at the status check. After a failure that may still land (a timeout, a 5xx), keep it until
    // it expires: releasing would let a second copy or a manual Restore restore again. After a refusal
    // (403/404) nothing was written, so it goes back at once. A failed release only means the TTL frees it.
    const release = () => store.releaseRestore(incident.id).catch(() => undefined);
    let outcome: RestoreOutcome;
    try {
      outcome = await restoreIncident(incident, 'app', 'auto', { client, store, retry });
    } catch (err) {
      if (isRefusal(err)) await release();
      throw err;
    }
    await release();
    // Every restore that wrote to the page counts towards the cap; best effort, like the comment.
    if (outcome.kind !== 'changed-since') await store.recordAutoRestore(pageId, incident.id).catch(() => undefined);
    const kind = commentFor(outcome);
    const told = outcome.kind === 'restored' ? { ...incident, restoredVersion: outcome.restoredVersion } : incident;
    const notified = kind ? await notifyEditor(kind, told, settings, deps, retry) : {};
    info({ pageId, version, level, ...outcomeLine(outcome), ...tags, ...notified });
  } catch (err) {
    // Not rethrown: transient errors were already retried, and a rethrow would only add a second,
    // unstructured log line (Forge documents no retry for a thrown error). A recorded incident stays
    // open for a person to restore; an unrecorded one asks for the event again while that may help.
    const again = !recorded && mayPass(err) && e.retryCount < MAX_REDELIVERIES;
    const redeliverInSeconds = again ? redeliveryDelay(err, e.retryCount) : undefined;
    console.error(
      JSON.stringify({
        eventType: e.eventType,
        eventCreatedDate: e.eventCreatedDate,
        pageId,
        version,
        level,
        action: 'error' satisfies Action,
        errorKind: err instanceof Error ? err.name : typeof err,
        status: statusOf(err),
        retryCount: e.retryCount || undefined,
        redeliverInSeconds,
      }),
    );
    return redeliverInSeconds === undefined ? undefined : redeliver(redeliverInSeconds, err);
  }
}
