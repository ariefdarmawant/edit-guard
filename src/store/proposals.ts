import { createHash } from 'node:crypto';
import { kvs, WhereConditions } from '@forge/kvs';
import type { DamageReport } from '../score/damage';
import type { ProposalPreview } from '../score/preview';

/*
 * Pending proposals: a destructive change an agent confirmed through an Edit Guard tool, stored instead of
 * written until a person approves or declines it (src/guard/proposals.ts). The proposed body can be far
 * larger than one KVS value, so it is kept in chunks next to the record, which names how many there are
 * and a hash of the whole body; a body with a chunk missing or a hash that does not match reads as missing.
 *
 * KVS layout (every key has a TTL):
 *   proposal:<pageId>:<baseVersion>:<hex8>          the record, PROPOSAL_RECORD_TTL_SECONDS after its time
 *   proposal-body:<id>:<n>                          chunk n of the proposed body, PROPOSAL_WINDOW_SECONDS
 *   proposal-space:<spaceId>:<invertedEpochMs>:<id> index of a space, value = id, record TTL
 *   proposal-recent:<invertedEpochMs>:<id>          index of every space, value = id, record TTL
 *   proposal-slot:<pageId>                          { id, takenAt, expiresAt }: the one pending proposal of
 *                                                   a page, FAIL_IF_EXISTS, PROPOSAL_WINDOW_SECONDS
 *
 * Write order: body chunks, index keys, then the record. A record is therefore never read without its
 * body and index keys; a failed write leaves at most keys that point to nothing, which every read skips.
 *
 * Limits (developer.atlassian.com/platform/forge/limits-kvs-ce/, read 2026-11-30): a value is at most
 * 240 KiB, a key at most 500 characters. A chunk of PROPOSAL_CHUNK_CHARS UTF-16 units is at most 6 bytes per
 * unit once written as JSON (a control character becomes \u001f), so 192,000 bytes at worst.
 */

export type ProposalStatus = 'proposed' | 'approved' | 'declined' | 'stale' | 'expired';

export type Proposal = {
  /** `${pageId}:${baseVersion}:${8 hex}`. */
  id: string;
  pageId: string;
  spaceId: string;
  /** The version the change was built against: it is applied only while the page is still at it. */
  baseVersion: number;
  /** What the change would remove: counts, removed section titles and an excerpt (cleared once decided). */
  report: DamageReport;
  /** The agent's own words, never checked. */
  reason: string;
  /** The user the agent ran as. */
  accountId: string;
  /** When it was proposed (ISO time). */
  at: string;
  /** The MCP tool that proposed it. */
  tool: string;
  /**
   * Titles of the sections the proposed body has, at most 10 (cleared once decided). Absent, with
   * keepsTotal, when Edit Guard could not read the proposed body's structure.
   */
  keeps?: string[];
  /** How many sections the proposed body has in all. */
  keepsTotal?: number;
  /**
   * What the proposed page would say (src/score/preview.ts), made from the body when the proposal is
   * stored, so the card never reads the chunked body. Cleared once decided. Absent on proposals stored
   * before it existed.
   */
  preview?: ProposalPreview;
  status: ProposalStatus;
  chunks: number;
  /** SHA-256 (hex) of the whole proposed body. */
  bodyHash: string;
  bodyChars: number;
  /** The version an approval wrote. */
  appliedVersion?: number;
  /** Who approved or declined it. */
  resolvedBy?: string;
  /** When it was approved, declined, or found stale or expired (ISO time). */
  resolvedAt?: string;
  note?: string;
  /**
   * Set right before an approval's page write: the version it will create, a SHA-256 of its exact version
   * message and the approving user. A write that may have landed (5xx, timeout) is found by these later,
   * whatever closes the proposal next, without the hour-long write marker.
   */
  applying?: ProposalApplying;
};

export type ProposalApplying = { version: number; messageHash: string; by: string; at: string };

export type NewProposal = Omit<Proposal, 'chunks' | 'bodyHash' | 'bodyChars' | 'applying'>;
export type ProposalPage = { proposals: Proposal[]; cursor?: string };

/** A proposal waits this long for a person; its body and the page's slot expire then. */
export const PROPOSAL_WINDOW_SECONDS = 7 * 86_400;
/** The record outlives the body by a week, so it can be shown as expired. */
export const PROPOSAL_RECORD_TTL_SECONDS = 14 * 86_400;
/** Characters per body chunk (see the limits above). */
export const PROPOSAL_CHUNK_CHARS = 32_000;
/**
 * A slot whose proposal record is not there yet may belong to a call still storing its body: it is only
 * taken over once it is this old. Storing even a 1,000,000-character body is a few KVS writes.
 */
