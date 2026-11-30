import { beforeEach, describe, expect, it, vi } from 'vitest';

// In-memory stand-in for @forge/kvs: get/set/delete, FAIL_IF_EXISTS, and key-prefix query in ascending
// key order with limit and cursor. Every call yields to the event loop first, so concurrent callers
// interleave the way parallel handler invocations do (this is what exposes read-modify-write races).
const data = new Map<string, unknown>();
const setOptions = new Map<string, unknown>();
const tick = () => new Promise<void>((r) => setImmediate(r));
vi.mock('@forge/kvs', () => {
  class ForgeKvsAPIError extends Error {
    code = 'KEY_ALREADY_EXISTS';
  }
  const kvs = {
    get: async (k: string) => {
      await tick();
      return data.has(k) ? structuredClone(data.get(k)) : undefined;
    },
    set: async (k: string, v: unknown, o?: { keyPolicy?: string }) => {
      await tick();
      if (o?.keyPolicy === 'FAIL_IF_EXISTS' && data.has(k)) throw new ForgeKvsAPIError('exists');
      data.set(k, structuredClone(v));
      setOptions.set(k, o);
    },
    delete: async (k: string) => {
      await tick();
      data.delete(k);
    },
    query: () => {
      let prefix = '';
      let max = Infinity;
      let from = 0;
      const q = {
        where: (_p: string, c: { value: string }) => ((prefix = c.value), q),
        cursor: (c: string) => ((from = Number(c)), q),
        limit: (n: number) => ((max = n), q),
        getMany: async () => {
          await tick();
          const keys = [...data.keys()].filter((k) => k.startsWith(prefix)).sort();
          const slice = keys.slice(from, from + max);
          const next = from + max < keys.length ? String(from + max) : undefined;
          return {
            results: slice.map((key) => ({ key, value: structuredClone(data.get(key)) })),
            nextCursor: next,
          };
        },
      };
      return q;
    },
  };
  return {
    kvs,
    default: kvs,
    WhereConditions: { beginsWith: (value: string) => ({ condition: 'BEGINS_WITH', value }) },
  };
});

import { createKvsStore, createMemoryStore, DEFAULT_SETTINGS, INTENT_TTL_SECONDS } from '../src/store/incidents';
import type { AgentIntent, Incident, IncidentStore } from '../src/store/incidents';

const report = {
  level: 'flag' as const,
  textRemovedRatio: 0.6,
  lost: { headings: 0, tables: 0, images: 0, macros: 0, links: 0 },
  excerpt: 'gone',
};

const inc = (over: Partial<Incident> & { version: number }): Incident => ({
  id: `${over.pageId ?? 'p1'}:${over.version}`,
  pageId: 'p1',
  spaceId: 's1',
  prevVersion: over.version - 1,
  editorId: 'u1',
  at: new Date(Date.UTC(2026, 10, 29, 10, 0, 0) + over.version * 1000).toISOString(),
  report,
  status: 'open',
  ...over,
});

const impls: Array<[string, () => IncidentStore]> = [
  ['memory', () => createMemoryStore()],
  ['kvs', () => createKvsStore()],
];

