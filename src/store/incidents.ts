import { kvs, WhereConditions } from '@forge/kvs';
import type { DamageReport } from '../score/damage';

export type IncidentStatus =
  | 'open'
  | 'restored'
  | 'auto-restored'
  | 'kept'
  | 'dismissed'
  | 'changed-since';

export type Incident = {
  /** `${pageId}:${version}`. Deriving it from the edit makes recording idempotent. */
  id: string;
  pageId: string;
  spaceId: string;
  version: number;
  prevVersion: number;
  editorId: string;
  at: string;
  report: DamageReport;
  status: IncidentStatus;
  restoredVersion?: number;
  agentReason?: string;
  /** Why the status is what it is, when that is not obvious (for example a restore that raced an edit). */
  note?: string;
};

export type SpaceSettings = { autoRestore: boolean; sensitivity: 'normal' | 'strict' };

/**
 * A destructive write an agent confirmed through `safe-update-page`, stored under the incident id it
 * will have (`${pageId}:${baseVersion + 1}`) before the write is sent. The trigger reads it to record
 * that version with the agent's reason and never auto-restore it, whether it runs before or after the
 * tool records the incident itself.
 */
export type AgentIntent = {
  reason: string;
  /** The calling user, when the action context names one; the trigger then matches it to the editor. */
  accountId?: string;
  baseVersion: number;
  report: DamageReport;
  at: string;
};

export const DEFAULT_SETTINGS: SpaceSettings = { autoRestore: true, sensitivity: 'normal' };

export type UpdateOptions = {
  /** Status the caller believes the incident currently has. A mismatch refuses the update. */
  expect?: IncidentStatus;
};

export interface IncidentStore {
  /** Records a new incident. Returns false, leaving the stored one untouched, when the id already exists. */
  put(i: Incident): Promise<boolean>;
  get(id: string): Promise<Incident | undefined>;
  /**
   * Merges `patch` into an existing incident. `id`, `pageId`, `spaceId` are immutable and undefined
   * values are ignored. Returns the updated incident, undefined when it does not exist, and false when
   * refused: the status is not `opts.expect`, or the current status is terminal and the patch changes
   * the status without naming it in `opts.expect`.
   *
   * This is a re-read guard, not a transaction: another writer can still change the status between the
   * read and the write. The window is one KVS round trip; the guard stops stale handlers (a late
   * `changed-since`), not two simultaneous user clicks.
   */
  update(
    id: string,
    patch: Partial<Incident>,
    opts?: UpdateOptions,
  ): Promise<Incident | undefined | false>;
  /** Newest incident (by `at`) first. */
  listBySpace(spaceId: string, limit: number): Promise<Incident[]>;
  /** Newest incidents (by `at`) of every space. */
  listRecent(limit: number): Promise<Incident[]>;
  /**
   * One page of incidents, newest first, of one space or (without `spaceId`) of every space. Pass the
   * returned `cursor` to read the next page; it is undefined after the last one.
   */
  listPage(scope: { spaceId?: string }, limit: number, cursor?: string): Promise<IncidentPage>;
  /** Incidents of one page that still need a decision: `open` and `changed-since`. */
  openForPage(pageId: string): Promise<Incident[]>;
  /** Every incident of one page, newest (by `at`) first. */
  forPage(pageId: string): Promise<Incident[]>;
  getSettings(spaceId: string): Promise<SpaceSettings>;
  setSettings(spaceId: string, s: SpaceSettings): Promise<void>;
  /**
   * Takes the right to write to this incident's page (restore, keep, dismiss) for CLAIM_TTL_SECONDS.
   * Exactly one of several concurrent callers gets true. Holders release it once their outcome is
   * recorded, or after Confluence refused the write (403/404). After any other failure the claim stays
   * until it expires, since the write may still land; a crashed holder also blocks for at most that long.
   */
  claimRestore(id: string): Promise<boolean>;
  /**
   * Gives a claim back, so the next action on the incident is not refused for the rest of the TTL. Call
   * it only when no write of the holder can still land (see claimRestore).
   */
  releaseRestore(id: string): Promise<void>;
  /** Stores an agent intent for INTENT_TTL_SECONDS, replacing any earlier one for the same id. */
  putIntent(id: string, intent: AgentIntent): Promise<void>;
  getIntent(id: string): Promise<AgentIntent | undefined>;
  deleteIntent(id: string): Promise<void>;
}

