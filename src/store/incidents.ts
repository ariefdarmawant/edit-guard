import { createHash } from 'node:crypto';
import { kvs, WhereConditions } from '@forge/kvs';
import { AUTO_RESTORE_WINDOW_SECONDS } from '../guard/cap';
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
  /** Account id of the person (or the user behind an agent) who restored, kept or dismissed the edit. */
  resolvedBy?: string;
  /** When that person or agent resolved it (ISO time). */
  resolvedAt?: string;
  /**
   * A wipe Edit Guard did not restore because it had already restored this page RESTORE_CAP times within
   * the hour (src/guard/on-update.ts): flagged for a person instead, with a note saying so.
   */
  restoreCapped?: true;
};

/** The page comment Edit Guard posted about an incident, so it can say later how the incident ended. */
export type CommentRef = {
  id: string;
  /** The comment's version number; an update writes the next one. */
  version: number;
  /** The body as posted, in storage format; the update keeps it and adds one line. */
  body: string;
};

/**
 * When Edit Guard posts a page comment that mentions the editor: only after it restored a page
 * automatically (the default), also when it flags an edit, or never.
 */
export type CommentsSetting = 'auto-restores' | 'all' | 'off';
export const COMMENTS_SETTINGS: readonly CommentsSetting[] = ['auto-restores', 'all', 'off'];

export type SpaceSettings = {
  autoRestore: boolean;
  sensitivity: 'normal' | 'strict';
  comments: CommentsSetting;
  /** Account id of the space admin who last saved the settings. Set by the store, never by the caller. */
  updatedBy?: string;
  /** When the settings were last saved (ISO time). Set by the store. */
  updatedAt?: string;
};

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

/**
 * The built-in default, for a space with no settings of its own on a site with no saved site default: flag
 * only. A new install restores nothing until an admin turns auto-restore on (site page, space page, or the
 * demo pages button).
 */
export const DEFAULT_SETTINGS: SpaceSettings = { autoRestore: false, sensitivity: 'normal', comments: 'auto-restores' };

/** Where a space's settings come from: its own, the site default a Confluence admin saved, or the built-in one. */
export type SettingsSource = 'space' | 'site' | 'default';

export type ResolvedSettings = {
  /** The settings in force for the space. */
  settings: SpaceSettings;
  source: SettingsSource;
  /** The site default (saved, or the built-in one), for the space page to show. */
  site: SpaceSettings;
  /** Whether a Confluence admin saved a site default. */
  siteSaved: boolean;
};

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
  /** The settings in force for a space: its own, else the site default, else DEFAULT_SETTINGS. */
  getSettings(spaceId: string): Promise<SpaceSettings>;
  /** The settings in force for a space, where they come from, and the site default. */
  resolveSettings(spaceId: string): Promise<ResolvedSettings>;
  /**
   * Validates and stores the three settings, with `by` (the saving user) and the time as updatedBy/updatedAt.
   * Writes `comments` only, never the old `notify` boolean that getSettings still reads.
   */
  setSettings(spaceId: string, s: SpaceSettings, by?: string): Promise<void>;
  /** Drops a space's own settings, so it uses the site default again. Idempotent. */
  clearSettings(spaceId: string): Promise<void>;
  /** The site default a Confluence admin saved, or DEFAULT_SETTINGS (`saved` false). */
  getSiteSettings(): Promise<{ settings: SpaceSettings; saved: boolean }>;
  /** Validates and stores the site default, with `by` and the time, like setSettings. */
  setSiteSettings(s: SpaceSettings, by?: string): Promise<void>;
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
  /**
   * Marks a page write Edit Guard makes (restore, keep, undo) as the version it will be: page, version
   * number, a hash of the exact message and who will author it. Stored before the write for
   * WRITE_MARKER_TTL_SECONDS (or `ttlSeconds`), replacing any marker for that version. The trigger skips
   * a version carrying RESTORE_PREFIX only when all of these match (src/guard/markers.ts).
   */
  putWriteMarker(pageId: string, version: number, m: NewWriteMarker, ttlSeconds?: number): Promise<void>;
  /** The live marker of one version, if any. */
  getWriteMarker(pageId: string, version: number): Promise<WriteMarker | undefined>;
  /** Drops a marker whose write is known not to have landed, or that names the wrong version. */
  deleteWriteMarker(pageId: string, version: number): Promise<void>;
  /** The app's own account id, learned from the author of its first restore. */
  getAppAccountId(): Promise<string | undefined>;
  setAppAccountId(accountId: string): Promise<void>;
  /**
   * Takes the one right to post the page comment for an incident (or any other id): true exactly once
   * per id while the claim lives, NOTIFY_CLAIM_TTL_SECONDS or `ttlSeconds`.
   */
  claimNotification(id: string, ttlSeconds?: number): Promise<boolean>;
  /** Notes an auto-restore of a page, for AUTO_RESTORE_WINDOW_SECONDS. Idempotent per incident. */
  recordAutoRestore(pageId: string, incidentId: string): Promise<void>;
  /** How many auto-restores of the page were noted at or after `sinceMs` (epoch ms) and are still live. */
  autoRestoresSince(pageId: string, sinceMs: number): Promise<number>;
  /** Stores the reference of the comment posted for an incident, for as long as incidents live. */
  putComment(id: string, ref: CommentRef): Promise<void>;
  getComment(id: string): Promise<CommentRef | undefined>;
}