export const PROPOSAL_SLOT_GRACE_MS = 120_000;
const MIN_TTL_SECONDS = 60;
const QUERY_PAGE = 100;

export interface ProposalStore {
  /** Stores the body in chunks, then the record and its index keys. Returns the record as stored. */
  putProposal(p: NewProposal, body: string): Promise<Proposal>;
  getProposal(id: string): Promise<Proposal | undefined>;
  /**
   * Merges `patch` only while the status is `opts.expect`: false when it is not, undefined when there is
   * no such proposal. The ids, versions, author, time, reason, body fields and preview never change.
   * Leaving `proposed` clears the removed text, the proposed outline and the preview.
   */
  updateProposal(id: string, patch: Partial<Proposal>, opts: { expect: ProposalStatus }): Promise<Proposal | undefined | false>;
  /** The whole body, or undefined when a chunk is missing or it does not match its hash. */
  getProposalBody(p: Pick<Proposal, 'id' | 'chunks' | 'bodyHash'>): Promise<string | undefined>;
  deleteProposalBody(p: Pick<Proposal, 'id' | 'chunks'>): Promise<void>;
  /** Every proposal of one page, newest first. */
  proposalsForPage(pageId: string): Promise<Proposal[]>;
  /** One page of proposals, newest first, of one space or of every space. */
  listProposalPage(scope: { spaceId?: string }, limit: number, cursor?: string): Promise<ProposalPage>;
  /**
   * Takes the page's one pending slot for `id`: undefined when taken, else the id holding it. Exactly one
   * of several concurrent callers gets it.
   */
  takeProposalSlot(pageId: string, id: string): Promise<string | undefined>;
  /** The id holding the page's slot, if any. */
  pendingProposalId(pageId: string): Promise<string | undefined>;
  /** The page's slot: who holds it and when it was taken (epoch ms). */
  proposalSlot(pageId: string): Promise<{ id: string; takenAt: number } | undefined>;
  /** Gives the slot back, only when `id` holds it. */
  releaseProposalSlot(pageId: string, id: string): Promise<void>;
}

const IMMUTABLE: ReadonlyArray<keyof Proposal> = [
  'id', 'pageId', 'spaceId', 'baseVersion', 'accountId', 'at', 'reason', 'tool', 'chunks', 'bodyHash', 'bodyChars',
  'preview',
];

const hashOf = (body: string) => createHash('sha256').update(body, 'utf8').digest('hex');
/** The hash a proposal keeps of its body, to recognise a retried call that proposes the same change. */
export const proposalBodyHash = hashOf;

function epochOf(p: Pick<Proposal, 'id' | 'at'>): number {
  const t = Date.parse(p.at);
  if (Number.isNaN(t)) throw new TypeError(`proposal ${p.id}: "at" is not a valid date`);
  return t;
}

/** Seconds from now until `windowSeconds` after the proposal time, at least a minute, at most the window. */
function ttlFrom(p: Pick<Proposal, 'id' | 'at'>, windowSeconds: number, now = Date.now()): number {
  const left = Math.ceil((Math.min(epochOf(p), now) + windowSeconds * 1000 - now) / 1000);
  return Math.min(windowSeconds, Math.max(MIN_TTL_SECONDS, left));
}

/** Splits at most every PROPOSAL_CHUNK_CHARS units, never between the two halves of a surrogate pair. */
export function chunkBody(body: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < body.length) {
    let end = Math.min(i + PROPOSAL_CHUNK_CHARS, body.length);
    const last = body.charCodeAt(end - 1);
    if (end < body.length && last >= 0xd800 && last <= 0xdbff) end--;
    out.push(body.slice(i, end));
    i = end;
  }
  return out.length ? out : [''];
}

function applyPatch(cur: Proposal, patch: Partial<Proposal>, expect: ProposalStatus): Proposal | false {
  if (cur.status !== expect) return false;
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch)) {
    if (v !== undefined && !IMMUTABLE.includes(k as keyof Proposal)) clean[k] = v;
  }
  const next = { ...cur, ...clean } as Proposal;
  if (next.status !== 'proposed') {
    next.report = { ...next.report, excerpt: '', removedHeadings: [] };
    if (next.keeps) next.keeps = [];
    delete next.preview;
  }
  return next;
}

