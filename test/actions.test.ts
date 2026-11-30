import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@forge/api', () => ({ default: {}, route: () => '' }));
vi.mock('@forge/kvs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@forge/kvs')>()),
  kvs: {},
  WhereConditions: {},
}));

import { Conflict, ConfluenceError, NotFound, NotPermitted, type PageVersion } from '../src/confluence/client';
import { onPageUpdate } from '../src/guard/on-update';
import { RESTORE_PREFIX } from '../src/guard/restore';
import {
  createMcpActions,
  MAX_STORAGE_CHARS,
  type McpClient,
  type McpDeps,
} from '../src/mcp/actions';
import { createMemoryStore, type Incident, type IncidentStore } from '../src/store/incidents';

const fixture = (name: string, side: 'before' | 'after'): string =>
  readFileSync(new URL(`./fixtures/${name}.${side}.xml`, import.meta.url), 'utf8');

const SPACE = '4292621';
const OTHER_SPACE = '777';
const PAGE = '4423681';
const HIDDEN = '4292913';
const USER = 'acct-agent-user';
const NOW = Date.parse('2026-11-30T12:00:00.000Z');

const typo = { before: fixture('typo-fix', 'before'), after: fixture('typo-fix', 'after') };
const emptied = { before: fixture('body-emptied', 'before'), after: fixture('body-emptied', 'after') };
const forty = { before: fixture('forty-percent-removed', 'before'), after: fixture('forty-percent-removed', 'after') };

type Version = { storage: string; message: string; authorId: string };
type FakePage = { title: string; spaceId: string; versions: Version[]; canView: boolean; canEdit: boolean };

/** Fake Confluence as seen by the calling user, with the app's view for the trigger. */
function fakeConfluence() {
  const pages = new Map<string, FakePage>();
  const hooks = { afterWrite: undefined as undefined | ((pageId: string, version: number) => Promise<void>) };
  const page = (id: string) => {
    const p = pages.get(id);
    if (!p) throw new NotFound(`page ${id}`);
    return p;
  };
  const view = (id: string, n: number): PageVersion => {
    const v = page(id).versions[n - 1];
    if (!v) throw new NotFound(`page ${id} v${n}`);
    return { pageId: id, spaceId: page(id).spaceId, title: page(id).title, version: n, ...v };
  };
  const client = {
    getCurrent: vi.fn(async (id: string, as: 'app' | 'user') => {
      if (as === 'user' && !page(id).canView) throw new NotPermitted(`page ${id}`);
      return view(id, page(id).versions.length);
    }),
    getPageVersion: vi.fn(async (id: string, n: number, _as: 'app' | 'user') => view(id, n)),
    updatePage: vi.fn(
      async (id: string, storage: string, baseVersion: number, message: string, _as: 'user', title: string) => {
        const p = page(id);
        if (!p.canView || !p.canEdit) throw new NotPermitted(`update page ${id}`);
        if (baseVersion !== p.versions.length) throw new Conflict(`update page ${id}`);
        p.title = title;
        p.versions.push({ storage, message, authorId: USER });
        await hooks.afterWrite?.(id, p.versions.length);
        return { newVersion: p.versions.length, authorId: USER };
      },
    ),
    restoreVersion: vi.fn(async (id: string, n: number, message: string, as: 'app' | 'user') => {
      const p = page(id);
      if (as === 'user' && !p.canEdit) throw new NotPermitted(`restore page ${id}`);
      p.versions.push({ storage: p.versions[n - 1].storage, message, authorId: as === 'app' ? 'app' : USER });
      return { newVersion: p.versions.length };
    }),
    viewPage: vi.fn(async (id: string) =>
      pages.get(id)?.canView ? { title: page(id).title, webui: `/spaces/EG/pages/${id}` } : undefined,
    ),
    pageOperations: vi.fn(async (_id: string) => []),
    spaceOperations: vi.fn(async (_id: string) => []),
    spaceIdByKey: vi.fn(async (key: string) => (key === 'EGSPIKE' ? SPACE : undefined)),
    spacesById: vi.fn(async (_ids: string[]) => new Map<string, { key: string; name: string }>()),
    // The demo pages button is not an MCP tool; these are never called here.
    pageTitleTaken: vi.fn(async (_spaceId: string, _title: string): Promise<boolean> => {
      throw new Error('not used by MCP');
    }),
    createPage: vi.fn(async (_spaceId: string, _title: string, _storage: string): Promise<{ id: string }> => {
      throw new Error('not used by MCP');
    }),
    createFooterComment: vi.fn(async (_id: string, _storage: string, _as: 'app') => ({ id: 'c1' })),
  } satisfies McpClient & { getPageVersion: unknown; createFooterComment: unknown };
  const addPage = (id: string, storages: string[], over: Partial<FakePage> = {}) =>
    pages.set(id, {
      title: `Page ${id}`,
      spaceId: SPACE,
      versions: storages.map((storage) => ({ storage, message: '', authorId: 'acct-human' })),
      canView: true,
      canEdit: true,
      ...over,
    });
  return { client, pages, page, addPage, hooks };
}