export type IncidentPage = { incidents: Incident[]; cursor?: string };

/** Who authors a write Edit Guard makes: the app itself (auto-restore) or the user it acts for. */
export type Writer = 'app' | 'user';
export type NewWriteMarker = { message: string; writer: Writer; accountId?: string };
export type WriteMarker = {
  /** SHA-256 of the exact version message (hex). */
  hash: string;
  writer: Writer;
  /** The author's account id, when known; for the app it may be learned only after its first write. */
  accountId?: string;
  /** Epoch ms. Checked on read: KVS may return a key past its TTL (see isExpired). */
  expiresAt: number;
};

export const CLAIM_TTL_SECONDS = 120;
/**
 * How long an agent intent waits for its version. API writes fire their event within seconds; the
 * margin covers delayed delivery (live-doc snapshots arrive about 10 minutes late, docs/spikes.md S1).
 */
export const INTENT_TTL_SECONDS = 1800;
/** Incidents and their index keys expire this long after the incident time: they hold removed text. */
export const INCIDENT_TTL_SECONDS = 90 * 86_400;
/** How long a write marker waits for its version's event (seconds after the write, more for redelivery). */
export const WRITE_MARKER_TTL_SECONDS = 600;
/** A notification claim only needs to outlive redelivery of the event. */
const NOTIFY_CLAIM_TTL_SECONDS = 86_400;
/** How long an auto-restore counts towards the restore cap (src/guard/cap.ts). */
export { AUTO_RESTORE_WINDOW_SECONDS };
const MIN_TTL_SECONDS = 60;

const NEEDS_DECISION: ReadonlySet<IncidentStatus> = new Set(['open', 'changed-since']);
const TERMINAL: ReadonlySet<IncidentStatus> = new Set(['restored', 'auto-restored', 'kept', 'dismissed']);
/**
 * Statuses a person or agent chose. The removed text and section titles are no longer needed once one is
 * reached (auto-restored keeps them: Keep the edit instead still shows what the edit removed).
 */
const RESOLVED: ReadonlySet<IncidentStatus> = new Set(['restored', 'kept', 'dismissed']);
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
  const next = { ...cur, ...clean } as Incident;
  if (RESOLVED.has(next.status)) next.report = { ...next.report, excerpt: '', removedHeadings: [] };
  return next;
}

/** When an incident expires: INCIDENT_TTL_SECONDS after its time (or after now, for a time in the future). */
const expiresAt = (i: Incident, now = Date.now()): number =>
  Math.min(epochOf(i), now) + INCIDENT_TTL_SECONDS * 1000;