export type IncidentPage = { incidents: Incident[]; cursor?: string };

export const CLAIM_TTL_SECONDS = 120;
/**
 * How long an agent intent waits for its version. API writes fire their event within seconds; the
 * margin covers delayed delivery (live-doc snapshots arrive about 10 minutes late, docs/spikes.md S1).
 */
export const INTENT_TTL_SECONDS = 1800;

const NEEDS_DECISION: ReadonlySet<IncidentStatus> = new Set(['open', 'changed-since']);
const TERMINAL: ReadonlySet<IncidentStatus> = new Set(['restored', 'auto-restored', 'kept', 'dismissed']);
const IMMUTABLE = ['id', 'pageId', 'spaceId'] as const;
const QUERY_PAGE = 100;

/** Applies the update rules shared by both stores. Returns the merged incident or false when refused. */
function applyPatch(cur: Incident, patch: Partial<Incident>, opts?: UpdateOptions): Incident | false {
  if (opts?.expect !== undefined && cur.status !== opts.expect) return false;
  if (patch.status !== undefined && TERMINAL.has(cur.status) && opts?.expect !== cur.status) return false;
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch)) {
    if (v !== undefined && !(IMMUTABLE as readonly string[]).includes(k)) clean[k] = v;
  }
  return { ...cur, ...clean } as Incident;
}

function assertSettings(s: unknown): asserts s is SpaceSettings {
  const o = s as Partial<SpaceSettings> | null;
  if (
    !o ||
    typeof o.autoRestore !== 'boolean' ||
    (o.sensitivity !== 'normal' && o.sensitivity !== 'strict')
  ) {
    throw new TypeError('invalid space settings: need autoRestore boolean and sensitivity normal|strict');
  }
}

function epochOf(i: Incident): number {
  const t = Date.parse(i.at);
  if (Number.isNaN(t)) throw new TypeError(`incident ${i.id}: "at" is not a valid date`);
  return t;
}

/** Newest first; the id breaks ties so the order is stable. */
const newestFirst = (a: Incident, b: Incident) => epochOf(b) - epochOf(a) || (a.id < b.id ? -1 : 1);

export function createMemoryStore(): IncidentStore {
  const incidents = new Map<string, Incident>();
  const settings = new Map<string, SpaceSettings>();
  const claims = new Map<string, number>();
  const intents = new Map<string, { intent: AgentIntent; until: number }>();
  const newest = (keep: (i: Incident) => boolean, limit: number, from = 0) =>
    [...incidents.values()]
      .filter(keep)
      .sort(newestFirst)
      .slice(from, from + limit)
      .map((i) => structuredClone(i));
  return {
    async put(i) {
      epochOf(i);
      if (incidents.has(i.id)) return false;
      incidents.set(i.id, structuredClone(i));
      return true;
    },
    async get(id) {
      const i = incidents.get(id);
      return i && structuredClone(i);
    },
    async update(id, patch, opts) {
      const cur = incidents.get(id);
      if (!cur) return undefined;
      const next = applyPatch(cur, patch, opts);
      if (next === false) return false;
      incidents.set(id, next);
      return structuredClone(next);
    },
    async listBySpace(spaceId, limit) {
      return newest((i) => i.spaceId === spaceId, limit);
    },
    async listRecent(limit) {
      return newest(() => true, limit);
    },
    async listPage({ spaceId }, limit, cursor) {
      const keep = (i: Incident) => spaceId === undefined || i.spaceId === spaceId;
      const from = Number(cursor ?? 0);
      const page = newest(keep, limit, from);
      const total = [...incidents.values()].filter(keep).length;
      return { incidents: page, cursor: from + limit < total ? String(from + limit) : undefined };
    },
    async openForPage(pageId) {
      return [...incidents.values()]
        .filter((i) => i.pageId === pageId && NEEDS_DECISION.has(i.status))
        .map((i) => structuredClone(i));
    },
    async forPage(pageId) {
      return [...incidents.values()]
        .filter((i) => i.pageId === pageId)
        .sort(newestFirst)
        .map((i) => structuredClone(i));
    },
    async getSettings(spaceId) {
      return { ...(settings.get(spaceId) ?? DEFAULT_SETTINGS) };
    },
    async setSettings(spaceId, s) {
      assertSettings(s);
      settings.set(spaceId, { ...s });
    },
    async claimRestore(id) {
      const now = Date.now();
      if ((claims.get(id) ?? 0) > now) return false;
      claims.set(id, now + CLAIM_TTL_SECONDS * 1000);
      return true;
    },
    async releaseRestore(id) {
      claims.delete(id);
    },
    async putIntent(id, intent) {
      intents.set(id, { intent: structuredClone(intent), until: Date.now() + INTENT_TTL_SECONDS * 1000 });
    },
    async getIntent(id) {
      const e = intents.get(id);
      return e && e.until > Date.now() ? structuredClone(e.intent) : undefined;
    },
    async deleteIntent(id) {
      intents.delete(id);
    },
  };
}