let store: IncidentStore;
let fake: ReturnType<typeof fakeConfluence>;
let log: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;
let actions: ReturnType<typeof createMcpActions>;

const deps = (): McpDeps => ({ client: fake.client, store, sleep: async () => {}, now: () => NOW });

beforeEach(() => {
  store = createMemoryStore();
  fake = fakeConfluence();
  log = vi.spyOn(console, 'log').mockImplementation(() => {});
  error = vi.spyOn(console, 'error').mockImplementation(() => {});
  actions = createMcpActions(deps());
});
afterEach(() => vi.restoreAllMocks());

const caller = { accountId: USER };
const allLogs = () => [...log.mock.calls, ...error.mock.calls].map((c) => String(c[0])).join('\n');
const incidents = () => store.listRecent(50);

const report = {
  level: 'flag' as const,
  textRemovedRatio: 0.55,
  lost: { headings: 1, tables: 1, images: 0, macros: 0, links: 0 },
  excerpt: 'Escalation steps for on-call',
};
const incident = (over: Partial<Incident> & { version: number }): Incident => ({
  id: `${over.pageId ?? PAGE}:${over.version}`,
  pageId: PAGE,
  spaceId: SPACE,
  prevVersion: over.version - 1,
  editorId: 'acct-editor',
  at: new Date(NOW - 3_600_000 + over.version * 1000).toISOString(),
  report,
  status: 'open',
  ...over,
});

describe('get_page', () => {
  it('returns the title, version and storage body read as the calling user', async () => {
    fake.addPage(PAGE, ['<p>one</p>', '<p>two</p>']);
    const out = await actions.get_page({ pageId: PAGE });
    expect(out).toEqual({
      pageId: PAGE,
      spaceId: SPACE,
      title: `Page ${PAGE}`,
      version: 2,
      storage: '<p>two</p>',
      truncated: false,
    });
    expect(fake.client.getCurrent).toHaveBeenCalledWith(PAGE, 'user');
  });

  it('caps a large body and says it must not be written back', async () => {
    const big = `<p>${'x'.repeat(MAX_STORAGE_CHARS + 10)}</p>`;
    fake.addPage(PAGE, [big]);
    const out = await actions.get_page({ pageId: PAGE });
    expect(out).toMatchObject({ truncated: true, version: 1 });
    expect((out as { storage: string }).storage).toHaveLength(MAX_STORAGE_CHARS);
    expect((out as { note: string }).note).toMatch(/do not write it back/i);
  });

  it('answers not-found, with no title or body, for a page the user cannot view', async () => {
    fake.addPage(HIDDEN, ['<p>secret</p>'], { canView: false, title: 'Secret plans' });
    const out = await actions.get_page({ pageId: HIDDEN });
    expect(out).toEqual({ status: 'not-found', message: expect.any(String) });
    expect(JSON.stringify(out)).not.toMatch(/Secret|secret/);
  });

  it('refuses a page id that is not a number without calling Confluence', async () => {
    expect(await actions.get_page({ pageId: '../spaces' })).toMatchObject({ status: 'invalid' });
    expect(fake.client.getCurrent).not.toHaveBeenCalled();
  });
});