/**
 * KVS deletes an expired key lazily, up to 48 hours later, and a read can still return it
 * (developer.atlassian.com, Forge storage reference: KVS TTL). Every read checks the expiry itself.
 */
const isExpired = (i: Incident, now = Date.now()): boolean => expiresAt(i, now) <= now;

/** Seconds until an incident expires, for the KVS TTL: at least a minute, so the write is valid. */
function incidentTtl(i: Incident, now = Date.now()): number {
  return Math.max(MIN_TTL_SECONDS, Math.ceil((expiresAt(i, now) - now) / 1000));
}

/** The stored form of settings: the three values and the audit fields, nothing a caller added. */
function storedSettings(s: SpaceSettings, by: string | undefined): SpaceSettings {
  return {
    autoRestore: s.autoRestore,
    sensitivity: s.sensitivity,
    comments: s.comments,
    ...(by ? { updatedBy: by } : {}),
    updatedAt: new Date().toISOString(),
  };
}

/** Markers keep a hash, not the message: it is enough to compare, and shorter. */
export const messageHash = (message: string) => createHash('sha256').update(message, 'utf8').digest('hex');

function assertSettings(s: unknown): asserts s is SpaceSettings {
  const o = s as Partial<SpaceSettings> | null;
  if (
    !o ||
    typeof o.autoRestore !== 'boolean' ||
    (o.sensitivity !== 'normal' && o.sensitivity !== 'strict') ||
    !COMMENTS_SETTINGS.includes(o.comments as CommentsSetting)
  ) {
    throw new TypeError(
      'invalid space settings: need autoRestore boolean, sensitivity normal|strict, comments auto-restores|all|off',
    );
  }
}

/**
 * Settings as stored, in today's shape. Settings saved before 5.4 carry `notify` instead of `comments`:
 * `notify: false` reads as 'off' and `notify: true` as 'auto-restores' (comments on flags became opt-in).
 * The old field is dropped here and never written again. Missing values take the defaults.
 */
function readSettings(raw: unknown): SpaceSettings {
  const o = (raw ?? {}) as Partial<SpaceSettings> & { notify?: unknown };
  const comments = COMMENTS_SETTINGS.includes(o.comments as CommentsSetting)
    ? (o.comments as CommentsSetting)
    : o.notify === false
      ? 'off'
      : DEFAULT_SETTINGS.comments;
  return {
    autoRestore: typeof o.autoRestore === 'boolean' ? o.autoRestore : DEFAULT_SETTINGS.autoRestore,
    sensitivity: o.sensitivity === 'normal' || o.sensitivity === 'strict' ? o.sensitivity : DEFAULT_SETTINGS.sensitivity,
    comments,
    ...(typeof o.updatedBy === 'string' ? { updatedBy: o.updatedBy } : {}),
    ...(typeof o.updatedAt === 'string' ? { updatedAt: o.updatedAt } : {}),
  };
}

/** Settings in force from a space's stored record and the stored site default (either may be absent). */
function resolve(own: unknown, site: unknown): ResolvedSettings {
  const siteSettings = site == null ? { ...DEFAULT_SETTINGS } : readSettings(site);
  if (own != null) return { settings: readSettings(own), source: 'space', site: siteSettings, siteSaved: site != null };
  return { settings: { ...siteSettings }, source: site == null ? 'default' : 'site', site: siteSettings, siteSaved: site != null };
}

function epochOf(i: Incident): number {
  const t = Date.parse(i.at);
  if (Number.isNaN(t)) throw new TypeError(`incident ${i.id}: "at" is not a valid date`);
  return t;
}

/** Newest first; the id breaks ties so the order is stable. */
const newestFirst = (a: Incident, b: Incident) => epochOf(b) - epochOf(a) || (a.id < b.id ? -1 : 1);