const newestFirst = (a: Proposal, b: Proposal) => epochOf(b) - epochOf(a) || (a.id < b.id ? -1 : 1);

function stored(p: NewProposal, body: string, chunks: number): Proposal {
  epochOf(p);
  return { ...p, chunks, bodyHash: hashOf(body), bodyChars: body.length };
}

type Slot = { id: string; takenAt?: number; expiresAt: number };
const newSlot = (id: string): Slot => {
  const takenAt = Date.now();
  return { id, takenAt, expiresAt: takenAt + PROPOSAL_WINDOW_SECONDS * 1000 };
};
/** A slot written before takenAt existed counts as taken a full window before it expires. */
const takenAtOf = (s: Slot) => s.takenAt ?? s.expiresAt - PROPOSAL_WINDOW_SECONDS * 1000;

/** In memory, for tests. Times are not expired here: callers decide what a proposal's age means. */
export function createMemoryProposals(): ProposalStore {
  const records = new Map<string, Proposal>();
  const bodies = new Map<string, string[]>();
  const slots = new Map<string, Slot>();
  const live = (pageId: string) => {
    const s = slots.get(pageId);
    return s && s.expiresAt > Date.now() ? s : undefined;
  };
  return {
    async putProposal(p, body) {
      const chunks = chunkBody(body);
      const rec = stored(p, body, chunks.length);
      bodies.set(p.id, chunks);
      records.set(p.id, structuredClone(rec));
      return structuredClone(rec);
    },
    async getProposal(id) {
      const r = records.get(id);
      return r && structuredClone(r);
    },
    async updateProposal(id, patch, { expect }) {
      const cur = records.get(id);
      if (!cur) return undefined;
      const next = applyPatch(cur, patch, expect);
      if (next === false) return false;
      records.set(id, next);
      return structuredClone(next);
    },
    async getProposalBody(p) {
      const chunks = bodies.get(p.id);
      if (!chunks || chunks.length !== p.chunks) return undefined;
      const body = chunks.join('');
      return hashOf(body) === p.bodyHash ? body : undefined;
    },
    async deleteProposalBody(p) {
      bodies.delete(p.id);
    },
    async proposalsForPage(pageId) {
      return [...records.values()].filter((p) => p.pageId === pageId).sort(newestFirst).map((p) => structuredClone(p));
    },
    async listProposalPage({ spaceId }, limit, cursor) {
      const all = [...records.values()].filter((p) => spaceId === undefined || p.spaceId === spaceId).sort(newestFirst);
      const from = Number(cursor ?? 0);
      return {
        proposals: all.slice(from, from + limit).map((p) => structuredClone(p)),
        cursor: from + limit < all.length ? String(from + limit) : undefined,
      };
    },
    async takeProposalSlot(pageId, id) {
      const held = live(pageId);
      if (held) return held.id;
      slots.set(pageId, newSlot(id));
      return undefined;
    },
    async pendingProposalId(pageId) {
      return live(pageId)?.id;
    },
    async proposalSlot(pageId) {
      const s = live(pageId);
      return s && { id: s.id, takenAt: takenAtOf(s) };
    },
    async releaseProposalSlot(pageId, id) {
      if (slots.get(pageId)?.id === id) slots.delete(pageId);
    },
  };
}

const recordKey = (id: string) => `proposal:${id}`;
const pagePrefix = (pageId: string) => `proposal:${pageId}:`;
const chunkKey = (id: string, n: number) => `proposal-body:${id}:${n}`;
const spacePrefix = (spaceId: string) => `proposal-space:${spaceId}:`;
const RECENT_PREFIX = 'proposal-recent:';
const slotKey = (pageId: string) => `proposal-slot:${pageId}`;
const MAX_EPOCH = 9_999_999_999_999;
const inverted = (p: Proposal) => String(MAX_EPOCH - epochOf(p)).padStart(13, '0');
const seconds = (value: number) => ({ value, unit: 'SECONDS' as const });