describe('safe_update_page', () => {
  it('writes an ordinary change as the user on top of the version it read', async () => {
    fake.addPage(PAGE, [typo.before]);
    const out = await actions.safe_update_page({ pageId: PAGE, storage: typo.after, baseVersion: 1 }, caller);
    expect(out).toEqual({ status: 'written', version: 2 });
    const [id, storage, base, message, as, title] = fake.client.updatePage.mock.calls[0];
    expect([id, storage, base, as, title]).toEqual([PAGE, typo.after, 1, 'user', `Page ${PAGE}`]);
    expect(message.startsWith(RESTORE_PREFIX)).toBe(false);
    expect(await incidents()).toEqual([]);
    expect(await store.getIntent(`${PAGE}:2`)).toBeUndefined();
  });

  it('refuses a wipe without confirmation, saying what would be lost and how to confirm', async () => {
    fake.addPage(PAGE, [emptied.before]);
    const out = await actions.safe_update_page({ pageId: PAGE, storage: emptied.after, baseVersion: 1 }, caller);
    expect(out).toMatchObject({
      status: 'refused',
      level: 'wipe',
      textRemovedRatio: 1,
      lost: expect.objectContaining({ headings: expect.any(Number), tables: expect.any(Number) }),
      excerpt: expect.any(String),
    });
    const r = out as { hint: string; excerpt: string };
    expect(r.excerpt.length).toBeGreaterThan(0);
    expect(r.hint).toContain('confirm_destructive');
    expect(r.hint).toContain('reason');
    expect(fake.client.updatePage).not.toHaveBeenCalled();
    expect(fake.page(PAGE).versions).toHaveLength(1);
  });

  it('still refuses when confirm_destructive is true but the reason is empty or blank', async () => {
    fake.addPage(PAGE, [emptied.before]);
    for (const reason of [undefined, '', '   ']) {
      const out = await actions.safe_update_page(
        { pageId: PAGE, storage: emptied.after, baseVersion: 1, confirm_destructive: true, reason },
        caller,
      );
      expect(out).toMatchObject({ status: 'refused', level: 'wipe' });
      expect((out as { hint: string }).hint).toContain('reason');
    }
    expect(fake.client.updatePage).not.toHaveBeenCalled();
  });

  it('writes a confirmed wipe and records it as open with the agent reason, intent first', async () => {
    fake.addPage(PAGE, [emptied.before]);
    let intentAtWrite: unknown;
    fake.client.updatePage.mockImplementationOnce(async (id, storage, base, message, _as, title) => {
      intentAtWrite = await store.getIntent(`${PAGE}:2`);
      fake.page(id).title = title;
      fake.page(id).versions.push({ storage, message, authorId: USER });
      return { newVersion: base + 1, authorId: USER };
    });
    const out = await actions.safe_update_page(
      {
        pageId: PAGE,
        storage: emptied.after,
        baseVersion: 1,
        confirm_destructive: true,
        reason: '  Archiving: content moved to the new runbook  ',
      },
      caller,
    );
    expect(out).toEqual({ status: 'written', version: 2 });
    expect(intentAtWrite).toMatchObject({ reason: 'Archiving: content moved to the new runbook', accountId: USER, baseVersion: 1 });
    const [i, ...rest] = await incidents();
    expect(rest).toEqual([]);
    expect(i).toMatchObject({
      id: `${PAGE}:2`,
      pageId: PAGE,
      spaceId: SPACE,
      version: 2,
      prevVersion: 1,
      editorId: USER,
      status: 'open',
      agentReason: 'Archiving: content moved to the new runbook',
      at: new Date(NOW).toISOString(),
    });
    expect(i.report.level).toBe('wipe');
    expect(await store.getIntent(`${PAGE}:2`)).toBeUndefined();
  });

  it('says so when the trigger restored the write before the tool recorded it', async () => {
    fake.addPage(PAGE, [emptied.before]);
    // The trigger saw no intent (for example it expired), recorded the wipe and restored it as v3.
    fake.hooks.afterWrite = async () => {
      await store.put(incident({ version: 2, report: { ...report, level: 'wipe' }, status: 'auto-restored', restoredVersion: 3 }));
    };
    const out = await actions.safe_update_page(
      { pageId: PAGE, storage: emptied.after, baseVersion: 1, confirm_destructive: true, reason: 'Archiving' },
      caller,
    );
    expect(out).toMatchObject({ status: 'auto-restored', version: 2, restoredVersion: 3 });
    expect((out as { message: string }).message).toMatch(/restored/i);
    expect(await store.get(`${PAGE}:2`)).toMatchObject({ status: 'auto-restored', agentReason: 'Archiving' });
  });

  it('says Edit Guard is restoring when the trigger recorded the wipe without the reason and has not finished', async () => {
    fake.addPage(PAGE, [emptied.before]);
    fake.hooks.afterWrite = async () => {
      await store.put(incident({ version: 2, report: { ...report, level: 'wipe' }, status: 'open' }));
    };
    const out = await actions.safe_update_page(
      { pageId: PAGE, storage: emptied.after, baseVersion: 1, confirm_destructive: true, reason: 'Archiving' },
      caller,
    );
    expect(out).toMatchObject({ status: 'auto-restored', version: 2 });
    expect((out as { restoredVersion?: number }).restoredVersion).toBeUndefined();
  });

  it('moves the intent and records the incident under the version Confluence actually wrote', async () => {
    fake.addPage(PAGE, [emptied.before]);
    let intents: unknown[] = [];
    fake.client.updatePage.mockImplementationOnce(async (id, storage, _base, message) => {
      fake.page(id).versions.push({ storage: '<p>someone</p>', message: '', authorId: 'acct-human' });
      fake.page(id).versions.push({ storage, message, authorId: USER });
      return { newVersion: 3, authorId: USER };
    });
    const putIntent = vi.spyOn(store, 'putIntent');
    const out = await actions.safe_update_page(
      { pageId: PAGE, storage: emptied.after, baseVersion: 1, confirm_destructive: true, reason: 'Archiving' },
      caller,
    );
    intents = putIntent.mock.calls.map((c) => c[0]);
    expect(out).toEqual({
      status: 'written-over-newer-edit',
      version: 3,
      expectedVersion: 2,
      message: expect.stringMatching(/version 3.+get-page/),
    });
    expect(intents).toEqual([`${PAGE}:2`, `${PAGE}:3`]);
    expect(await store.getIntent(`${PAGE}:2`)).toBeUndefined();
    expect((await incidents()).map((i) => [i.id, i.prevVersion, i.agentReason])).toEqual([[`${PAGE}:3`, 2, 'Archiving']]);
    expect(allLogs()).toContain('"unexpected-version"');
  });

  it('caps a long reason', async () => {
    fake.addPage(PAGE, [emptied.before]);
    await actions.safe_update_page(
      { pageId: PAGE, storage: emptied.after, baseVersion: 1, confirm_destructive: true, reason: 'r'.repeat(2000) },
      caller,
    );
    expect((await incidents())[0].agentReason).toHaveLength(500);
  });

  describe('a confirmed wipe and the trigger (either order: one open incident with the reason, no restore)', () => {
    const confirmed = {
      pageId: PAGE,
      storage: emptied.after,
      baseVersion: 1,
      confirm_destructive: true,
      reason: 'Archiving',
    };
    const event = (version: number) => ({
      eventType: 'avi:confluence:updated:page',
      eventCreatedDate: new Date(NOW + 2000).toISOString(),
      content: {
        id: PAGE,
        space: { id: Number(SPACE) },
        version: { number: version, by: { accountId: USER } },
      },
    });
    const trigger = async (version: number) => {
      await onPageUpdate(event(version), { client: fake.client, store, sleep: async () => {} });
    };
    beforeEach(() => fake.addPage(PAGE, [emptied.before]));

    it('trigger runs while the tool is still writing', async () => {
      fake.hooks.afterWrite = async (_id, version) => trigger(version);
      expect(await actions.safe_update_page(confirmed, caller)).toEqual({ status: 'written', version: 2 });
      expect(fake.client.restoreVersion).not.toHaveBeenCalled();
      expect((await incidents()).map((i) => [i.id, i.status, i.agentReason])).toEqual([
        [`${PAGE}:2`, 'open', 'Archiving'],
      ]);
      expect(fake.page(PAGE).versions).toHaveLength(2);
      expect(fake.client.createFooterComment).not.toHaveBeenCalled();
    });

    it('trigger runs after the tool recorded the incident', async () => {
      expect(await actions.safe_update_page(confirmed, caller)).toEqual({ status: 'written', version: 2 });
      await trigger(2);
      expect(fake.client.restoreVersion).not.toHaveBeenCalled();
      expect((await incidents()).map((i) => [i.id, i.status, i.agentReason])).toEqual([
        [`${PAGE}:2`, 'open', 'Archiving'],
      ]);
      expect(fake.page(PAGE).versions).toHaveLength(2);
    });

    it('an ordinary wipe by a person on the same page is still restored', async () => {
      fake.addPage(PAGE, [emptied.before, emptied.after]);
      const humanEvent = event(2);
      humanEvent.content.version.by.accountId = 'acct-human';
      await onPageUpdate(humanEvent, { client: fake.client, store, sleep: async () => {} });
      expect(fake.client.restoreVersion).toHaveBeenCalledTimes(1);
    });
  });

  it('returns conflict and writes nothing when the base version is not the latest', async () => {
    fake.addPage(PAGE, [typo.before, typo.before, typo.before]);
    const out = await actions.safe_update_page(
      { pageId: PAGE, storage: emptied.after, baseVersion: 2, confirm_destructive: true, reason: 'x' },
      caller,
    );
    expect(out).toEqual({ status: 'conflict', currentVersion: 3, message: expect.any(String) });
    expect(fake.client.updatePage).not.toHaveBeenCalled();
    expect(await store.getIntent(`${PAGE}:3`)).toBeUndefined();
  });

  it('returns conflict when an edit lands between the check and the write, and drops its intent', async () => {
    fake.addPage(PAGE, [emptied.before]);
    fake.client.updatePage.mockImplementationOnce(async () => {
      fake.page(PAGE).versions.push({ storage: '<p>someone</p>', message: '', authorId: 'acct-human' });
      throw new Conflict(`update page ${PAGE}`);
    });
    const out = await actions.safe_update_page(
      { pageId: PAGE, storage: emptied.after, baseVersion: 1, confirm_destructive: true, reason: 'x' },
      caller,
    );
    expect(out).toMatchObject({ status: 'conflict', currentVersion: 2 });
    expect(await store.getIntent(`${PAGE}:2`)).toBeUndefined();
    expect(await incidents()).toEqual([]);
  });

  it('reads a 400 after an edit landed in between as a conflict, since the version moved', async () => {
    fake.addPage(PAGE, [typo.before]);
    fake.client.updatePage.mockImplementationOnce(async () => {
      fake.page(PAGE).versions.push({ storage: '<p>someone</p>', message: '', authorId: 'acct-human' });
      throw new ConfluenceError('update failed with HTTP 400', 400);
    });
    const out = await actions.safe_update_page({ pageId: PAGE, storage: typo.after, baseVersion: 1 }, caller);
    expect(out).toMatchObject({ status: 'conflict', currentVersion: 2 });
  });

  it('answers rejected, not conflict, for a 409 while the page has not moved (space needs approval)', async () => {
    fake.addPage(PAGE, [emptied.before]);
    fake.client.updatePage.mockRejectedValueOnce(new Conflict(`update page ${PAGE}`));
    const out = await actions.safe_update_page(
      { pageId: PAGE, storage: emptied.after, baseVersion: 1, confirm_destructive: true, reason: 'x' },
      caller,
    );
    expect(out).toMatchObject({ status: 'rejected' });
    expect((out as { message: string }).message).toMatch(/approval/);
    expect(await store.getIntent(`${PAGE}:2`)).toBeUndefined();
  });

  it('answers not-permitted and drops its intent when the user cannot edit the page', async () => {
    fake.addPage(PAGE, [emptied.before], { canEdit: false });
    const out = await actions.safe_update_page(
      { pageId: PAGE, storage: emptied.after, baseVersion: 1, confirm_destructive: true, reason: 'x' },
      caller,
    );
    expect(out).toMatchObject({ status: 'not-permitted' });
    expect(await store.getIntent(`${PAGE}:2`)).toBeUndefined();
    expect(await incidents()).toEqual([]);
  });

  it.each([503, 408])('keeps its intent after a %i, which may still land, so the trigger still honours the reason', async (status) => {
    fake.addPage(PAGE, [emptied.before]);
    fake.client.updatePage.mockRejectedValueOnce(new ConfluenceError(`update failed with HTTP ${status}`, status));
    const out = await actions.safe_update_page(
      { pageId: PAGE, storage: emptied.after, baseVersion: 1, confirm_destructive: true, reason: 'x' },
      caller,
    );
    expect(out).toMatchObject({ status: 'error' });
    expect((out as { message: string }).message).toMatch(/may or may not have landed.+get-page/);
    expect((out as { message: string }).message).not.toMatch(/rejected/);
    expect(await store.getIntent(`${PAGE}:2`)).toMatchObject({ reason: 'x' });
  });

  it('writes nothing when the intent cannot be stored', async () => {
    fake.addPage(PAGE, [emptied.before]);
    vi.spyOn(store, 'putIntent').mockRejectedValueOnce(new Error('kvs down'));
    const out = await actions.safe_update_page(
      { pageId: PAGE, storage: emptied.after, baseVersion: 1, confirm_destructive: true, reason: 'x' },
      caller,
    );
    expect(out).toMatchObject({ status: 'error' });
    expect(fake.client.updatePage).not.toHaveBeenCalled();
  });

  it('answers rate-limited on a 429 and unauthorized on a 401, not invalid storage', async () => {
    fake.addPage(PAGE, [typo.before]);
    fake.client.updatePage.mockRejectedValueOnce(new ConfluenceError('update failed with HTTP 429', 429));
    const limited = await actions.safe_update_page({ pageId: PAGE, storage: typo.after, baseVersion: 1 }, caller);
    expect(limited).toMatchObject({ status: 'rate-limited' });
    expect((limited as { message: string }).message).toMatch(/try again/i);
    fake.client.updatePage.mockRejectedValueOnce(new ConfluenceError('update failed with HTTP 401', 401));
    const unauth = await actions.safe_update_page({ pageId: PAGE, storage: typo.after, baseVersion: 1 }, caller);
    expect(unauth).toMatchObject({ status: 'unauthorized' });
    expect((unauth as { message: string }).message).toMatch(/authenticate/i);
    fake.client.getCurrent.mockRejectedValueOnce(new ConfluenceError('page failed with HTTP 401', 401));
    expect(await actions.get_page({ pageId: PAGE })).toMatchObject({ status: 'unauthorized' });
  });

  it('answers rejected when Confluence refuses the body (400)', async () => {
    fake.addPage(PAGE, [typo.before]);
    fake.client.updatePage.mockRejectedValueOnce(new ConfluenceError('update failed with HTTP 400', 400));
    const out = await actions.safe_update_page({ pageId: PAGE, storage: typo.after, baseVersion: 1 }, caller);
    expect(out).toMatchObject({ status: 'rejected' });
  });

  it('answers not-found with nothing about a page the user cannot view, and writes nothing', async () => {
    fake.addPage(HIDDEN, [emptied.before], { canView: false, title: 'Secret plans' });
    const out = await actions.safe_update_page({ pageId: HIDDEN, storage: emptied.after, baseVersion: 1 }, caller);
    expect(out).toEqual({ status: 'not-found', message: expect.any(String) });
    expect(fake.client.updatePage).not.toHaveBeenCalled();
  });

  it('scores with the space sensitivity', async () => {
    fake.addPage(PAGE, [forty.before]);
    await store.setSettings(SPACE, { autoRestore: true, sensitivity: 'strict', comments: 'auto-restores' });
    const out = await actions.safe_update_page({ pageId: PAGE, storage: forty.after, baseVersion: 1 }, caller);
    expect(out).toMatchObject({ status: 'refused', level: 'flag' });
  });

  it('refuses malformed input without calling Confluence', async () => {
    fake.addPage(PAGE, [typo.before]);
    const bad = [
      { pageId: PAGE, storage: 5, baseVersion: 1 },
      { pageId: PAGE, storage: '<p/>', baseVersion: 0 },
      { pageId: PAGE, storage: '<p/>', baseVersion: 1.5 },
      { pageId: 'abc', storage: '<p/>', baseVersion: 1 },
    ];
    for (const input of bad) {
      expect(await actions.safe_update_page(input as never, caller)).toMatchObject({ status: 'invalid' });
    }
    expect(fake.client.getCurrent).not.toHaveBeenCalled();
  });

  it('logs ids and outcomes only: no body, excerpt or reason', async () => {
    fake.addPage(PAGE, [emptied.before]);
    await actions.safe_update_page({ pageId: PAGE, storage: emptied.after, baseVersion: 1 }, caller);
    await actions.safe_update_page(
      { pageId: PAGE, storage: emptied.after, baseVersion: 1, confirm_destructive: true, reason: 'Archiving runbook' },
      caller,
    );
    const text = allLogs();
    expect(text).toContain('"refused"');
    expect(text).toContain('"written"');
    expect(text).not.toMatch(/Archiving runbook/);
    const excerpt = (await incidents())[0].report.excerpt;
    expect(excerpt.length).toBeGreaterThan(0);
    expect(text).not.toContain(excerpt);
  });
});