describe.each(impls)('IncidentStore (%s)', (_name, make) => {
  let store: IncidentStore;
  beforeEach(() => {
    data.clear();
    store = make();
  });

  it('put twice with the same id returns true then false and keeps the first record', async () => {
    expect(await store.put(inc({ version: 2 }))).toBe(true);
    expect(await store.put(inc({ version: 2, editorId: 'other' }))).toBe(false);
    expect((await store.get('p1:2'))?.editorId).toBe('u1');
    expect(await store.listBySpace('s1', 10)).toHaveLength(1);
  });

  it('get returns undefined for an unknown id', async () => {
    expect(await store.get('nope:1')).toBeUndefined();
  });

  it('update merges a patch and returns the updated incident', async () => {
    await store.put(inc({ version: 2 }));
    const out = await store.update('p1:2', { status: 'restored', restoredVersion: 3 });
    expect(out).toMatchObject({ id: 'p1:2', status: 'restored', restoredVersion: 3, editorId: 'u1' });
    expect((await store.get('p1:2'))?.status).toBe('restored');
  });

  it('update on an unknown id returns undefined and creates nothing', async () => {
    expect(await store.update('nope:1', { status: 'kept' })).toBeUndefined();
    expect(await store.get('nope:1')).toBeUndefined();
  });

  it('update cannot change id, pageId or spaceId', async () => {
    await store.put(inc({ version: 2 }));
    await store.update('p1:2', { id: 'evil', pageId: 'p9', spaceId: 's9' });
    expect(await store.get('p1:2')).toMatchObject({ id: 'p1:2', pageId: 'p1', spaceId: 's1' });
    expect((await store.listBySpace('s1', 5)).map((i) => i.id)).toEqual(['p1:2']);
  });

  it('update ignores undefined patch values instead of erasing fields', async () => {
    await store.put(inc({ version: 2, agentReason: 'wipe' }));
    await store.update('p1:2', { agentReason: undefined, status: undefined });
    expect(await store.get('p1:2')).toMatchObject({ agentReason: 'wipe', status: 'open' });
  });

  it('a late changed-since cannot overwrite a terminal status', async () => {
    await store.put(inc({ version: 2 }));
    await store.update('p1:2', { status: 'restored' });
    expect(await store.update('p1:2', { status: 'changed-since' })).toBe(false);
    expect((await store.get('p1:2'))?.status).toBe('restored');
  });

  it('a terminal status can be replaced when the caller names it', async () => {
    await store.put(inc({ version: 2, status: 'auto-restored' }));
    const out = await store.update('p1:2', { status: 'kept' }, { expect: 'auto-restored' });
    expect(out).toMatchObject({ status: 'kept' });
  });

  it('update with a stale expect returns false and changes nothing', async () => {
    await store.put(inc({ version: 2, status: 'open' }));
    expect(await store.update('p1:2', { status: 'restored' }, { expect: 'changed-since' })).toBe(false);
    expect((await store.get('p1:2'))?.status).toBe('open');
  });

  it('non-terminal statuses can move freely without expect', async () => {
    await store.put(inc({ version: 2 }));
    expect(await store.update('p1:2', { status: 'changed-since' })).toMatchObject({ status: 'changed-since' });
  });

  it('two concurrent puts of the same incident yield exactly one true', async () => {
    const results = await Promise.all([store.put(inc({ version: 2 })), store.put(inc({ version: 2 }))]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await store.listBySpace('s1', 10)).toHaveLength(1);
  });

  it('20 concurrent puts in one space all appear in listBySpace', async () => {
    const versions = Array.from({ length: 20 }, (_, i) => i + 2);
    const results = await Promise.all(versions.map((v) => store.put(inc({ version: v, pageId: `pg${v}` }))));
    expect(results.every(Boolean)).toBe(true);
    const listed = await store.listBySpace('s1', 50);
    expect(listed.map((i) => i.pageId).sort()).toEqual(versions.map((v) => `pg${v}`).sort());
  });

  it('listBySpace orders by incident time, not arrival order', async () => {
    await store.put(inc({ version: 5 }));
    await store.put(inc({ version: 3 }));
    expect((await store.listBySpace('s1', 10)).map((i) => i.id)).toEqual(['p1:5', 'p1:3']);
  });

  it('setSettings rejects malformed input', async () => {
    const bad = [
      { autoRestore: 'yes', sensitivity: 'normal' },
      { autoRestore: true, sensitivity: 'loud' },
      { autoRestore: true },
      null,
    ];
    for (const b of bad) await expect(store.setSettings('s1', b as never)).rejects.toThrow(TypeError);
    expect(await store.getSettings('s1')).toEqual(DEFAULT_SETTINGS);
  });

  it('listBySpace returns newest first, only that space, and respects limit', async () => {
    for (const v of [2, 3, 4]) await store.put(inc({ version: v }));
    await store.put(inc({ version: 9, pageId: 'p2', spaceId: 's2' }));
    expect((await store.listBySpace('s1', 10)).map((i) => i.id)).toEqual(['p1:4', 'p1:3', 'p1:2']);
    expect((await store.listBySpace('s1', 2)).map((i) => i.id)).toEqual(['p1:4', 'p1:3']);
    expect(await store.listBySpace('empty', 5)).toEqual([]);
  });

  it('openForPage returns only open and changed-since incidents of that page', async () => {
    await store.put(inc({ version: 2, status: 'open' }));
    await store.put(inc({ version: 3, status: 'changed-since' }));
    await store.put(inc({ version: 4, status: 'restored' }));
    await store.put(inc({ version: 5, status: 'dismissed' }));
    await store.put(inc({ version: 6, status: 'kept' }));
    await store.put(inc({ version: 7, status: 'auto-restored' }));
    await store.put(inc({ version: 2, pageId: 'p10', status: 'open' }));
    const ids = (await store.openForPage('p1')).map((i) => i.id).sort();
    expect(ids).toEqual(['p1:2', 'p1:3']);
  });

  it('does not confuse page ids that share a prefix', async () => {
    await store.put(inc({ version: 2, pageId: 'p1' }));
    await store.put(inc({ version: 2, pageId: 'p12' }));
    expect((await store.openForPage('p1')).map((i) => i.id)).toEqual(['p1:2']);
  });

  it('forPage returns every incident of that page, newest first, whatever its status', async () => {
    await store.put(inc({ version: 3, status: 'auto-restored' }));
    await store.put(inc({ version: 2, status: 'open' }));
    await store.put(inc({ version: 5, status: 'kept' }));
    await store.put(inc({ version: 4, pageId: 'p12', status: 'open' }));
    expect((await store.forPage('p1')).map((i) => i.id)).toEqual(['p1:5', 'p1:3', 'p1:2']);
    expect(await store.forPage('none')).toEqual([]);
  });

  it('releaseRestore frees a claim so the next caller gets it', async () => {
    expect(await store.claimRestore('p1:2')).toBe(true);
    await store.releaseRestore('p1:2');
    expect(await store.claimRestore('p1:2')).toBe(true);
    expect(await store.claimRestore('p1:2')).toBe(false);
  });

  it('claimRestore grants one claim per incident', async () => {
    expect(await store.claimRestore('p1:2')).toBe(true);
    expect(await store.claimRestore('p1:2')).toBe(false);
    expect(await store.claimRestore('p1:3')).toBe(true);
  });

  it('two concurrent claimRestore calls yield exactly one true', async () => {
    const got = await Promise.all([store.claimRestore('p1:2'), store.claimRestore('p1:2')]);
    expect(got.filter(Boolean)).toHaveLength(1);
  });

  it('listRecent returns the newest incidents across every space, respecting limit', async () => {
    await store.put(inc({ version: 2 }));
    await store.put(inc({ version: 9, pageId: 'p2', spaceId: 's2' }));
    await store.put(inc({ version: 5, pageId: 'p3', spaceId: 's3' }));
    expect((await store.listRecent(10)).map((i) => i.id)).toEqual(['p2:9', 'p3:5', 'p1:2']);
    expect((await store.listRecent(2)).map((i) => i.id)).toEqual(['p2:9', 'p3:5']);
  });

  it('listPage reads newest first in pages that continue from a cursor, by space or across spaces', async () => {
    for (let v = 2; v < 9; v++) await store.put(inc({ version: v }));
    await store.put(inc({ version: 20, pageId: 'p2', spaceId: 's2' }));
    const first = await store.listPage({ spaceId: 's1' }, 3);
    expect(first.incidents.map((i) => i.id)).toEqual(['p1:8', 'p1:7', 'p1:6']);
    expect(first.cursor).toBeDefined();
    const second = await store.listPage({ spaceId: 's1' }, 3, first.cursor);
    expect(second.incidents.map((i) => i.id)).toEqual(['p1:5', 'p1:4', 'p1:3']);
    const third = await store.listPage({ spaceId: 's1' }, 3, second.cursor);
    expect(third.incidents.map((i) => i.id)).toEqual(['p1:2']);
    expect(third.cursor).toBeUndefined();
    expect((await store.listPage({}, 2)).incidents.map((i) => i.id)).toEqual(['p2:20', 'p1:8']);
  });

  it('an agent intent round-trips by incident id and can be deleted', async () => {
    const intent: AgentIntent = { reason: 'archiving', accountId: 'u9', baseVersion: 4, report, at: '2026-11-30T10:00:00.000Z' };
    expect(await store.getIntent('p1:5')).toBeUndefined();
    await store.putIntent('p1:5', intent);
    expect(await store.getIntent('p1:5')).toEqual(intent);
    expect(await store.getIntent('p1:6')).toBeUndefined();
    await store.deleteIntent('p1:5');
    expect(await store.getIntent('p1:5')).toBeUndefined();
  });

  it('settings default to autoRestore on, normal sensitivity, and round-trip', async () => {
    expect(await store.getSettings('s1')).toEqual({ autoRestore: true, sensitivity: 'normal' });
    expect(DEFAULT_SETTINGS).toEqual({ autoRestore: true, sensitivity: 'normal' });
    await store.setSettings('s1', { autoRestore: false, sensitivity: 'strict' });
    expect(await store.getSettings('s1')).toEqual({ autoRestore: false, sensitivity: 'strict' });
    expect(await store.getSettings('s2')).toEqual(DEFAULT_SETTINGS);
  });

  it('returns a copy of defaults so callers cannot mutate them', async () => {
    const s = await store.getSettings('s1');
    s.autoRestore = false;
    expect((await store.getSettings('s1')).autoRestore).toBe(true);
  });
});