/*
 * KVS layout (no key is ever read, modified and written back, so parallel handlers cannot lose data):
 *   inc:<pageId>:<version>                         the incident
 *   space:<spaceId>:<invertedEpochMs>:<id>         one entry per incident, value = incident id
 *   recent:<invertedEpochMs>:<id>                  one entry per incident, value = incident id (all
 *                                                  spaces; incidents recorded before it existed have none)
 *   settings:<spaceId>                             SpaceSettings
 *   restore-claim:<pageId>:<version>               restore claim, FAIL_IF_EXISTS with a TTL; deleted by
 *                                                  its holder when done (see claimRestore)
 *   agent-intent:<pageId>:<version>                AgentIntent with a TTL (see AgentIntent)
 *
 * The space and recent keys are deterministic for an incident (derived from `at` and `id`), so writing it twice is a
 * harmless overwrite. invertedEpochMs = 9999999999999 - epoch ms, zero-padded to 13 digits, so
 * ascending key order is newest first.
 *
 * Query order: @forge/kvs ships no documentation of result ordering in its types or sources
 * (node_modules/@forge/kvs/out has no sort or order option) [unverified: the service is expected to
 * return ascending key order, and Task 1 should confirm it live]. listBySpace therefore sorts each
 * fetched page by key, which is correct whichever way the service orders within a page, and relies on
 * ascending order across pages only to stop early at `limit`.
 *
 * put(): the record write is atomic (FAIL_IF_EXISTS). The index-key writes follow and run on every put,
 * including a redelivered one that loses the race, so a crash between the writes is repaired by the
 * retry. kvs.transact() is not used: its set() takes no keyPolicy, so it cannot express "fail if
 * exists".
 */
const incKey = (id: string) => `inc:${id}`;
const settingsKey = (spaceId: string) => `settings:${spaceId}`;
const claimKey = (id: string) => `restore-claim:${id}`;
const intentKey = (id: string) => `agent-intent:${id}`;
const spacePrefix = (spaceId: string) => `space:${spaceId}:`;
const RECENT_PREFIX = 'recent:';
const MAX_EPOCH = 9_999_999_999_999;
const inverted = (i: Incident) => String(MAX_EPOCH - epochOf(i)).padStart(13, '0');
const spaceKey = (i: Incident) => `${spacePrefix(i.spaceId)}${inverted(i)}:${i.id}`;
const recentKey = (i: Incident) => `${RECENT_PREFIX}${inverted(i)}:${i.id}`;

/** Every incident record of one page, in key order. */
async function scanPage(pageId: string): Promise<Incident[]> {
  const out: Incident[] = [];
  let cursor: string | undefined;
  do {
    let q = kvs
      .query()
      .where('key', WhereConditions.beginsWith(`inc:${pageId}:`))
      .limit(QUERY_PAGE);
    if (cursor) q = q.cursor(cursor);
    const page = await q.getMany<Incident>();
    for (const r of page.results) out.push(r.value);
    cursor = page.nextCursor;
  } while (cursor);
  return out;
}