describe('list_flagged_edits', () => {
  beforeEach(() => {
    fake.addPage(PAGE, ['<p>a</p>']);
    fake.addPage(HIDDEN, ['<p>b</p>'], { canView: false, title: 'Secret plans' });
    fake.addPage('555', ['<p>c</p>'], { spaceId: OTHER_SPACE });
  });

  it('lists incidents newest first and omits pages the user cannot view', async () => {
    await store.put(incident({ version: 3 }));
    await store.put(incident({ version: 4, pageId: HIDDEN, report: { ...report, excerpt: 'secret excerpt' } }));
    await store.put(incident({ version: 5, agentReason: 'Archiving', status: 'open' }));
    const out = await actions.list_flagged_edits({});
    expect('edits' in out).toBe(true);
    const { edits } = out as { edits: Array<Record<string, unknown>> };
    expect(edits.map((e) => e.incidentId)).toEqual([`${PAGE}:5`, `${PAGE}:3`]);
    expect(edits[0]).toMatchObject({
      incidentId: `${PAGE}:5`,
      pageId: PAGE,
      spaceId: SPACE,
      title: `Page ${PAGE}`,
      version: 5,
      prevVersion: 4,
      level: 'flag',
      lost: '55% of text, 1 table, 1 heading',
      status: 'open',
      agentReason: 'Archiving',
    });
    expect(JSON.stringify(out)).not.toMatch(/secret|Secret|4292913/);
  });

  it('filters by space id or space key', async () => {
    await store.put(incident({ version: 3 }));
    await store.put(incident({ version: 4, pageId: '555', spaceId: OTHER_SPACE }));
    const byId = (await actions.list_flagged_edits({ spaceId: OTHER_SPACE })) as { edits: Array<{ pageId: string }> };
    expect(byId.edits.map((e) => e.pageId)).toEqual(['555']);
    const byKey = (await actions.list_flagged_edits({ spaceId: 'EGSPIKE' })) as { edits: Array<{ pageId: string }> };
    expect(byKey.edits.map((e) => e.pageId)).toEqual([PAGE]);
    expect(await actions.list_flagged_edits({ spaceId: 'NOPE' })).toMatchObject({ status: 'not-found' });
  });

  it('defaults to 20 and caps the limit at 50', async () => {
    for (let v = 2; v < 80; v++) await store.put(incident({ version: v }));
    expect(((await actions.list_flagged_edits({})) as { edits: unknown[] }).edits).toHaveLength(20);
    expect(((await actions.list_flagged_edits({ limit: 500 })) as { edits: unknown[] }).edits).toHaveLength(50);
    expect(((await actions.list_flagged_edits({ limit: 3 })) as { edits: unknown[] }).edits).toHaveLength(3);
  });

  it('reads further when the newest incidents are on pages the user cannot view', async () => {
    for (let v = 2; v < 4; v++) await store.put(incident({ version: v }));
    for (let v = 10; v < 30; v++) await store.put(incident({ version: v, pageId: HIDDEN })); // four reads of 5
    const out = (await actions.list_flagged_edits({ limit: 5 })) as { edits: Array<{ incidentId: string }>; more?: boolean };
    expect(out.edits.map((e) => e.incidentId)).toEqual([`${PAGE}:3`, `${PAGE}:2`]);
    expect(out.more).toBeUndefined();
  });

  it('stops after five reads and says there may be more', async () => {
    for (let v = 10; v < 40; v++) await store.put(incident({ version: v, pageId: HIDDEN }));
    await store.put(incident({ version: 2 }));
    const out = (await actions.list_flagged_edits({ limit: 5 })) as { edits: unknown[]; more?: boolean };
    expect(out).toEqual({ edits: [], more: true });
    expect(fake.client.viewPage).toHaveBeenCalledTimes(1);
  });

  it('leaves a page out when its view check fails, rather than failing the list', async () => {
    await store.put(incident({ version: 3 }));
    fake.client.viewPage.mockRejectedValueOnce(new ConfluenceError('boom', 500));
    expect(await actions.list_flagged_edits({})).toEqual({ edits: [] });
  });
});

