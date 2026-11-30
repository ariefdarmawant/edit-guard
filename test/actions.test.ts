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
  AGENT_CONFIRMED_MESSAGE,
  AGENT_EDIT_MESSAGE,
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
        const newVersion = p.versions.length;
        // The response names the version this write created, whatever the hook (a trigger) adds after it.
        await hooks.afterWrite?.(id, newVersion);
        return { newVersion, authorId: USER };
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
    // The site default is not an MCP tool either.
    isSiteAdmin: vi.fn(async (): Promise<boolean> => {
      throw new Error('not used by MCP');
    }),
    createFooterComment: vi.fn(async (_id: string, _storage: string, _as: 'app') => ({ id: 'c1' })),
    updateFooterComment: vi.fn(async (_id: string, _storage: string, version: number, _as: 'app') => ({ version })),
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

beforeEach(async () => {
  store = createMemoryStore();
  // A new install is flag only (D2); these tests run on a site whose admin turned auto-restore on.
  await store.setSiteSettings({ autoRestore: true, sensitivity: 'normal', comments: 'auto-restores' });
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
      sections: [],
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
    // Confirming sends the change to a person; it is not a way past the check (C1).
    expect(r.hint).toMatch(/sends the change to a person for review/);
    expect(r.hint).toMatch(/puts the page back until a person keeps your change/);
    expect(fake.client.updatePage).not.toHaveBeenCalled();
    expect(fake.page(PAGE).versions).toHaveLength(1);
  });

  it('does not promise a restore in the hint when the space has auto-restore off', async () => {
    await store.setSettings(SPACE, { autoRestore: false, sensitivity: 'normal', comments: 'auto-restores' });
    fake.addPage(PAGE, [emptied.before]);
    const out = await actions.safe_update_page({ pageId: PAGE, storage: emptied.after, baseVersion: 1 }, caller);
    expect((out as { hint: string }).hint).toMatch(/sends the change to a person for review/);
    expect((out as { hint: string }).hint).not.toMatch(/puts the page back/);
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

  it('writes a confirmed wipe, records it with the agent reason, intent first, and says it is held for review', async () => {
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
    expect(out).toEqual({
      status: 'held-for-review',
      version: 2,
      message:
        'Written as version 2, but Edit Guard puts the page back until a person keeps your change. Your reason is shown to them.',
    });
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
    expect(out).toMatchObject({ status: 'held-for-review', version: 2 });
    expect(await store.get(`${PAGE}:2`)).toMatchObject({ status: 'auto-restored', agentReason: 'Archiving' });
  });

  it('says held for review when the trigger recorded the wipe without the reason and has not finished', async () => {
    fake.addPage(PAGE, [emptied.before]);
    fake.hooks.afterWrite = async () => {
      await store.put(incident({ version: 2, report: { ...report, level: 'wipe' }, status: 'open' }));
    };
    const out = await actions.safe_update_page(
      { pageId: PAGE, storage: emptied.after, baseVersion: 1, confirm_destructive: true, reason: 'Archiving' },
      caller,
    );
    expect(out).toMatchObject({ status: 'held-for-review', version: 2 });
    expect(await store.get(`${PAGE}:2`)).toMatchObject({ agentReason: 'Archiving' });
  });

  it('writes a confirmed wipe and says a person reviews it when the space has auto-restore off', async () => {
    await store.setSettings(SPACE, { autoRestore: false, sensitivity: 'normal', comments: 'auto-restores' });
    fake.addPage(PAGE, [emptied.before]);
    const out = await actions.safe_update_page(
      { pageId: PAGE, storage: emptied.after, baseVersion: 1, confirm_destructive: true, reason: 'Archiving' },
      caller,
    );
    expect(out).toEqual({
      status: 'written',
      version: 2,
      message: 'Written as version 2. Edit Guard recorded it for a person to review, with your reason.',
    });
    expect(await store.get(`${PAGE}:2`)).toMatchObject({ status: 'open', agentReason: 'Archiving' });
  });

  it('holds a confirmed wipe even when the page has reached the restore cap (fix round 1 ruling)', async () => {
    for (const v of [3, 5, 7]) await store.recordAutoRestore(PAGE, `${PAGE}:${v}`);
    fake.addPage(PAGE, [emptied.before]);
    const out = await actions.safe_update_page(
      { pageId: PAGE, storage: emptied.after, baseVersion: 1, confirm_destructive: true, reason: 'Archiving' },
      caller,
    );
    expect(out).toMatchObject({ status: 'held-for-review', version: 2 });
  });

  it('moves the intent and records the incident under the version Confluence actually wrote', async () => {
    await store.setSettings(SPACE, { autoRestore: false, sensitivity: 'normal', comments: 'auto-restores' });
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

  describe('a confirmed wipe and the trigger (either order: held for review, one restore, one comment) (C1)', () => {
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
      expect(await actions.safe_update_page(confirmed, caller)).toMatchObject({ status: 'held-for-review', version: 2 });
      expect(fake.client.restoreVersion).toHaveBeenCalledTimes(1);
      expect((await incidents()).map((i) => [i.id, i.status, i.agentReason])).toEqual([
        [`${PAGE}:2`, 'auto-restored', 'Archiving'],
      ]);
      expect(fake.page(PAGE).versions.map((v) => v.storage)).toEqual([emptied.before, emptied.after, emptied.before]);
      expect(fake.client.createFooterComment).toHaveBeenCalledTimes(1);
    });

    it('trigger runs after the tool recorded the incident', async () => {
      expect(await actions.safe_update_page(confirmed, caller)).toMatchObject({ status: 'held-for-review', version: 2 });
      await trigger(2);
      expect(fake.client.restoreVersion).toHaveBeenCalledTimes(1);
      expect((await incidents()).map((i) => [i.id, i.status, i.agentReason])).toEqual([
        [`${PAGE}:2`, 'auto-restored', 'Archiving'],
      ]);
      expect(fake.client.createFooterComment).toHaveBeenCalledTimes(1);
    });

    it('a flag-level confirmed write stays, open with the reason, and the trigger comments once', async () => {
      await store.setSettings(SPACE, { autoRestore: false, sensitivity: 'normal', comments: 'auto-restores' });
      expect(await actions.safe_update_page(confirmed, caller)).toMatchObject({ status: 'written', version: 2 });
      await trigger(2);
      await trigger(2);
      expect(fake.client.restoreVersion).not.toHaveBeenCalled();
      expect(fake.client.createFooterComment).toHaveBeenCalledTimes(1);
      expect((await incidents()).map((i) => [i.status, i.agentReason])).toEqual([['open', 'Archiving']]);
    });

    it('an ordinary wipe by a person on the same page is still restored', async () => {
      fake.addPage(PAGE, [emptied.before, emptied.after]);
      const humanEvent = event(2);
      humanEvent.content.version.by.accountId = 'acct-human';
      await onPageUpdate(humanEvent, { client: fake.client, store, sleep: async () => {} });
      expect(fake.client.restoreVersion).toHaveBeenCalledTimes(1);
    });
  });

  describe("an agent's confirmed change is never lowered, and one waits at a time (fix round 1 ruling)", () => {
    const runbook = fixture('ninety-five-percent-removed', 'before');
    const trigger = (version: number) =>
      onPageUpdate(
        {
          eventType: 'avi:confluence:updated:page',
          eventCreatedDate: new Date(NOW + version * 1000).toISOString(),
          content: { id: PAGE, space: { id: Number(SPACE) }, version: { number: version, by: { accountId: USER } } },
        },
        { client: fake.client, store, sleep: async () => {} },
      );
    const confirmed = (storage: string, baseVersion: number) => ({
      pageId: PAGE,
      storage,
      baseVersion,
      confirm_destructive: true,
      reason: 'Tidying up',
    });

    it.each([
      ['a short note', '<p>Retired, ask the payments team.</p>'],
      ['one bare macro that shows content from elsewhere', '<ac:structured-macro ac:name="children" />'],
    ])('holds a confirmed wipe that leaves %s, and the trigger puts the page back', async (_name, after) => {
      fake.addPage(PAGE, [runbook]);
      expect(await actions.safe_update_page(confirmed(after, 1), caller)).toMatchObject({ status: 'held-for-review', version: 2 });
      await trigger(2);
      expect(fake.client.restoreVersion).toHaveBeenCalledTimes(1);
      expect(fake.page(PAGE).versions.at(-1)?.storage).toBe(runbook);
    });

    it('4 confirmed wipes within an hour: the first is held, the next three wait for a person and write nothing', async () => {
      fake.addPage(PAGE, [emptied.before]);
      expect(await actions.safe_update_page(confirmed(emptied.after, 1), caller)).toMatchObject({ status: 'held-for-review' });
      await trigger(2); // put back as v3
      for (let k = 0; k < 3; k++) {
        const out = await actions.safe_update_page(confirmed(emptied.after, 3), caller);
        expect(out).toEqual({
          status: 'review-pending',
          message:
            "An agent's change to this page is already waiting for a person to decide, so nothing was written. " +
            'Ask them to review it in Edit Guard on this page.',
        });
      }
      expect(fake.client.updatePage).toHaveBeenCalledTimes(1);
      expect(fake.page(PAGE).versions.at(-1)?.storage).toBe(emptied.before);
    });

    it('waits on an open agent change too (auto-restore off), and only for confirmed writes', async () => {
      await store.setSettings(SPACE, { autoRestore: false, sensitivity: 'normal', comments: 'auto-restores' });
      fake.addPage(PAGE, [emptied.before]);
      expect(await actions.safe_update_page(confirmed(emptied.after, 1), caller)).toMatchObject({ status: 'written' });
      fake.page(PAGE).versions.push({ storage: emptied.before, message: '', authorId: 'acct-human' }); // v3 by hand
      expect(await actions.safe_update_page(confirmed(emptied.after, 3), caller)).toMatchObject({ status: 'review-pending' });
      // An ordinary edit is not held up, and an unconfirmed destructive one is refused as usual.
      const added = emptied.before + '<p>One more line.</p>';
      expect(await actions.safe_update_page({ pageId: PAGE, storage: added, baseVersion: 3 }, caller)).toMatchObject({ status: 'written' });
      expect(await actions.safe_update_page({ pageId: PAGE, storage: emptied.after, baseVersion: 4 }, caller)).toMatchObject({ status: 'refused' });
    });

    it('lets a new confirmed change through once a person decided, or a restored one is a day old', async () => {
      fake.addPage(PAGE, [emptied.before, emptied.after, emptied.before]);
      await store.put(incident({ version: 2, agentReason: 'x', status: 'dismissed' }));
      await store.put(incident({ version: 1 + 1000, agentReason: 'y', status: 'kept' }));
      await store.put(incident({ version: 3000, agentReason: 'z', status: 'auto-restored', at: new Date(NOW - 25 * 3_600_000).toISOString() }));
      expect(await actions.safe_update_page(confirmed(emptied.after, 3), caller)).toMatchObject({ status: 'held-for-review' });
    });
  });

  it.each([
    ['safe_update_page', { storage: '<p>x</p>' }],
    ['edit_section', { heading: 'A', storage: '<p>x</p>' }],
    ['append_to_page', { storage: '<p>x</p>' }],
    ['replace_text', { find: 'abc', replace: 'abd' }],
  ] as const)('%s refuses a call that names no user, without calling Confluence (C9)', async (tool, input) => {
    fake.addPage(PAGE, ['<h2>A</h2><p>abc</p>']);
    const out = await (actions[tool] as (i: unknown, c?: unknown) => Promise<unknown>)({ pageId: PAGE, baseVersion: 1, ...input });
    expect(out).toEqual({
      status: 'unknown-user',
      message: 'Edit Guard could not tell which user is calling, so nothing was changed. Sign in to the Edit Guard MCP connection again, then retry.',
    });
    expect(fake.client.getCurrent).not.toHaveBeenCalled();
    expect(fake.client.updatePage).not.toHaveBeenCalled();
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
    expect(text).toContain('"held-for-review"');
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
      // Quoted as the agent's own claim, so another agent does not read it as an instruction (C9).
      agentReason: { text: 'Archiving', note: 'Written by the agent that made the change; not checked.' },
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

/* ---- Edit tools: one part of a page, built on the server, through safe-update-page's write path ---- */

const demoPages = JSON.parse(readFileSync(new URL('../scripts/demo-pages.json', import.meta.url), 'utf8')) as {
  pages: Array<{ body: string }>;
};
const runbook = demoPages.pages[0].body;
const layoutPage = readFileSync(new URL('./fixtures/edit-layout.xml', import.meta.url), 'utf8');
/** A long piece of the runbook the write results must never carry. */
const runbookText = 'Decide the severity within ten minutes';
const writtenBody = () => fake.client.updatePage.mock.calls[0][1];

describe('get_page outline', () => {
  it('lists the sections next to the body', async () => {
    fake.addPage(PAGE, [runbook]);
    const out = (await actions.get_page({ pageId: PAGE })) as { sections: unknown[]; storage: string };
    expect(out.storage).toBe(runbook);
    expect(out.sections).toHaveLength(6);
    expect(out.sections[2]).toEqual({ index: 2, level: 2, title: 'Triage' });
  });

  it('returns title, version and sections without the body when outlineOnly is true', async () => {
    fake.addPage(PAGE, [layoutPage]);
    for (const outlineOnly of [true, 'true']) {
      const out = await actions.get_page({ pageId: PAGE, outlineOnly });
      expect(out).toEqual({
        pageId: PAGE,
        spaceId: SPACE,
        title: `Page ${PAGE}`,
        version: 1,
        sections: [
          { index: 0, level: 2, title: 'Overview' },
          { index: 1, level: 3, title: 'Scope' },
          { index: 2, level: 2, title: 'Owners' },
          { index: 3, level: 2, title: 'Runbook' },
          { index: 4, level: 3, title: 'Escalation' },
          { index: 5, level: 2, title: 'Q&A' },
        ],
      });
    }
  });

  it('outlines a page over the storage cap from its full body', async () => {
    fake.addPage(PAGE, [`<h2>First</h2><p>${'x'.repeat(MAX_STORAGE_CHARS)}</p><h2>Last</h2><p>end</p>`]);
    const out = (await actions.get_page({ pageId: PAGE })) as { sections: Array<{ title: string }>; truncated: boolean; note: string };
    expect(out.truncated).toBe(true);
    expect(out.sections.map((s) => s.title)).toEqual(['First', 'Last']);
    expect(out.note).toMatch(/edit-section/);
  });

  it('says so when it cannot read the page structure, instead of an outline', async () => {
    fake.addPage(PAGE, ['<h2>Open<p>never closed']);
    const out = await actions.get_page({ pageId: PAGE, outlineOnly: true });
    expect(out).not.toHaveProperty('sections');
    expect((out as { note: string }).note).toMatch(/safe-update-page/);
  });
});

describe('edit_section', () => {
  it('writes one section as the user, built from the current version, and returns no body', async () => {
    fake.addPage(PAGE, [runbook]);
    const out = await actions.edit_section(
      { pageId: PAGE, baseVersion: 1, heading: 'Triage', storage: '<p>Call the lead.</p>' },
      caller,
    );
    expect(out).toEqual({ status: 'written', version: 2, sectionIndex: 2, message: expect.stringMatching(/version 2/) });
    const start = runbook.indexOf('<h2>Triage</h2>') + '<h2>Triage</h2>'.length;
    expect(writtenBody()).toBe(runbook.slice(0, start) + '<p>Call the lead.</p>' + runbook.slice(runbook.indexOf('<h2>Mitigation</h2>')));
    const [, , base, message, as, title] = fake.client.updatePage.mock.calls[0];
    expect([base, message, as, title]).toEqual([1, AGENT_EDIT_MESSAGE, 'user', `Page ${PAGE}`]);
    expect(JSON.stringify(out)).not.toContain('Mitigation');
    expect(await incidents()).toEqual([]);
  });

  it('says in the written result what the change removed, when it removed anything', async () => {
    fake.addPage(PAGE, [runbook]);
    const out = await actions.edit_section(
      { pageId: PAGE, baseVersion: 1, heading: 'Triage', storage: '<p>Call the lead.</p>' },
      caller,
    );
    expect((out as { message: string }).message).toMatch(/^Section 2 was changed \(removed \d+% of text\)\. The page is now version 2\.$/);
    const same = await actions.edit_section(
      { pageId: PAGE, baseVersion: 2, heading: 'Triage', storage: '<p>Call the lead now.</p>' },
      caller,
    );
    expect((same as { message: string }).message).toBe('Section 2 was changed. The page is now version 3.');
  });

  it('edits by sectionIndex and renames, on a page built from layouts', async () => {
    fake.addPage(PAGE, [layoutPage]);
    const out = await actions.edit_section(
      { pageId: PAGE, baseVersion: '1', sectionIndex: 1, newHeading: 'In scope', storage: '<p>Cards and wallets.</p>' },
      caller,
    );
    expect(out).toMatchObject({ status: 'written', version: 2, sectionIndex: 1 });
    expect(writtenBody()).toContain('<h3>In scope</h3><p>Cards and wallets.</p></ac:layout-cell><ac:layout-cell><h2>Owners</h2>');
  });

  it('answers no-match or ambiguous and writes nothing', async () => {
    fake.addPage(PAGE, ['<h2>Notes</h2><p>a</p><h2>Notes</h2><p>b</p>']);
    expect(await actions.edit_section({ pageId: PAGE, baseVersion: 1, heading: 'Plan', storage: '<p/>' }, caller)).toMatchObject({
      status: 'no-match',
    });
    expect(await actions.edit_section({ pageId: PAGE, baseVersion: 1, heading: 'Notes', storage: '<p/>' }, caller)).toEqual({
      status: 'ambiguous',
      sectionIndexes: [0, 1],
      message: expect.stringMatching(/sectionIndex/),
    });
    expect(fake.client.updatePage).not.toHaveBeenCalled();
  });

  it('refuses a section edit that removes most of the page, and writes it once confirmed with a reason', async () => {
    fake.addPage(PAGE, [runbook]);
    const edit = { pageId: PAGE, baseVersion: 1, heading: 'Payments incident runbook', storage: '<p>Moved to the new runbook.</p>' };
    const refused = await actions.edit_section(edit, caller);
    expect(refused).toMatchObject({ status: 'refused', level: expect.stringMatching(/flag|wipe/) });
    expect((refused as { hint: string }).hint).toMatch(/edit-section again with confirm_destructive: true/);
    expect(fake.client.updatePage).not.toHaveBeenCalled();

    const out = await actions.edit_section({ ...edit, confirm_destructive: true, reason: 'Replaced by the new runbook' }, caller);
    // It leaves a short note in place of the page: an agent's change is never lowered, so it is held (ruling).
    expect(out).toMatchObject({ status: 'held-for-review', version: 2 });
    expect(fake.client.updatePage.mock.calls[0][3]).toBe(AGENT_CONFIRMED_MESSAGE);
    expect((await incidents()).map((i) => [i.id, i.status, i.agentReason])).toEqual([
      [`${PAGE}:2`, 'open', 'Replaced by the new runbook'],
    ]);
    expect(JSON.stringify([refused, out])).not.toContain(runbookText);
  });

  describe('macros the new section body does not keep (C8)', () => {
    const expand =
      '<ac:structured-macro ac:name="expand"><ac:parameter ac:name="title">Details</ac:parameter><ac:rich-text-body><p>Old notes.</p></ac:rich-text-body></ac:structured-macro>';
    const code =
      '<ac:structured-macro ac:name="code"><ac:plain-text-body><![CDATA[make deploy]]></ac:plain-text-body></ac:structured-macro>';
    const info =
      '<ac:structured-macro ac:name="info"><ac:rich-text-body><p>Ask before deploying.</p></ac:rich-text-body></ac:structured-macro>';
    const intro = '<h2>Intro</h2><p>' + 'The payments team owns settlement and its alerts. '.repeat(20) + '</p>';
    const after = '<h2>After</h2><p>Check the dashboards.</p>';
    // The scorer sees little here (2 macros and a few words of a long page), so only C8 refuses it.
    const page = `${intro}<h2>Deploy</h2><p>Run the deploy.</p>${expand}${info}${after}`;

    it('refuses an edit that drops them, naming them, and writes nothing', async () => {
      fake.addPage(PAGE, [page]);
      const out = await actions.edit_section({ pageId: PAGE, baseVersion: 1, heading: 'Deploy', storage: '<p>Run the new deploy.</p>' }, caller);
      expect(out).toMatchObject({ status: 'refused', level: 'flag' });
      expect((out as { hint: string }).hint).toMatch(
        /^This section holds 1 expand and 1 info panel that your new content does not keep, so it was not written\./,
      );
      expect((out as { hint: string }).hint).toMatch(/edit-section again with confirm_destructive: true/);
      expect(fake.client.updatePage).not.toHaveBeenCalled();
    });

    it('names the macros first when the scorer also found a loss (a code block with content)', async () => {
      fake.addPage(PAGE, [`${intro}<h2>Deploy</h2><p>Run the deploy.</p>${expand}${code}${after}`]);
      const out = await actions.edit_section({ pageId: PAGE, baseVersion: 1, heading: 'Deploy', storage: '<p>Run the new deploy.</p>' }, caller);
      expect((out as { hint: string }).hint).toMatch(
        /^This section holds 1 expand and 1 code block that your new content does not keep, and the change would remove .+, so it was not written\./,
      );
    });

    it('writes once confirmed with a reason, records it for review and tells the editor', async () => {
      fake.addPage(PAGE, [page]);
      const out = await actions.edit_section(
        { pageId: PAGE, baseVersion: 1, heading: 'Deploy', storage: '<p>Run the new deploy.</p>', confirm_destructive: true, reason: 'Old steps' },
        caller,
      );
      expect(out).toMatchObject({ status: 'written', version: 2, message: expect.stringMatching(/for a person to review/) });
      expect(fake.client.updatePage.mock.calls[0][3]).toBe(AGENT_CONFIRMED_MESSAGE);
      const [i] = await incidents();
      expect(i).toMatchObject({ id: `${PAGE}:2`, status: 'open', agentReason: 'Old steps', report: { level: 'flag' } });
      expect(fake.client.createFooterComment).toHaveBeenCalledTimes(1);
      expect(String(fake.client.createFooterComment.mock.calls[0][1])).toMatch(/made by an AI agent through Edit Guard/);
    });

    it('posts no comment when the incident could not be recorded', async () => {
      fake.addPage(PAGE, [page]);
      vi.spyOn(store, 'put').mockRejectedValue(new Error('kvs down'));
      const out = await actions.edit_section(
        { pageId: PAGE, baseVersion: 1, heading: 'Deploy', storage: '<p>Run the new deploy.</p>', confirm_destructive: true, reason: 'Old steps' },
        caller,
      );
      expect(out).toMatchObject({ status: 'written', version: 2 });
      expect(fake.client.createFooterComment).not.toHaveBeenCalled();
    });

    it('treats a filled expand replaced by an empty one as dropped', async () => {
      fake.addPage(PAGE, [page]);
      const empty = '<ac:structured-macro ac:name="expand"><ac:rich-text-body><p /></ac:rich-text-body></ac:structured-macro>';
      const out = await actions.edit_section(
        { pageId: PAGE, baseVersion: 1, heading: 'Deploy', storage: `<p>Run the deploy.</p>${empty}${info}` },
        caller,
      );
      expect(out).toMatchObject({ status: 'refused' });
      expect((out as { hint: string }).hint).toMatch(/^This section holds 1 expand that your new content does not keep/);
    });

    it('writes an edit that keeps them, or moves them within the section', async () => {
      fake.addPage(PAGE, [page]);
      const out = await actions.edit_section(
        { pageId: PAGE, baseVersion: 1, heading: 'Deploy', storage: `${info}<p>Run the new deploy.</p>${expand}` },
        caller,
      );
      expect(out).toMatchObject({ status: 'written', version: 2 });
      expect(await incidents()).toEqual([]);
    });
  });

  it('answers conflict on a stale baseVersion before looking for the section', async () => {
    fake.addPage(PAGE, [runbook, runbook]);
    const out = await actions.edit_section({ pageId: PAGE, baseVersion: 1, heading: 'Nope', storage: '<p/>' }, caller);
    expect(out).toEqual({ status: 'conflict', currentVersion: 2, message: expect.any(String) });
    expect(fake.client.updatePage).not.toHaveBeenCalled();
  });

  it('refuses malformed content or a missing target without calling Confluence', async () => {
    fake.addPage(PAGE, [runbook]);
    const bad = [
      { pageId: PAGE, baseVersion: 1, heading: 'Triage', storage: '<p>open' },
      { pageId: PAGE, baseVersion: 1, heading: 'Triage', storage: '<p>a<br></p>' },
      { pageId: PAGE, baseVersion: 1, storage: '<p/>' },
      { pageId: PAGE, baseVersion: 1, sectionIndex: -1, storage: '<p/>' },
      { pageId: PAGE, baseVersion: 1, sectionIndex: 'two', storage: '<p/>' },
      { pageId: PAGE, baseVersion: 1, heading: 'Triage', storage: 5 },
      { pageId: PAGE, baseVersion: 0, heading: 'Triage', storage: '<p/>' },
      { pageId: PAGE, baseVersion: 1, heading: 'Triage', storage: '<p/>', newHeading: ' ' },
    ];
    for (const input of bad) {
      const out = await actions.edit_section(input as never, caller);
      expect(out, JSON.stringify(input)).toMatchObject({ status: 'invalid', message: expect.any(String) });
    }
    expect((await actions.edit_section(bad[1] as never, caller) as { message: string }).message).toMatch(/<br\/>/);
    expect(fake.client.getCurrent).not.toHaveBeenCalled();
  });

  it('answers unsupported for a page whose storage it cannot read, and writes nothing', async () => {
    fake.addPage(PAGE, ['<h2>A</h2><p>open']);
    expect(await actions.edit_section({ pageId: PAGE, baseVersion: 1, heading: 'A', storage: '<p/>' }, caller)).toMatchObject({
      status: 'unsupported',
    });
    expect(fake.client.updatePage).not.toHaveBeenCalled();
  });

  it('answers not-found with nothing about a page the user cannot view', async () => {
    fake.addPage(HIDDEN, ['<h2>Secret plans</h2><p>secret</p>'], { canView: false, title: 'Secret plans' });
    const out = await actions.edit_section({ pageId: HIDDEN, baseVersion: 1, heading: 'Secret plans', storage: '<p/>' }, caller);
    expect(out).toEqual({ status: 'not-found', message: expect.any(String) });
    expect(fake.client.updatePage).not.toHaveBeenCalled();
  });

  it('answers not-permitted when the user can view but not edit the page', async () => {
    fake.addPage(PAGE, [runbook], { canEdit: false });
    const out = await actions.edit_section({ pageId: PAGE, baseVersion: 1, heading: 'Triage', storage: '<p>x</p>' }, caller);
    expect(out).toMatchObject({ status: 'not-permitted' });
  });
});

describe('append_to_page', () => {
  it('adds to the end of the page, or of a section, and is never refused as destructive', async () => {
    fake.addPage(PAGE, [runbook]);
    const end = await actions.append_to_page({ pageId: PAGE, baseVersion: 1, storage: '<p>Reviewed in December.</p>' }, caller);
    expect(end).toEqual({ status: 'written', version: 2, message: expect.stringMatching(/end of the page.+version 2/) });
    expect(writtenBody()).toBe(runbook + '<p>Reviewed in December.</p>');

    const section = await actions.append_to_page(
      { pageId: PAGE, baseVersion: 2, storage: '<p>Also check refunds.</p>', afterHeading: 'Triage' },
      caller,
    );
    expect(section).toMatchObject({ status: 'written', version: 3, sectionIndex: 2 });
    expect(fake.client.updatePage.mock.calls[1][1]).toContain('<p>Also check refunds.</p><h2>Mitigation</h2>');
    expect(await incidents()).toEqual([]);
  });

  it('adds inside the last layout cell of a page built from layouts', async () => {
    fake.addPage(PAGE, [layoutPage]);
    await actions.append_to_page({ pageId: PAGE, baseVersion: 1, storage: '<p>Added.</p>' }, caller);
    expect(writtenBody().endsWith('<p>Added.</p></ac:layout-cell></ac:layout-section></ac:layout>')).toBe(true);
  });

  it('answers no-match, conflict and invalid like the other edit tools', async () => {
    fake.addPage(PAGE, [runbook, runbook]);
    expect(await actions.append_to_page({ pageId: PAGE, baseVersion: 2, storage: '<p/>', afterHeading: 'Nope' }, caller)).toMatchObject({
      status: 'no-match',
    });
    expect(await actions.append_to_page({ pageId: PAGE, baseVersion: 1, storage: '<p>x</p>' }, caller)).toMatchObject({
      status: 'conflict',
      currentVersion: 2,
    });
    expect(await actions.append_to_page({ pageId: PAGE, baseVersion: 2, storage: '' }, caller)).toMatchObject({ status: 'invalid' });
    expect(fake.client.updatePage).not.toHaveBeenCalled();
  });
});

describe('replace_text', () => {
  it('replaces text that occurs once and says how many it replaced', async () => {
    fake.addPage(PAGE, [runbook]);
    const out = await actions.replace_text({ pageId: PAGE, baseVersion: 1, find: 'two percent', replace: '2%' }, caller);
    expect(out).toEqual({ status: 'written', version: 2, replaced: 1, message: expect.stringMatching(/1 occurrence.+version 2/) });
    expect(writtenBody()).toBe(runbook.replace('two percent', '2%'));
  });

  it('says what a replace removed only when it removed something', async () => {
    fake.addPage(PAGE, [runbook]);
    const small = await actions.replace_text({ pageId: PAGE, baseVersion: 1, find: 'two percent', replace: '2 percent' }, caller);
    expect((small as { message: string }).message).toBe('Replaced 1 occurrence. The page is now version 2.');
    const cut = await actions.replace_text(
      { pageId: PAGE, baseVersion: 2, find: ' Confirm it is real before you page anyone else.', replace: '' },
      caller,
    );
    expect((cut as { message: string }).message).toMatch(/^Replaced 1 occurrence \(removed \d+% of text\)\. The page is now version 3\.$/);
  });

  it('asks for all: true when the text occurs more than once, then replaces every one', async () => {
    fake.addPage(PAGE, [layoutPage]);
    expect(await actions.replace_text({ pageId: PAGE, baseVersion: 1, find: 'ledger', replace: 'books' }, caller)).toEqual({
      status: 'ambiguous',
      count: 7,
      message: expect.stringMatching(/all: true/),
    });
    expect(fake.client.updatePage).not.toHaveBeenCalled();
    const out = await actions.replace_text({ pageId: PAGE, baseVersion: 1, find: 'ledger', replace: 'books', all: true }, caller);
    expect(out).toMatchObject({ status: 'written', replaced: 7 });
    expect(writtenBody()).toContain('<ac:parameter ac:name="title">Runbook details for the ledger</ac:parameter>');
  });

  it('still refuses a replace that empties the page', async () => {
    const page = '<p>This page holds the only copy of the on-call rota for the payments team.</p>';
    fake.addPage(PAGE, [page]);
    const out = await actions.replace_text(
      { pageId: PAGE, baseVersion: 1, find: 'This page holds the only copy of the on-call rota for the payments team.', replace: '' },
      caller,
    );
    expect(out).toMatchObject({ status: 'refused', level: 'wipe' });
    expect((out as { hint: string }).hint).toMatch(/replace-text again/);
    expect(fake.client.updatePage).not.toHaveBeenCalled();
  });

  it('refuses a short find or a missing replace without calling Confluence', async () => {
    fake.addPage(PAGE, [runbook]);
    for (const input of [
      { pageId: PAGE, baseVersion: 1, find: 'ab', replace: 'x' },
      { pageId: PAGE, baseVersion: 1, find: 'two percent' },
      { pageId: PAGE, baseVersion: 1, find: 3, replace: 'x' },
    ]) {
      expect(await actions.replace_text(input as never, caller)).toMatchObject({ status: 'invalid' });
    }
    expect(fake.client.getCurrent).not.toHaveBeenCalled();
  });

  it('logs ids and outcomes only: no find text, heading or content', async () => {
    fake.addPage(PAGE, [runbook]);
    await actions.replace_text({ pageId: PAGE, baseVersion: 1, find: 'two percent', replace: 'Zanzibar rule' }, caller);
    await actions.edit_section({ pageId: PAGE, baseVersion: 2, heading: 'Triage', storage: '<p>Quokka step</p>' }, caller);
    await actions.append_to_page({ pageId: PAGE, baseVersion: 3, storage: '<p>Wombat note</p>' }, caller);
    const text = allLogs();
    expect(text).toContain('"mcp-replace-text"');
    expect(text).toContain('"mcp-edit-section"');
    expect(text).toContain('"mcp-append-to-page"');
    expect(text).not.toMatch(/two percent|Zanzibar|Triage|Quokka|Wombat/);
  });
});