export function createKvsStore(): IncidentStore {
  const get = (id: string) => kvs.get<Incident>(incKey(id));
  /**
   * Incidents named by an index whose keys sort newest first, up to `limit` keys from `start`. The
   * returned cursor continues at the next key, since each query asks for exactly the keys still needed.
   */
  async function listIndex(prefix: string, limit: number, start?: string): Promise<IncidentPage> {
    const ids: string[] = [];
    let cursor = start;
    while (ids.length < limit) {
      let q = kvs
        .query()
        .where('key', WhereConditions.beginsWith(prefix))
        .limit(Math.min(QUERY_PAGE, limit - ids.length));
      if (cursor) q = q.cursor(cursor);
      const page = await q.getMany<string>();
      ids.push(...[...page.results].sort((a, b) => (a.key < b.key ? -1 : 1)).map((r) => r.value));
      cursor = page.nextCursor;
      if (!cursor) break;
    }
    if (ids.length < limit) cursor = undefined;
    // Two index keys can name one incident (written before put() indexed the stored record); list it
    // once, in the order of its record.
    const found = await Promise.all([...new Set(ids)].map(get));
    return { incidents: found.filter((i): i is Incident => i !== undefined).sort(newestFirst), cursor };
  }
  return {
    async put(i) {
      let stored = i;
      try {
        await kvs.set(incKey(i.id), i, { keyPolicy: 'FAIL_IF_EXISTS' });
      } catch (e) {
        // Do not depend on the exact error code for "already exists": re-read and decide.
        const existing = await get(i.id);
        if (existing === undefined) throw e;
        stored = existing;
      }
      // Index the stored record: a losing put may carry another time (the tool and the trigger both
      // record an agent's confirmed write), and its own keys would list the incident twice.
      await Promise.all([spaceKey(stored), recentKey(stored)].map((k) => kvs.set(k, stored.id)));
      return stored === i;
    },
    get,
    async update(id, patch, opts) {
      const cur = await get(id);
      if (!cur) return undefined;
      const next = applyPatch(cur, patch, opts);
      if (next === false) return false;
      await kvs.set(incKey(id), next);
      return next;
    },
    listBySpace: async (spaceId, limit) => (await listIndex(spacePrefix(spaceId), limit)).incidents,
    listRecent: async (limit) => (await listIndex(RECENT_PREFIX, limit)).incidents,
    listPage: ({ spaceId }, limit, cursor) =>
      listIndex(spaceId === undefined ? RECENT_PREFIX : spacePrefix(spaceId), limit, cursor),
    async openForPage(pageId) {
      return (await scanPage(pageId)).filter((i) => NEEDS_DECISION.has(i.status));
    },
    async forPage(pageId) {
      return (await scanPage(pageId)).sort(newestFirst);
    },
    async getSettings(spaceId) {
      return { ...DEFAULT_SETTINGS, ...(await kvs.get<SpaceSettings>(settingsKey(spaceId))) };
    },
    async setSettings(spaceId, s) {
      assertSettings(s);
      await kvs.set(settingsKey(spaceId), { autoRestore: s.autoRestore, sensitivity: s.sensitivity });
    },
    async claimRestore(id) {
      try {
        await kvs.set(
          claimKey(id),
          { at: new Date().toISOString() },
          { keyPolicy: 'FAIL_IF_EXISTS', ttl: { value: CLAIM_TTL_SECONDS, unit: 'SECONDS' } },
        );
        return true;
      } catch (e) {
        // As in put(): decide by re-reading, not by the error code. A failure with no claim present
        // is a storage error, not a lost race.
        if ((await kvs.get(claimKey(id))) === undefined) throw e;
        return false;
      }
    },
    async releaseRestore(id) {
      await kvs.delete(claimKey(id));
    },
    async putIntent(id, intent) {
      await kvs.set(intentKey(id), intent, { ttl: { value: INTENT_TTL_SECONDS, unit: 'SECONDS' } });
    },
    getIntent: (id) => kvs.get<AgentIntent>(intentKey(id)),
    async deleteIntent(id) {
      await kvs.delete(intentKey(id));
    },
  };
}
