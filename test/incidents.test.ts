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

import {
  createKvsStore,
  createMemoryStore,
  DEFAULT_SETTINGS,
  INCIDENT_TTL_SECONDS,
  WRITE_MARKER_TTL_SECONDS,
  messageHash,
} from '../src/store/incidents';
import type { Incident, IncidentStore } from '../src/store/incidents';
import {
  PROPOSAL_CHUNK_CHARS,
  PROPOSAL_RECORD_TTL_SECONDS,
  PROPOSAL_WINDOW_SECONDS,
  type NewProposal,
} from '../src/store/proposals';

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
      { autoRestore: 'yes', sensitivity: 'normal', comments: 'all' },
      { autoRestore: true, sensitivity: 'loud', comments: 'all' },
      { autoRestore: true, comments: 'all' },
      { autoRestore: true, sensitivity: 'normal' },
      { autoRestore: true, sensitivity: 'normal', comments: 'yes' },
      { autoRestore: true, sensitivity: 'normal', comments: true },
      // The old boolean is read from storage, never accepted on save.
      { autoRestore: true, sensitivity: 'normal', notify: true },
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

  it('settings default to flag only (autoRestore off), normal sensitivity, comments after auto-restores only, and round-trip (D2)', async () => {
    expect(await store.getSettings('s1')).toEqual({ autoRestore: false, sensitivity: 'normal', comments: 'auto-restores' });
    expect(DEFAULT_SETTINGS).toEqual({ autoRestore: false, sensitivity: 'normal', comments: 'auto-restores' });
    for (const comments of ['off', 'all', 'auto-restores'] as const) {
      await store.setSettings('s1', { autoRestore: false, sensitivity: 'strict', comments });
      expect(await store.getSettings('s1')).toMatchObject({ autoRestore: false, sensitivity: 'strict', comments });
    }
    expect(await store.getSettings('s2')).toEqual(DEFAULT_SETTINGS);
  });

  it('a space without its own settings uses the site default, and says where its settings come from (D1)', async () => {
    expect(await store.resolveSettings('s1')).toEqual({ settings: DEFAULT_SETTINGS, source: 'default', site: DEFAULT_SETTINGS, siteSaved: false });
    await store.setSiteSettings({ autoRestore: true, sensitivity: 'strict', comments: 'all' }, 'acct-site-admin');
    const site = await store.getSiteSettings();
    expect(site).toEqual({
      settings: { autoRestore: true, sensitivity: 'strict', comments: 'all', updatedBy: 'acct-site-admin', updatedAt: expect.any(String) },
      saved: true,
    });
    expect(await store.getSettings('s1')).toEqual(site.settings);
    expect(await store.resolveSettings('s1')).toEqual({ settings: site.settings, source: 'site', site: site.settings, siteSaved: true });
    await store.setSettings('s2', { autoRestore: false, sensitivity: 'normal', comments: 'off' }, 'acct-space-admin');
    const own = await store.resolveSettings('s2');
    expect(own).toMatchObject({ settings: { autoRestore: false, comments: 'off', updatedBy: 'acct-space-admin' }, source: 'space', siteSaved: true });
    expect(own.site).toEqual(site.settings);
  });

  it('clearSettings puts a space back on the site default (D1)', async () => {
    await store.setSiteSettings({ autoRestore: true, sensitivity: 'normal', comments: 'auto-restores' }, 'acct-site-admin');
    await store.setSettings('s1', { autoRestore: false, sensitivity: 'strict', comments: 'off' });
    await store.clearSettings('s1');
    expect(await store.resolveSettings('s1')).toMatchObject({ source: 'site', settings: { autoRestore: true, sensitivity: 'normal' } });
    await store.clearSettings('s1');
    expect((await store.resolveSettings('s1')).source).toBe('site');
  });

  it('setSiteSettings validates like setSettings and ignores audit fields from the caller (D1)', async () => {
    await expect(store.setSiteSettings({ autoRestore: 'yes' } as never)).rejects.toThrow(TypeError);
    expect(await store.getSiteSettings()).toEqual({ settings: DEFAULT_SETTINGS, saved: false });
    await store.setSiteSettings(
      { autoRestore: true, sensitivity: 'normal', comments: 'off', updatedBy: 'forged', updatedAt: '2000-01-01T00:00:00.000Z' },
      'acct-site-admin',
    );
    const { settings } = await store.getSiteSettings();
    expect(settings.updatedBy).toBe('acct-site-admin');
    expect(settings.updatedAt).not.toBe('2000-01-01T00:00:00.000Z');
  });

  it('setSettings records who saved them and when, and ignores audit fields from the caller', async () => {
    const t0 = Date.now();
    await store.setSettings(
      's1',
      { autoRestore: true, sensitivity: 'normal', comments: 'off', updatedBy: 'forged', updatedAt: '2000-01-01T00:00:00.000Z' },
      'acct-admin',
    );
    const s = await store.getSettings('s1');
    expect(s.updatedBy).toBe('acct-admin');
    expect(Date.parse(s.updatedAt ?? '')).toBeGreaterThanOrEqual(t0 - 1000);
    await store.setSettings('s1', { autoRestore: true, sensitivity: 'normal', comments: 'all' });
    expect((await store.getSettings('s1')).updatedBy).toBeUndefined();
  });

  it.each(['restored', 'kept', 'dismissed'] as const)(
    'clears the removed text and section titles once a person resolves the incident (%s)',
    async (status) => {
      await store.put(inc({ version: 2, status: 'auto-restored', report: { ...report, removedHeadings: ['Mitigation'] } }));
      const out = await store.update('p1:2', { status }, { expect: 'auto-restored' });
      expect(out && out.report).toMatchObject({ excerpt: '', removedHeadings: [], level: 'flag', textRemovedRatio: 0.6 });
      expect((await store.get('p1:2'))?.report).toMatchObject({ excerpt: '', removedHeadings: [] });
    },
  );

  it.each(['open', 'changed-since', 'auto-restored'] as const)('keeps the removed text while the status is %s', async (status) => {
    await store.put(inc({ version: 2, report: { ...report, removedHeadings: ['Mitigation'] } }));
    await store.update('p1:2', { status });
    expect((await store.get('p1:2'))?.report).toMatchObject({ excerpt: 'gone', removedHeadings: ['Mitigation'] });
  });

  it('a write marker is bound to one page and version, and holds the message hash and writer', async () => {
    const msg = 'Restored by Edit Guard (edit 4 removed 100% of text)';
    expect(await store.getWriteMarker('p1', 5)).toBeUndefined();
    await store.putWriteMarker('p1', 5, { message: msg, writer: 'app' });
    expect(await store.getWriteMarker('p1', 5)).toMatchObject({ hash: messageHash(msg), writer: 'app' });
    expect((await store.getWriteMarker('p1', 5))?.accountId).toBeUndefined();
    expect(await store.getWriteMarker('p1', 6)).toBeUndefined();
    expect(await store.getWriteMarker('p2', 5)).toBeUndefined();
    await store.putWriteMarker('p1', 5, { message: msg, writer: 'user', accountId: 'acct-person' });
    expect(await store.getWriteMarker('p1', 5)).toMatchObject({ writer: 'user', accountId: 'acct-person' });
  });

  it('a deleted write marker is gone', async () => {
    await store.putWriteMarker('p1', 3, { message: 'Restored by Edit Guard (x)', writer: 'app' });
    await store.deleteWriteMarker('p1', 3);
    expect(await store.getWriteMarker('p1', 3)).toBeUndefined();
  });

  it("remembers the app's own account id", async () => {
    expect(await store.getAppAccountId()).toBeUndefined();
    await store.setAppAccountId('712020:app');
    expect(await store.getAppAccountId()).toBe('712020:app');
  });

  it('claimNotification grants one notification per incident', async () => {
    expect(await store.claimNotification('p1:2')).toBe(true);
    expect(await store.claimNotification('p1:2')).toBe(false);
    expect(await store.claimNotification('p1:3')).toBe(true);
  });

  it('counts the auto-restores of one page since a time, once per incident (C6)', async () => {
    const t0 = Date.now();
    await store.recordAutoRestore('p1', 'p1:2');
    await store.recordAutoRestore('p1', 'p1:4');
    await store.recordAutoRestore('p1', 'p1:4'); // a redelivered event records the same restore again
    await store.recordAutoRestore('p11', 'p11:2'); // a page id that shares a prefix
    expect(await store.autoRestoresSince('p1', t0 - 1000)).toBe(2);
    expect(await store.autoRestoresSince('p11', t0 - 1000)).toBe(1);
    expect(await store.autoRestoresSince('p2', t0 - 1000)).toBe(0);
    expect(await store.autoRestoresSince('p1', Date.now() + 1000)).toBe(0);
  });

  it("keeps the reference of the comment Edit Guard posted for an incident (C7)", async () => {
    expect(await store.getComment('p1:2')).toBeUndefined();
    await store.putComment('p1:2', { id: 'c9', version: 1, body: '<p>Edit Guard flagged edit 2.</p>' });
    expect(await store.getComment('p1:2')).toEqual({ id: 'c9', version: 1, body: '<p>Edit Guard flagged edit 2.</p>' });
    expect(await store.getComment('p1:3')).toBeUndefined();
  });

  it('claimNotification takes any id, so one claim can cover a page for a while (C6)', async () => {
    expect(await store.claimNotification('cap:p1', 3600)).toBe(true);
    expect(await store.claimNotification('cap:p1', 3600)).toBe(false);
  });

  it('returns a copy of defaults so callers cannot mutate them', async () => {
    const s = await store.getSettings('s1');
    s.autoRestore = true;
    expect((await store.getSettings('s1')).autoRestore).toBe(false);
    const site = await store.getSiteSettings();
    site.settings.autoRestore = true;
    expect((await store.getSiteSettings()).settings.autoRestore).toBe(false);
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

describe('memory store record TTLs', () => {
  it('an incident disappears 90 days after its time, from every read', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(Date.UTC(2026, 10, 29, 10, 0, 0));
      const store = createMemoryStore();
      await store.put(inc({ version: 2 }));
      vi.advanceTimersByTime(INCIDENT_TTL_SECONDS * 1000 - 60_000);
      expect(await store.get('p1:2')).toBeDefined();
      vi.advanceTimersByTime(120_000);
      expect(await store.get('p1:2')).toBeUndefined();
      expect(await store.listBySpace('s1', 10)).toEqual([]);
      expect(await store.forPage('p1')).toEqual([]);
      expect(await store.update('p1:2', { status: 'kept' })).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a write marker expires after its TTL', async () => {
    vi.useFakeTimers();
    try {
      const store = createMemoryStore();
      await store.putWriteMarker('p1', 3, { message: 'Restored by Edit Guard (x)', writer: 'app' });
      vi.advanceTimersByTime(WRITE_MARKER_TTL_SECONDS * 1000 + 1000);
      expect(await store.getWriteMarker('p1', 3)).toBeUndefined();
      await store.putWriteMarker('p1', 3, { message: 'Restored by Edit Guard (x)', writer: 'app' }, 3600);
      vi.advanceTimersByTime(WRITE_MARKER_TTL_SECONDS * 1000 + 1000);
      expect(await store.getWriteMarker('p1', 3)).toBeDefined();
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
    await store.setSettings('s1', { autoRestore: false, sensitivity: 'strict', comments: 'all' });
    const keys = [...data.keys()].sort();
    expect(keys).toHaveLength(4);
    expect(keys[0]).toBe('inc:p1:2');
    expect(keys[1]).toMatch(/^recent:\d{13}:p1:2$/);
    expect(keys[2]).toMatch(/^settings:s1$/);
    expect(keys[3]).toMatch(/^space:s1:\d{13}:p1:2$/);
    expect(data.get(keys[1])).toBe('p1:2');
    expect(data.get(keys[3])).toBe('p1:2');
  });

  it('writes the record and both index keys with a TTL that ends 90 days after the incident time', async () => {
    const store = createKvsStore();
    const at = new Date(Date.now() - 10 * 86_400_000).toISOString();
    await store.put(inc({ version: 2, at }));
    const left = 80 * 86_400;
    for (const k of data.keys()) {
      const ttl = (setOptions.get(k) as { ttl?: { value: number; unit: string } }).ttl;
      expect(ttl?.unit, k).toBe('SECONDS');
      expect(Math.abs((ttl?.value ?? 0) - left), k).toBeLessThan(60);
    }
    // An update keeps the same end, it does not restart the 90 days.
    await store.update('p1:2', { status: 'dismissed' });
    const ttl = (setOptions.get('inc:p1:2') as { ttl: { value: number } }).ttl;
    expect(Math.abs(ttl.value - left)).toBeLessThan(60);
  });

  it('caps the TTL at 90 days for an incident time in the future', async () => {
    const store = createKvsStore();
    await store.put(inc({ version: 2, at: new Date(Date.now() + 86_400_000).toISOString() }));
    expect((setOptions.get('inc:p1:2') as { ttl: { value: number } }).ttl.value).toBe(INCIDENT_TTL_SECONDS);
  });

  it('keys a write marker by page and version, with a 10 minute TTL by default', async () => {
    const store = createKvsStore();
    await store.putWriteMarker('4423681', 5, { message: 'Restored by Edit Guard (edit 4 removed 100% of text, 1 table)', writer: 'app' });
    expect([...data.keys()]).toEqual(['write-marker:4423681:5']);
    expect(setOptions.get('write-marker:4423681:5')).toEqual({ ttl: { value: WRITE_MARKER_TTL_SECONDS, unit: 'SECONDS' } });
    expect(WRITE_MARKER_TTL_SECONDS).toBe(600);
  });

  // KVS deletes expired keys lazily (up to 48 h later, developer.atlassian.com storage reference), so a
  // read can still return them: the store checks the expiry itself.
  it('ignores a write marker past its expiry that KVS has not deleted yet', async () => {
    const store = createKvsStore();
    await store.putWriteMarker('p1', 3, { message: 'Restored by Edit Guard (x)', writer: 'app' });
    data.set('write-marker:p1:3', { ...(data.get('write-marker:p1:3') as object), expiresAt: Date.now() - 1000 });
    expect(await store.getWriteMarker('p1', 3)).toBeUndefined();
  });

  it('settings saved before page comments existed read as comments after auto-restores', async () => {
    data.set('settings:s1', { autoRestore: false, sensitivity: 'strict' });
    expect(await createKvsStore().getSettings('s1')).toEqual({ autoRestore: false, sensitivity: 'strict', comments: 'auto-restores' });
  });

  it.each([
    [false, 'off'],
    [true, 'auto-restores'],
  ] as const)('reads the old notify %s as comments %s, and drops the old field', async (notify, comments) => {
    data.set('settings:s1', { autoRestore: true, sensitivity: 'normal', notify, updatedBy: 'acct-admin', updatedAt: '2026-11-29T00:00:00.000Z' });
    expect(await createKvsStore().getSettings('s1')).toEqual({
      autoRestore: true,
      sensitivity: 'normal',
      comments,
      updatedBy: 'acct-admin',
      updatedAt: '2026-11-29T00:00:00.000Z',
    });
  });

  it('a stored comments value wins over an old notify field next to it', async () => {
    data.set('settings:s1', { autoRestore: true, sensitivity: 'normal', notify: false, comments: 'all' });
    expect((await createKvsStore().getSettings('s1')).comments).toBe('all');
  });

  it('keeps the site default under its own key, apart from every space key (D1)', async () => {
    await createKvsStore().setSiteSettings({ autoRestore: true, sensitivity: 'normal', comments: 'off' }, 'acct-site-admin');
    expect([...data.keys()]).toEqual(['site-settings']);
    expect(data.get('site-settings')).toEqual({
      autoRestore: true,
      sensitivity: 'normal',
      comments: 'off',
      updatedBy: 'acct-site-admin',
      updatedAt: expect.any(String),
    });
    await createKvsStore().clearSettings('s1');
    expect([...data.keys()]).toEqual(['site-settings']);
  });

  it('a space saved before the site default existed keeps its own settings (D2)', async () => {
    data.set('settings:s1', { autoRestore: true, sensitivity: 'normal', comments: 'auto-restores' });
    expect(await createKvsStore().resolveSettings('s1')).toMatchObject({ source: 'space', settings: { autoRestore: true } });
  });

  it('writes only the new comments field', async () => {
    await createKvsStore().setSettings('s1', { autoRestore: true, sensitivity: 'normal', comments: 'off' });
    expect(data.get('settings:s1')).toEqual({ autoRestore: true, sensitivity: 'normal', comments: 'off', updatedAt: expect.any(String) });
  });

  it('does not return an incident past its 90 days that KVS has not deleted yet', async () => {
    const store = createKvsStore();
    const old = inc({ version: 2, at: new Date(Date.now() - (INCIDENT_TTL_SECONDS + 3600) * 1000).toISOString() });
    await store.put(old);
    expect(data.has('inc:p1:2')).toBe(true);
    expect(await store.get('p1:2')).toBeUndefined();
    expect(await store.listBySpace('s1', 10)).toEqual([]);
    expect(await store.forPage('p1')).toEqual([]);
    expect(await store.update('p1:2', { status: 'dismissed' })).toBeUndefined();
  });

  it('claimNotification writes notified:<id> with FAIL_IF_EXISTS', async () => {
    await createKvsStore().claimNotification('p1:2');
    expect(setOptions.get('notified:p1:2')).toMatchObject({ keyPolicy: 'FAIL_IF_EXISTS' });
  });

  it('recordAutoRestore writes auto-restored:<pageId>:<id> with a one hour TTL (C6)', async () => {
    await createKvsStore().recordAutoRestore('p1', 'p1:2');
    expect([...data.keys()]).toEqual(['auto-restored:p1:p1:2']);
    expect(setOptions.get('auto-restored:p1:p1:2')).toEqual({ ttl: { value: 3600, unit: 'SECONDS' } });
  });

  it('autoRestoresSince ignores a record past its time that KVS has not deleted yet (C6)', async () => {
    data.set('auto-restored:p1:p1:2', { at: Date.now() - 2 * 3600_000 });
    data.set('auto-restored:p1:p1:4', { at: Date.now() });
    expect(await createKvsStore().autoRestoresSince('p1', Date.now() - 3600_000)).toBe(1);
  });

  it('claimNotification passes a given TTL (C6)', async () => {
    await createKvsStore().claimNotification('cap:p1', 3600);
    expect(setOptions.get('notified:cap:p1')).toEqual({ keyPolicy: 'FAIL_IF_EXISTS', ttl: { value: 3600, unit: 'SECONDS' } });
  });

  it('putComment writes comment:<id> with the incident TTL (C7)', async () => {
    await createKvsStore().putComment('p1:2', { id: 'c9', version: 1, body: '<p>x</p>' });
    expect([...data.keys()]).toEqual(['comment:p1:2']);
    expect(setOptions.get('comment:p1:2')).toEqual({ ttl: { value: INCIDENT_TTL_SECONDS, unit: 'SECONDS' } });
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

/* ---- Proposals: an agent's confirmed destructive change, stored and not written (src/store/proposals.ts) ---- */

const DAY_S = 86_400;
const proposalReport = { ...report, level: 'wipe' as const, textRemovedRatio: 1, excerpt: 'Escalation steps', removedHeadings: ['Escalation'] };
const newProposal = (over: Partial<NewProposal> = {}): NewProposal => ({
  id: `p1:4:${'a1b2c3d4'}`,
  pageId: 'p1',
  spaceId: 's1',
  baseVersion: 4,
  report: proposalReport,
  reason: 'Moved to the new runbook',
  accountId: 'u-agent',
  at: new Date().toISOString(),
  tool: 'safe-update-page',
  keeps: ['Summary'],
  keepsTotal: 1,
  status: 'proposed',
  ...over,
});

describe.each(impls)('ProposalStore (%s)', (_name, make) => {
  let store: IncidentStore;
  beforeEach(() => {
    data.clear();
    store = make();
  });

  it('stores a proposal with its body and reads both back', async () => {
    const stored = await store.putProposal(newProposal(), '<p>short</p>');
    expect(stored).toMatchObject({ id: 'p1:4:a1b2c3d4', chunks: 1, bodyChars: 12, bodyHash: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(await store.getProposal('p1:4:a1b2c3d4')).toEqual(stored);
    expect(await store.getProposalBody(stored)).toBe('<p>short</p>');
  });

  it('round-trips a 200 KB body with characters outside ASCII', async () => {
    const body = ('<p>Zürich 東京 ' + '"quoted" & <b>bold</b> ' + '😀').repeat(9000).slice(0, 200_000);
    const stored = await store.putProposal(newProposal(), body);
    expect(stored.chunks).toBeGreaterThan(1);
    expect(await store.getProposalBody(stored)).toBe(body);
  });

  it('lists the proposals of a page newest first, and of a space and of every space', async () => {
    const old = await store.putProposal(newProposal({ id: 'p1:2:00000001', at: new Date(Date.now() - 60_000).toISOString() }), '<p/>');
    const recent = await store.putProposal(newProposal({ id: 'p1:4:00000002' }), '<p/>');
    await store.putProposal(newProposal({ id: 'p2:1:00000003', pageId: 'p2', spaceId: 's2' }), '<p/>');
    expect((await store.proposalsForPage('p1')).map((p) => p.id)).toEqual([recent.id, old.id]);
    expect((await store.listProposalPage({ spaceId: 's1' }, 10)).proposals.map((p) => p.id)).toEqual([recent.id, old.id]);
    expect((await store.listProposalPage({}, 10)).proposals).toHaveLength(3);
    const first = await store.listProposalPage({}, 2);
    expect(first.proposals).toHaveLength(2);
    expect((await store.listProposalPage({}, 2, first.cursor)).proposals).toHaveLength(1);
  });

  it('does not list a page whose id only starts with the same digits', async () => {
    await store.putProposal(newProposal({ id: 'p12:1:00000001', pageId: 'p12' }), '<p/>');
    expect(await store.proposalsForPage('p1')).toEqual([]);
  });

  it('updates the status only from the expected one, and clears the removed text once decided', async () => {
    const p = await store.putProposal(newProposal(), '<p/>');
    expect(await store.updateProposal(p.id, { status: 'declined', resolvedBy: 'u9' }, { expect: 'approved' })).toBe(false);
    const out = await store.updateProposal(p.id, { status: 'declined', resolvedBy: 'u9', pageId: 'evil', baseVersion: 99 }, { expect: 'proposed' });
    expect(out).toMatchObject({ status: 'declined', resolvedBy: 'u9', pageId: 'p1', baseVersion: 4 });
    const read = await store.getProposal(p.id);
    expect(read?.report.excerpt).toBe('');
    expect(read?.report.removedHeadings).toEqual([]);
    expect(read?.keeps).toEqual([]);
    expect(read?.reason).toBe('Moved to the new runbook');
    expect(await store.updateProposal('nope:1:00000000', { status: 'declined' }, { expect: 'proposed' })).toBeUndefined();
  });

  it('deletes the body, after which it reads as missing', async () => {
    const p = await store.putProposal(newProposal(), '<p>body</p>');
    await store.deleteProposalBody(p);
    expect(await store.getProposalBody(p)).toBeUndefined();
  });

  it('gives one pending slot per page: the holder is named, and only the holder can release it', async () => {
    expect(await store.takeProposalSlot('p1', 'p1:4:aaaaaaaa')).toBeUndefined();
    expect(await store.takeProposalSlot('p1', 'p1:4:bbbbbbbb')).toBe('p1:4:aaaaaaaa');
    expect(await store.pendingProposalId('p1')).toBe('p1:4:aaaaaaaa');
    await store.releaseProposalSlot('p1', 'p1:4:bbbbbbbb');
    expect(await store.pendingProposalId('p1')).toBe('p1:4:aaaaaaaa');
    await store.releaseProposalSlot('p1', 'p1:4:aaaaaaaa');
    expect(await store.pendingProposalId('p1')).toBeUndefined();
    expect(await store.takeProposalSlot('p1', 'p1:4:bbbbbbbb')).toBeUndefined();
  });

  it('lets exactly one of two concurrent callers take the slot', async () => {
    const [a, b] = await Promise.all([store.takeProposalSlot('p1', 'x:1:aaaaaaaa'), store.takeProposalSlot('p1', 'x:1:bbbbbbbb')]);
    expect([a, b].filter((h) => h === undefined)).toHaveLength(1);
  });
});

describe('ProposalStore on KVS: chunks, TTLs, integrity', () => {
  beforeEach(() => data.clear());
  const ttlOf = (k: string) => (setOptions.get(k) as { ttl?: { value: number; unit: string } } | undefined)?.ttl;

  it('splits a 200 KB body into chunks that each stay well under the 240 KiB value limit, even escaped', async () => {
    // The worst case for JSON: control characters are written as \u001f, six bytes each.
    const body = '\u001f'.repeat(PROPOSAL_CHUNK_CHARS) + '<p>' + 'ü'.repeat(200_000 - PROPOSAL_CHUNK_CHARS - 3);
    const p = await createKvsStore().putProposal(newProposal(), body);
    const chunkKeys = [...data.keys()].filter((k) => k.startsWith('proposal-body:')).sort();
    expect(chunkKeys).toHaveLength(p.chunks);
    expect(p.chunks).toBe(Math.ceil(200_000 / PROPOSAL_CHUNK_CHARS));
    for (const k of chunkKeys) expect(Buffer.byteLength(JSON.stringify(data.get(k)), 'utf8'), k).toBeLessThan(240 * 1024);
    expect(await createKvsStore().getProposalBody(p)).toBe(body);
  });

  it('reads a body with a missing chunk, or one that does not match its hash, as missing', async () => {
    const store = createKvsStore();
    const body = 'x'.repeat(PROPOSAL_CHUNK_CHARS * 2 + 10);
    const p = await store.putProposal(newProposal(), body);
    data.set(`proposal-body:${p.id}:1`, 'y'.repeat(PROPOSAL_CHUNK_CHARS));
    expect(await store.getProposalBody(p)).toBeUndefined();
    data.delete(`proposal-body:${p.id}:1`);
    expect(await store.getProposalBody(p)).toBeUndefined();
  });

  it('puts a TTL on every key: 7 days for the body and the slot, 14 days for the record and its index keys', async () => {
    const store = createKvsStore();
    await store.takeProposalSlot('p1', 'p1:4:a1b2c3d4');
    await store.putProposal(newProposal(), 'x'.repeat(PROPOSAL_CHUNK_CHARS + 1));
    const keys = [...data.keys()].sort();
    expect(keys.map((k) => k.replace(/\d{13}/, 'T'))).toEqual([
      'proposal-body:p1:4:a1b2c3d4:0',
      'proposal-body:p1:4:a1b2c3d4:1',
      'proposal-recent:T:p1:4:a1b2c3d4',
      'proposal-slot:p1',
      'proposal-space:s1:T:p1:4:a1b2c3d4',
      'proposal:p1:4:a1b2c3d4',
    ]);
    for (const k of keys) {
      const ttl = ttlOf(k);
      expect(ttl?.unit, k).toBe('SECONDS');
      const want = k.startsWith('proposal-body:') || k === 'proposal-slot:p1' ? PROPOSAL_WINDOW_SECONDS : PROPOSAL_RECORD_TTL_SECONDS;
      expect(Math.abs((ttl?.value ?? 0) - want), k).toBeLessThan(60);
    }
    expect(PROPOSAL_WINDOW_SECONDS).toBe(7 * DAY_S);
    expect(setOptions.get('proposal-slot:p1')).toMatchObject({ keyPolicy: 'FAIL_IF_EXISTS' });
  });

  it('an update keeps the record TTL counted from the proposal time', async () => {
    const store = createKvsStore();
    const at = new Date(Date.now() - 3 * DAY_S * 1000).toISOString();
    const p = await store.putProposal(newProposal({ at }), '<p/>');
    await store.updateProposal(p.id, { status: 'declined' }, { expect: 'proposed' });
    expect(Math.abs((ttlOf(`proposal:${p.id}`)?.value ?? 0) - 11 * DAY_S)).toBeLessThan(60);
  });

  it('a slot past its expiry that KVS has not deleted yet is free', async () => {
    const store = createKvsStore();
    await store.takeProposalSlot('p1', 'p1:4:aaaaaaaa');
    data.set('proposal-slot:p1', { id: 'p1:4:aaaaaaaa', expiresAt: Date.now() - 1000 });
    expect(await store.pendingProposalId('p1')).toBeUndefined();
    expect(await store.takeProposalSlot('p1', 'p1:4:bbbbbbbb')).toBeUndefined();
    expect(await store.pendingProposalId('p1')).toBe('p1:4:bbbbbbbb');
  });

  it('writes the record last, so a failed index write leaves no record without its keys (fix round 1)', async () => {
    const { kvs } = await import('@forge/kvs');
    const real = kvs.set.bind(kvs);
    const spy = vi.spyOn(kvs, 'set').mockImplementation((async (k: string, v: unknown, o?: unknown) => {
      if (k.startsWith('proposal-space:')) throw new Error('kvs down');
      return real(k, v, o as never);
    }) as typeof kvs.set);
    await expect(createKvsStore().putProposal(newProposal(), '<p/>')).rejects.toThrow('kvs down');
    expect([...data.keys()].filter((k) => k.startsWith('proposal:'))).toEqual([]);
    spy.mockRestore();
  });

  it('remembers when the slot was taken', async () => {
    const store = createKvsStore();
    const before = Date.now();
    await store.takeProposalSlot('p1', 'p1:4:aaaaaaaa');
    const slot = await store.proposalSlot('p1');
    expect(slot?.id).toBe('p1:4:aaaaaaaa');
    expect(slot?.takenAt).toBeGreaterThanOrEqual(before);
  });

  it('rethrows a storage failure when taking the slot that is not a held slot', async () => {
    const { kvs } = await import('@forge/kvs');
    const spy = vi.spyOn(kvs, 'set').mockRejectedValueOnce(new Error('kvs down'));
    await expect(createKvsStore().takeProposalSlot('p1', 'p1:4:aaaaaaaa')).rejects.toThrow('kvs down');
    spy.mockRestore();
  });
});