describe('memory store specifics', () => {
  it('a claim expires after its TTL, like the KVS one', async () => {
    vi.useFakeTimers();
    try {
      const store = createMemoryStore();
      expect(await store.claimRestore('p1:2')).toBe(true);
      vi.advanceTimersByTime(119_000);
      expect(await store.claimRestore('p1:2')).toBe(false);
      vi.advanceTimersByTime(2_000);
      expect(await store.claimRestore('p1:2')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('memory store intent TTL', () => {
  it('an intent expires after INTENT_TTL_SECONDS, like the KVS one', async () => {
    vi.useFakeTimers();
    try {
      const store = createMemoryStore();
      await store.putIntent('p1:2', { reason: 'r', baseVersion: 1, report, at: '2026-11-30T10:00:00.000Z' });
      vi.advanceTimersByTime(INTENT_TTL_SECONDS * 1000 - 1000);
      expect(await store.getIntent('p1:2')).toBeDefined();
      vi.advanceTimersByTime(2_000);
      expect(await store.getIntent('p1:2')).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('KVS store specifics', () => {
  beforeEach(() => data.clear());

  it('claimRestore writes restore-claim:<id> with FAIL_IF_EXISTS and a 120 s TTL', async () => {
    await createKvsStore().claimRestore('p1:2');
    expect(data.has('restore-claim:p1:2')).toBe(true);
    expect(setOptions.get('restore-claim:p1:2')).toEqual({
      keyPolicy: 'FAIL_IF_EXISTS',
      ttl: { value: 120, unit: 'SECONDS' },
    });
  });

  it('claimRestore rethrows a storage failure that is not an existing claim', async () => {
    const { kvs } = await import('@forge/kvs');
    const spy = vi.spyOn(kvs, 'set').mockRejectedValueOnce(new Error('kvs down'));
    await expect(createKvsStore().claimRestore('p1:2')).rejects.toThrow('kvs down');
    spy.mockRestore();
  });

  it('uses one record key, one space key and one recent key per incident, and a settings key', async () => {
    const store = createKvsStore();
    await store.put(inc({ version: 2 }));
    await store.setSettings('s1', { autoRestore: false, sensitivity: 'strict' });
    const keys = [...data.keys()].sort();
    expect(keys).toHaveLength(4);
    expect(keys[0]).toBe('inc:p1:2');
    expect(keys[1]).toMatch(/^recent:\d{13}:p1:2$/);
    expect(keys[2]).toMatch(/^settings:s1$/);
    expect(keys[3]).toMatch(/^space:s1:\d{13}:p1:2$/);
    expect(data.get(keys[1])).toBe('p1:2');
    expect(data.get(keys[3])).toBe('p1:2');
  });

  it('putIntent writes agent-intent:<id> with a TTL, and no other key', async () => {
    await createKvsStore().putIntent('p1:5', { reason: 'r', baseVersion: 4, report, at: '2026-11-30T10:00:00.000Z' });
    expect([...data.keys()]).toEqual(['agent-intent:p1:5']);
    expect(setOptions.get('agent-intent:p1:5')).toEqual({ ttl: { value: INTENT_TTL_SECONDS, unit: 'SECONDS' } });
  });

  it('space keys sort newest first', async () => {
    const store = createKvsStore();
    await store.put(inc({ version: 2 }));
    await store.put(inc({ version: 9 }));
    const keys = [...data.keys()].filter((k) => k.startsWith('space:')).sort();
    expect(keys.map((k) => data.get(k))).toEqual(['p1:9', 'p1:2']);
  });

  it('does not mix spaces whose ids share a prefix', async () => {
    const store = createKvsStore();
    await store.put(inc({ version: 2, spaceId: '5', pageId: 'a' }));
    await store.put(inc({ version: 2, spaceId: '55', pageId: 'b' }));
    expect((await store.listBySpace('5', 10)).map((i) => i.pageId)).toEqual(['a']);
  });

  it('pages through more than one query page', async () => {
    const store = createKvsStore();
    for (let v = 2; v < 252; v++) await store.put(inc({ version: v }));
    expect(await store.listBySpace('s1', 250)).toHaveLength(250);
    expect(await store.listBySpace('s1', 7)).toHaveLength(7);
  });

  it('a retried put repairs a space key lost after the record was written', async () => {
    const store = createKvsStore();
    data.set('inc:p1:2', inc({ version: 2 }));
    expect(await store.put(inc({ version: 2 }))).toBe(false);
    expect((await store.listBySpace('s1', 10)).map((i) => i.id)).toEqual(['p1:2']);
  });

  it('a put that loses to a record with a different time indexes the stored record, not its own', async () => {
    const store = createKvsStore();
    expect(await store.put(inc({ version: 2 }))).toBe(true);
    expect(await store.put(inc({ version: 2, at: '2026-11-30T06:55:30.000Z' }))).toBe(false);
    expect([...data.keys()].filter((k) => k.startsWith('space:') || k.startsWith('recent:'))).toHaveLength(2);
    expect((await store.listBySpace('s1', 10)).map((i) => i.id)).toEqual(['p1:2']);
    expect((await store.listRecent(10)).map((i) => i.id)).toEqual(['p1:2']);
  });

  it('lists an incident once even when two index keys point to it', async () => {
    const store = createKvsStore();
    await store.put(inc({ version: 2 }));
    await store.put(inc({ version: 3 }));
    data.set('space:s1:0000000000001:p1:2', 'p1:2');
    data.set('recent:0000000000001:p1:2', 'p1:2');
    expect((await store.listBySpace('s1', 10)).map((i) => i.id)).toEqual(['p1:3', 'p1:2']);
    expect((await store.listRecent(10)).map((i) => i.id)).toEqual(['p1:3', 'p1:2']);
  });

  it('listBySpace skips space keys whose record is gone', async () => {
    const store = createKvsStore();
    await store.put(inc({ version: 2 }));
    await store.put(inc({ version: 3 }));
    data.delete('inc:p1:3');
    expect((await store.listBySpace('s1', 10)).map((i) => i.id)).toEqual(['p1:2']);
  });

  it('rejects an incident whose time is not a valid date', async () => {
    await expect(createKvsStore().put(inc({ version: 2, at: 'yesterday' }))).rejects.toThrow(TypeError);
  });

  it('rethrows a storage failure that is not a duplicate', async () => {
    const kvs = (await import('@forge/kvs')).kvs;
    const spy = vi.spyOn(kvs, 'set').mockRejectedValueOnce(new Error('boom'));
    await expect(createKvsStore().put(inc({ version: 2 }))).rejects.toThrow('boom');
    spy.mockRestore();
  });
});