export function createKvsProposals(): ProposalStore {
  const get = (id: string) => kvs.get<Proposal>(recordKey(id));

  /** Proposals named by an index whose keys sort newest first, up to `limit` keys from `start`. */
  async function listIndex(prefix: string, limit: number, start?: string): Promise<ProposalPage> {
    const ids: string[] = [];
    let cursor = start;
    while (ids.length < limit) {
      let q = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(Math.min(QUERY_PAGE, limit - ids.length));
      if (cursor) q = q.cursor(cursor);
      const page = await q.getMany<string>();
      ids.push(...[...page.results].sort((a, b) => (a.key < b.key ? -1 : 1)).map((r) => r.value));
      cursor = page.nextCursor;
      if (!cursor) break;
    }
    if (ids.length < limit) cursor = undefined;
    const found = await Promise.all([...new Set(ids)].map(get));
    return { proposals: found.filter((p): p is Proposal => p !== undefined).sort(newestFirst), cursor };
  }

  return {
    async putProposal(p, body) {
      const chunks = chunkBody(body);
      const rec = stored(p, body, chunks.length);
      const bodyTtl = seconds(ttlFrom(rec, PROPOSAL_WINDOW_SECONDS));
      await Promise.all(chunks.map((c, n) => kvs.set(chunkKey(rec.id, n), c, { ttl: bodyTtl })));
      const ttl = seconds(ttlFrom(rec, PROPOSAL_RECORD_TTL_SECONDS));
      await Promise.all(
        [`${spacePrefix(rec.spaceId)}${inverted(rec)}:${rec.id}`, `${RECENT_PREFIX}${inverted(rec)}:${rec.id}`].map((k) =>
          kvs.set(k, rec.id, { ttl }),
        ),
      );
      // Last: a record exists only with its whole body and its index keys written.
      await kvs.set(recordKey(rec.id), rec, { ttl });
      return rec;
    },
    getProposal: get,
    async updateProposal(id, patch, { expect }) {
      const cur = await get(id);
      if (!cur) return undefined;
      const next = applyPatch(cur, patch, expect);
      if (next === false) return false;
      await kvs.set(recordKey(id), next, { ttl: seconds(ttlFrom(next, PROPOSAL_RECORD_TTL_SECONDS)) });
      return next;
    },
    async getProposalBody(p) {
      const parts = await Promise.all(Array.from({ length: p.chunks }, (_, n) => kvs.get<string>(chunkKey(p.id, n))));
      if (parts.some((c) => typeof c !== 'string')) return undefined;
      const body = parts.join('');
      return hashOf(body) === p.bodyHash ? body : undefined;
    },
    async deleteProposalBody(p) {
      await Promise.all(Array.from({ length: p.chunks }, (_, n) => kvs.delete(chunkKey(p.id, n))));
    },
    async proposalsForPage(pageId) {
      const out: Proposal[] = [];
      let cursor: string | undefined;
      do {
        let q = kvs.query().where('key', WhereConditions.beginsWith(pagePrefix(pageId))).limit(QUERY_PAGE);
        if (cursor) q = q.cursor(cursor);
        const page = await q.getMany<Proposal>();
        out.push(...page.results.map((r) => r.value));
        cursor = page.nextCursor;
      } while (cursor);
      return out.sort(newestFirst);
    },
    listProposalPage: ({ spaceId }, limit, cursor) =>
      listIndex(spaceId === undefined ? RECENT_PREFIX : spacePrefix(spaceId), limit, cursor),
    async takeProposalSlot(pageId, id) {
      // Twice at most: once more after clearing a slot KVS has not deleted past its expiry.
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          await kvs.set(slotKey(pageId), newSlot(id), {
            keyPolicy: 'FAIL_IF_EXISTS',
            ttl: seconds(PROPOSAL_WINDOW_SECONDS),
          });
          return undefined;
        } catch (e) {
          // As claimRestore: decide by re-reading, not by the error code.
          const held = await kvs.get<Slot>(slotKey(pageId));
          if (held === undefined) throw e;
          if (typeof held.expiresAt === 'number' && held.expiresAt > Date.now()) return held.id;
          await kvs.delete(slotKey(pageId));
        }
      }
      return (await kvs.get<Slot>(slotKey(pageId)))?.id ?? id;
    },
    async pendingProposalId(pageId) {
      const s = await kvs.get<Slot>(slotKey(pageId));
      return s && typeof s.expiresAt === 'number' && s.expiresAt > Date.now() ? s.id : undefined;
    },
    async proposalSlot(pageId) {
      const s = await kvs.get<Slot>(slotKey(pageId));
      return s && typeof s.expiresAt === 'number' && s.expiresAt > Date.now() ? { id: s.id, takenAt: takenAtOf(s) } : undefined;
    },
    async releaseProposalSlot(pageId, id) {
      if ((await kvs.get<Slot>(slotKey(pageId)))?.id === id) await kvs.delete(slotKey(pageId));
    },
  };
}