describe('list_flagged_edits keeps removed content out (A4, A7)', () => {
  it('returns no excerpt and no section titles, even for pages the user can view', async () => {
    fake.addPage(PAGE, ['<p>a</p>']);
    await store.put(incident({ version: 3, report: { ...report, removedHeadings: ['Escalation contacts'] } }));
    const out = (await actions.list_flagged_edits({})) as { edits: Array<Record<string, unknown>> };
    expect(out.edits).toHaveLength(1);
    expect(out.edits[0]).not.toHaveProperty('excerpt');
    expect(out.edits[0]).not.toHaveProperty('removedHeadings');
    expect(JSON.stringify(out)).not.toMatch(/Escalation/);
  });
});

describe('restore_page', () => {
  it("records the calling user as the one who restored (A5)", async () => {
    fake.addPage(PAGE, ['<p>full</p>', '<p/>']);
    await store.put(incident({ version: 2 }));
    await actions.restore_page({ incidentId: `${PAGE}:2` }, caller);
    const i = await store.get(`${PAGE}:2`);
    expect(i).toMatchObject({ status: 'restored', resolvedBy: USER });
    expect(Date.parse(i?.resolvedAt ?? '')).not.toBeNaN();
  });

  it('restores an open incident as the user and says which version it wrote', async () => {
    fake.addPage(PAGE, ['<p>full</p>', '<p/>']);
    await store.put(incident({ version: 2, agentReason: 'Archiving' }));
    const out = await actions.restore_page({ incidentId: `${PAGE}:2` }, caller);
    expect(out).toMatchObject({ status: 'restored', restoredVersion: 3 });
    expect(fake.client.restoreVersion).toHaveBeenCalledWith(PAGE, 1, expect.stringMatching(/^Restored by Edit Guard/), 'user');
    expect(fake.page(PAGE).versions[2].storage).toBe('<p>full</p>');
    expect(await store.get(`${PAGE}:2`)).toMatchObject({ status: 'restored', restoredVersion: 3 });
  });

  it('answers changed-since and writes nothing when the page moved on', async () => {
    fake.addPage(PAGE, ['<p>full</p>', '<p/>', '<p>newer</p>']);
    await store.put(incident({ version: 2 }));
    expect(await actions.restore_page({ incidentId: `${PAGE}:2` }, caller)).toMatchObject({ status: 'changed-since' });
    expect(fake.client.restoreVersion).not.toHaveBeenCalled();
  });

  it('answers not-found, with no title, excerpt or note, for a page the user cannot view', async () => {
    fake.addPage(HIDDEN, ['<p>a</p>', '<p/>'], { canView: false, title: 'Secret plans' });
    await store.put(incident({ version: 2, pageId: HIDDEN, note: 'secret note' }));
    const out = await actions.restore_page({ incidentId: `${HIDDEN}:2` }, caller);
    expect(out).toEqual({ status: 'not-found', message: expect.any(String) });
    expect(fake.client.restoreVersion).not.toHaveBeenCalled();
    expect(JSON.stringify(out)).not.toMatch(/Secret|secret|Escalation/);
  });

  it('answers not-found for an unknown or malformed id', async () => {
    expect(await actions.restore_page({ incidentId: 'nope:1' }, caller)).toMatchObject({ status: 'not-found' });
    expect(await actions.restore_page({ incidentId: 42 as never }, caller)).toMatchObject({ status: 'not-found' });
  });

  it('refuses an incident that was already handled', async () => {
    fake.addPage(PAGE, ['<p>full</p>', '<p/>', '<p>full</p>']);
    await store.put(incident({ version: 2, status: 'auto-restored', restoredVersion: 3 }));
    expect(await actions.restore_page({ incidentId: `${PAGE}:2` }, caller)).toMatchObject({ status: 'not-allowed' });
    expect(fake.client.restoreVersion).not.toHaveBeenCalled();
  });

  it('answers error, not a thrown failure, when Edit Guard storage fails', async () => {
    vi.spyOn(store, 'get').mockRejectedValueOnce(new Error('kvs down'));
    expect(await actions.restore_page({ incidentId: `${PAGE}:2` }, caller)).toMatchObject({ status: 'error' });
  });

  it('refuses and writes nothing when the call names no user', async () => {
    fake.addPage(PAGE, ['<p>full</p>', '<p/>']);
    await store.put(incident({ version: 2 }));
    expect(await actions.restore_page({ incidentId: `${PAGE}:2` })).toEqual({
      status: 'unknown-user',
      message: 'Edit Guard could not tell which user is calling, so nothing was changed. Sign in to the Edit Guard MCP connection again, then retry.',
    });
    expect(fake.client.restoreVersion).not.toHaveBeenCalled();
    expect((await store.get(`${PAGE}:2`))?.status).toBe('open');
  });

  it('answers busy while the incident is being restored elsewhere', async () => {
    fake.addPage(PAGE, ['<p>full</p>', '<p/>']);
    await store.put(incident({ version: 2 }));
    await store.claimRestore(`${PAGE}:2`);
    expect(await actions.restore_page({ incidentId: `${PAGE}:2` }, caller)).toMatchObject({ status: 'busy' });
  });
});