export function createMemoryStore(): IncidentStore {
  const records = new Map<string, { incident: Incident }>();
  const settings = new Map<string, SpaceSettings>();
  let siteSettings: SpaceSettings | undefined;
  const claims = new Map<string, number>();
  const intents = new Map<string, { intent: AgentIntent; until: number }>();
  const markers = new Map<string, WriteMarker>();
  const notifyClaims = new Map<string, number>();
  const autoRestores = new Map<string, { pageId: string; at: number }>();
  const comments = new Map<string, CommentRef>();
  let appAccountId: string | undefined;
  /** Incidents that have not expired, like KVS keys past their TTL. */
  const live = (): Incident[] =>
    [...records.values()].filter((r) => !isExpired(r.incident)).map((r) => r.incident);
  const find = (id: string) => {
    const r = records.get(id);
    return r && !isExpired(r.incident) ? r : undefined;
  };
  const newest = (keep: (i: Incident) => boolean, limit: number, from = 0) =>
    live()
      .filter(keep)
      .sort(newestFirst)
      .slice(from, from + limit)
      .map((i) => structuredClone(i));
  return {
    async put(i) {
      epochOf(i);
      if (find(i.id)) return false;
      records.set(i.id, { incident: structuredClone(i) });
      return true;
    },
    async get(id) {
      const r = find(id);
      return r && structuredClone(r.incident);
    },
    async update(id, patch, opts) {
      const r = find(id);
      if (!r) return undefined;
      const next = applyPatch(r.incident, patch, opts);
      if (next === false) return false;
      r.incident = next;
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
      const total = live().filter(keep).length;
      return { incidents: page, cursor: from + limit < total ? String(from + limit) : undefined };
    },
    async openForPage(pageId) {
      return live()
        .filter((i) => i.pageId === pageId && NEEDS_DECISION.has(i.status))
        .map((i) => structuredClone(i));
    },
    async forPage(pageId) {
      return live()
        .filter((i) => i.pageId === pageId)
        .sort(newestFirst)
        .map((i) => structuredClone(i));
    },
    async getSettings(spaceId) {
      return resolve(settings.get(spaceId), siteSettings).settings;
    },
    async resolveSettings(spaceId) {
      return resolve(settings.get(spaceId), siteSettings);
    },
    async setSettings(spaceId, s, by) {
      assertSettings(s);
      settings.set(spaceId, storedSettings(s, by));
    },
    async clearSettings(spaceId) {
      settings.delete(spaceId);
    },
    async getSiteSettings() {
      const r = resolve(undefined, siteSettings);
      return { settings: r.site, saved: r.siteSaved };
    },
    async setSiteSettings(s, by) {
      assertSettings(s);
      siteSettings = storedSettings(s, by);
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
    async putWriteMarker(pageId, version, m, ttlSeconds = WRITE_MARKER_TTL_SECONDS) {
      markers.set(`${pageId}:${version}`, toMarker(m, ttlSeconds));
    },
    async getWriteMarker(pageId, version) {
      const m = markers.get(`${pageId}:${version}`);
      return m && m.expiresAt > Date.now() ? { ...m } : undefined;
    },
    async deleteWriteMarker(pageId, version) {
      markers.delete(`${pageId}:${version}`);
    },
    async getAppAccountId() {
      return appAccountId;
    },
    async setAppAccountId(accountId) {
      appAccountId = accountId;
    },
    async claimNotification(id, ttlSeconds = NOTIFY_CLAIM_TTL_SECONDS) {
      const now = Date.now();
      if ((notifyClaims.get(id) ?? 0) > now) return false;
      notifyClaims.set(id, now + ttlSeconds * 1000);
      return true;
    },
    async recordAutoRestore(pageId, incidentId) {
      if (!autoRestores.has(incidentId)) autoRestores.set(incidentId, { pageId, at: Date.now() });
    },
    async autoRestoresSince(pageId, sinceMs) {
      const live = Date.now() - AUTO_RESTORE_WINDOW_SECONDS * 1000;
      return [...autoRestores.values()].filter((r) => r.pageId === pageId && r.at >= sinceMs && r.at > live).length;
    },
    async putComment(id, ref) {
      comments.set(id, { ...ref });
    },
    async getComment(id) {
      const c = comments.get(id);
      return c && { ...c };
    },
  };
}

/*
 * KVS layout (no key is ever read, modified and written back, so parallel handlers cannot lose data):
 *   inc:<pageId>:<version>                         the incident
 *   space:<spaceId>:<invertedEpochMs>:<id>         one entry per incident, value = incident id
 *   recent:<invertedEpochMs>:<id>                  one entry per incident, value = incident id (all
 *                                                  spaces; incidents recorded before it existed have none)
 *   settings:<spaceId>                             SpaceSettings of a space that has its own
 *   site-settings                                  SpaceSettings: the site default a Confluence admin saved,
 *                                                  for spaces without their own (no space key can collide:
 *                                                  every space key starts with settings:)
 *   restore-claim:<pageId>:<version>               restore claim, FAIL_IF_EXISTS with a TTL; deleted by
 *                                                  its holder when done (see claimRestore)
 *   agent-intent:<pageId>:<version>                AgentIntent with a TTL (see AgentIntent)
 *   write-marker:<pageId>:<version>                WriteMarker of a write Edit Guard makes, 10 min TTL
 *                                                  (1 h once the trigger matched it)
 *   app-account                                    the app's own account id
 *   notified:<pageId>:<version>                    notification claim, FAIL_IF_EXISTS, 1 day TTL. Taken
 *                                                  before the comment is posted (at most one comment); the
 *                                                  incident itself is not rewritten, so a person's
 *                                                  decision right after a restore cannot be overwritten
 *   notified:cap:<pageId>                          the one restore-cap comment of a page, 1 h TTL
 *   comment:<pageId>:<version>                     CommentRef of the posted comment, 90 day TTL; its own
 *                                                  key for the same reason as notified:
 *   auto-restored:<pageId>:<incidentId>            { at } of one auto-restore, 1 h TTL. One key per restore
 *                                                  and a prefix query count them: KVS has no atomic
 *                                                  increment, and a read-modify-write counter would lose
 *                                                  restores made by parallel handlers
 *
 * Incident records and their space and recent keys expire INCIDENT_TTL_SECONDS (90 days) after the
 * incident time. Every write of a record (put, update) passes the time left, so an update never extends it.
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
const SITE_SETTINGS_KEY = 'site-settings';
const claimKey = (id: string) => `restore-claim:${id}`;
const intentKey = (id: string) => `agent-intent:${id}`;
const markerKey = (pageId: string, version: number) => `write-marker:${pageId}:${version}`;
const APP_ACCOUNT_KEY = 'app-account';
const notifyKey = (id: string) => `notified:${id}`;
const commentKey = (id: string) => `comment:${id}`;
const autoRestorePrefix = (pageId: string) => `auto-restored:${pageId}:`;
const seconds = (value: number) => ({ value, unit: 'SECONDS' as const });

function toMarker({ message, writer, accountId }: NewWriteMarker, ttlSeconds: number): WriteMarker {
  return {
    hash: messageHash(message),
    writer,
    ...(accountId ? { accountId } : {}),
    expiresAt: Date.now() + ttlSeconds * 1000,
  };
}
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
    for (const r of page.results) if (!isExpired(r.value)) out.push(r.value);
    cursor = page.nextCursor;
  } while (cursor);
  return out;
}

export function createKvsStore(): IncidentStore {
  // Both read at once: every page event reads its settings, and most spaces will use the site default.
  const resolveSettings = async (spaceId: string) => {
    const [own, site] = await Promise.all([kvs.get<unknown>(settingsKey(spaceId)), kvs.get<unknown>(SITE_SETTINGS_KEY)]);
    return resolve(own, site);
  };
  const get = async (id: string) => {
    const i = await kvs.get<Incident>(incKey(id));
    return i && !isExpired(i) ? i : undefined;
  };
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
        await kvs.set(incKey(i.id), i, { keyPolicy: 'FAIL_IF_EXISTS', ttl: seconds(incidentTtl(i)) });
      } catch (e) {
        // Do not depend on the exact error code for "already exists": re-read and decide.
        const existing = await get(i.id);
        if (existing === undefined) throw e;
        stored = existing;
      }
      // Index the stored record: a losing put may carry another time (the tool and the trigger both
      // record an agent's confirmed write), and its own keys would list the incident twice.
      const ttl = seconds(incidentTtl(stored));
      await Promise.all([spaceKey(stored), recentKey(stored)].map((k) => kvs.set(k, stored.id, { ttl })));
      return stored === i;
    },
    get,
    async update(id, patch, opts) {
      const cur = await get(id);
      if (!cur) return undefined;
      const next = applyPatch(cur, patch, opts);
      if (next === false) return false;
      await kvs.set(incKey(id), next, { ttl: seconds(incidentTtl(next)) });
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
    getSettings: async (spaceId) => (await resolveSettings(spaceId)).settings,
    resolveSettings,
    async setSettings(spaceId, s, by) {
      assertSettings(s);
      await kvs.set(settingsKey(spaceId), storedSettings(s, by));
    },
    async clearSettings(spaceId) {
      await kvs.delete(settingsKey(spaceId));
    },
    async getSiteSettings() {
      const r = resolve(undefined, await kvs.get<unknown>(SITE_SETTINGS_KEY));
      return { settings: r.site, saved: r.siteSaved };
    },
    async setSiteSettings(s, by) {
      assertSettings(s);
      await kvs.set(SITE_SETTINGS_KEY, storedSettings(s, by));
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
    async putWriteMarker(pageId, version, m, ttlSeconds = WRITE_MARKER_TTL_SECONDS) {
      await kvs.set(markerKey(pageId, version), toMarker(m, ttlSeconds), { ttl: seconds(ttlSeconds) });
    },
    async getWriteMarker(pageId, version) {
      const m = await kvs.get<WriteMarker>(markerKey(pageId, version));
      return m && typeof m.expiresAt === 'number' && m.expiresAt > Date.now() ? m : undefined;
    },
    async deleteWriteMarker(pageId, version) {
      await kvs.delete(markerKey(pageId, version));
    },
    async getAppAccountId() {
      return (await kvs.get<{ accountId: string }>(APP_ACCOUNT_KEY))?.accountId;
    },
    async setAppAccountId(accountId) {
      await kvs.set(APP_ACCOUNT_KEY, { accountId });
    },
    async claimNotification(id, ttlSeconds = NOTIFY_CLAIM_TTL_SECONDS) {
      try {
        await kvs.set(
          notifyKey(id),
          { at: new Date().toISOString() },
          { keyPolicy: 'FAIL_IF_EXISTS', ttl: seconds(ttlSeconds) },
        );
        return true;
      } catch (e) {
        if ((await kvs.get(notifyKey(id))) === undefined) throw e;
        return false;
      }
    },
    async recordAutoRestore(pageId, incidentId) {
      await kvs.set(`${autoRestorePrefix(pageId)}${incidentId}`, { at: Date.now() }, {
        ttl: seconds(AUTO_RESTORE_WINDOW_SECONDS),
      });
    },
    async autoRestoresSince(pageId, sinceMs) {
      // KVS may return a key past its TTL (see isExpired), so the time in the value decides.
      const live = Date.now() - AUTO_RESTORE_WINDOW_SECONDS * 1000;
      let count = 0;
      let cursor: string | undefined;
      do {
        let q = kvs.query().where('key', WhereConditions.beginsWith(autoRestorePrefix(pageId))).limit(QUERY_PAGE);
        if (cursor) q = q.cursor(cursor);
        const page = await q.getMany<{ at?: unknown }>();
        for (const r of page.results) {
          const at = r.value?.at;
          if (typeof at === 'number' && at >= sinceMs && at > live) count++;
        }
        cursor = page.nextCursor;
      } while (cursor);
      return count;
    },
    async putComment(id, ref) {
      await kvs.set(commentKey(id), ref, { ttl: seconds(INCIDENT_TTL_SECONDS) });
    },
    getComment: (id) => kvs.get<CommentRef>(commentKey(id)),
  };
}
