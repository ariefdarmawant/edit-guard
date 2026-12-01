import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@forge/api', () => ({ default: {}, route: () => '' }));
vi.mock('@forge/kvs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@forge/kvs')>()),
  kvs: {},
  WhereConditions: {},
}));

import { Conflict, ConfluenceError, NotPermitted, type PageVersion } from '../src/confluence/client';
import { RESTORE_PREFIX } from '../src/guard/restore';
import { createMemoryStore, type Incident, type IncidentStore } from '../src/store/incidents';
import type { NewProposal } from '../src/store/proposals';
import { ALL_SPACES_PAGE_KEY, bylineTitle, createUiHandlers, keepMessage, scopeOf, type UiClient } from '../src/ui/resolvers';
import demoData from '../scripts/demo-pages.json';

const SPACE = '4292621';
const OTHER_SPACE = '5550001';
const THIRD_PAGE = '4499001';
const PAGE = '4423681';
const OTHER_PAGE = '4456449';
const NOW = Date.parse('2026-11-30T12:00:00.000Z');
const HOUR = 3_600_000;

type Version = { storage: string; message: string };
type FakePage = { title: string; versions: Version[]; canView: boolean; canEdit: boolean };

/** Fake Confluence as seen by one user: per-page history, view and edit rights, space admin flag. */
function fakeConfluence() {
  const pages = new Map<string, FakePage>();
  const state = {
    spaceAdmin: false,
    /** Confluence admin of the whole site (administer application), for the site default. */
    siteAdmin: false,
    beforeRestore: undefined as undefined | ((pageId: string) => void),
    /** Page titles in the space, for the demo pages button. */
    titles: new Set<string>(),
  };
  const page = (id: string) => {
    const p = pages.get(id);
    if (!p) throw new Error(`no fake page ${id}`);
    return p;
  };
  const view = (id: string, i: number): PageVersion => ({
    pageId: id,
    spaceId: SPACE,
    title: page(id).title,
    version: i + 1,
    message: page(id).versions[i].message,
    authorId: 'someone',
    storage: page(id).versions[i].storage,
  });
  const client = {
    getCurrent: vi.fn(async (id: string, _as: 'app' | 'user') => {
      if (!page(id).canView) throw new NotPermitted(`page ${id}`);
      return view(id, page(id).versions.length - 1);
    }),
    restoreVersion: vi.fn(async (id: string, n: number, message: string, _as: 'app' | 'user') => {
      const p = page(id);
      if (!p.canEdit) throw new NotPermitted(`restore page ${id}`);
      state.beforeRestore?.(id);
      p.versions.push({ storage: p.versions[n - 1].storage, message });
      return { newVersion: p.versions.length };
    }),
    viewPage: vi.fn(async (id: string) =>
      page(id).canView
        ? { title: page(id).title, webui: `/spaces/EG/pages/${id}`, version: page(id).versions.length }
        : undefined,
    ),
    // Approve writes through updatePage; these list and byline tests never approve.
    updatePage: vi.fn(async (): Promise<{ newVersion: number; authorId?: string }> => {
      throw new Error('not used here');
    }),
    currentUserName: vi.fn(async (): Promise<string | undefined> => undefined),
    getVersionDetails: vi.fn(async (id: string, n: number, _as: 'app' | 'user') => {
      const v = view(id, n - 1);
      return { version: v.version, message: v.message, authorId: v.authorId };
    }),
    pageOperations: vi.fn(async (id: string) => {
      if (!page(id).canView) return [];
      const ops = [{ operation: 'read', targetType: 'page' }];
      return page(id).canEdit ? [...ops, { operation: 'update', targetType: 'page' }] : ops;
    }),
    pageTitleTaken: vi.fn(async (_spaceId: string, title: string) => state.titles.has(title)),
    createPage: vi.fn(async (_spaceId: string, title: string, _storage: string) => {
      if (state.titles.has(title)) throw new ConfluenceError('create page failed with HTTP 400', 400);
      state.titles.add(title);
      return { id: String(7000 + state.titles.size) };
    }),
    /** Spaces the user can see, by id: key and name. */
    spacesById: vi.fn(async (ids: string[]) => {
      const known: Record<string, { key: string; name: string }> = {
        [SPACE]: { key: 'EG', name: 'Edit Guard demo' },
        [OTHER_SPACE]: { key: 'OPS', name: 'Operations' },
      };
      return new Map(ids.filter((id) => known[id]).map((id) => [id, known[id]] as const));
    }),
    updateFooterComment: vi.fn(async (_id: string, _storage: string, version: number, _as: 'app') => ({ version })),
    createFooterComment: vi.fn(async (_id: string, _storage: string, _as: 'app') => ({ id: 'c1' })),
    isSiteAdmin: vi.fn(async () => state.siteAdmin),
    spaceOperations: vi.fn(async (_id: string) =>
      state.spaceAdmin
        ? [
            { operation: 'read', targetType: 'space' },
            { operation: 'administer', targetType: 'space' },
          ]
        : [{ operation: 'read', targetType: 'space' }],
    ),
  } satisfies UiClient;
  /** Adds a page with `n` versions: v1..v(n), each with its own body. */
  const addPage = (id: string, n: number, over: Partial<FakePage> = {}) => {
    const versions = Array.from({ length: n }, (_, i) => ({ storage: `<p>body ${i + 1}</p>`, message: '' }));
    pages.set(id, { title: `Page ${id}`, versions, canView: true, canEdit: true, ...over });
  };
  const edit = (id: string, storage = '<p>new</p>') => page(id).versions.push({ storage, message: '' });
  const latest = (id: string) => page(id).versions.length;
  return { client, state, pages, addPage, edit, latest, page };
}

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
  at: new Date(NOW - HOUR).toISOString(),
  report,
  status: 'open',
  ...over,
});

let fake: ReturnType<typeof fakeConfluence>;
let store: IncidentStore;
let ui: ReturnType<typeof createUiHandlers>;
const onPage = { pageId: PAGE };
/** The signed-in user behind a button press; Restore and Keep refuse without one. */
const ME = { accountId: 'acct-me' };
const onSpace = { spaceId: SPACE };

let logged: () => string;

beforeEach(() => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  logged = () => [...log.mock.calls, ...error.mock.calls].map((c) => String(c[0])).join('\n');
  fake = fakeConfluence();
  store = createMemoryStore();
  ui = createUiHandlers({ client: fake.client, store, now: () => NOW, sleep: async () => {} });
});

afterEach(() => vi.restoreAllMocks());

describe('logging', () => {
  it('logs one line per button press with ids and outcome only, never titles or excerpts', async () => {
    fake.addPage(PAGE, 5, { title: 'Payroll runbook' });
    await store.put(incident({ version: 5 }));
    await ui.spaceList({ spaceId: SPACE, limit: 50 });
    await ui.restore({ incidentId: `${PAGE}:5` }, onPage, ME);
    expect(JSON.parse(logged())).toEqual({ action: 'manual-restore', pageId: PAGE, version: 5, result: 'restored' });
    expect(logged()).not.toContain('Payroll');
    expect(logged()).not.toContain(report.excerpt);
  });
});

describe('pageStatus', () => {
  beforeEach(() => {
    fake.addPage(PAGE, 7);
    fake.addPage(OTHER_PAGE, 3);
  });

  it('shows nothing to a user who cannot view the page, even with a forged context', async () => {
    fake.page(PAGE).canView = false;
    await store.put(incident({ version: 2 }));
    await store.put(incident({ version: 4, status: 'auto-restored', restoredVersion: 5 }));
    const s = await ui.pageStatus({ pageId: PAGE });
    expect(s).toEqual({ open: [] });
    expect(JSON.stringify(s)).not.toContain(report.excerpt);
  });

  it('checks the view right once per panel open, as the user', async () => {
    await ui.pageStatus({ pageId: PAGE });
    expect(fake.client.viewPage).toHaveBeenCalledTimes(1);
    expect(fake.client.viewPage).toHaveBeenCalledWith(PAGE);
  });

  it('lists incidents that need a decision, newest first', async () => {
    await store.put(incident({ version: 2, at: new Date(NOW - 3 * HOUR).toISOString() }));
    await store.put(incident({ version: 4, status: 'changed-since', at: new Date(NOW - 2 * HOUR).toISOString() }));
    await store.put(incident({ version: 6, status: 'dismissed', at: new Date(NOW - HOUR).toISOString() }));
    await store.put(incident({ version: 3, pageId: OTHER_PAGE }));
    const s = await ui.pageStatus({ pageId: PAGE });
    expect(s.open.map((i) => i.id)).toEqual([`${PAGE}:4`, `${PAGE}:2`]);
    expect(s.lastAuto).toBeUndefined();
  });

  it('reports the latest incident as lastAuto when it was auto-restored less than 24 hours ago', async () => {
    await store.put(incident({ version: 2, status: 'auto-restored', restoredVersion: 3, at: new Date(NOW - 23 * HOUR).toISOString() }));
    expect((await ui.pageStatus({ pageId: PAGE })).lastAuto?.id).toBe(`${PAGE}:2`);
  });

  it('does not report lastAuto once it is older than 24 hours, or when a later incident exists', async () => {
    await store.put(incident({ version: 2, status: 'auto-restored', restoredVersion: 3, at: new Date(NOW - 25 * HOUR).toISOString() }));
    expect((await ui.pageStatus({ pageId: PAGE })).lastAuto).toBeUndefined();

    await store.put(incident({ version: 5, status: 'auto-restored', restoredVersion: 6, at: new Date(NOW - 2 * HOUR).toISOString() }));
    await store.put(incident({ version: 7, status: 'kept', at: new Date(NOW - HOUR).toISOString() }));
    expect((await ui.pageStatus({ pageId: PAGE })).lastAuto).toBeUndefined();
  });
});

describe('pageStatus: recent decisions (B1)', () => {
  beforeEach(() => fake.addPage(PAGE, 9));
  const decided = (version: number, status: Incident['status'], hoursAgo: number) =>
    incident({ version, status, resolvedBy: 'acct-person', resolvedAt: new Date(NOW - hoursAgo * HOUR).toISOString() });

  it('lists what people decided in the last 24 hours, newest decision first', async () => {
    await store.put(decided(2, 'kept', 2));
    await store.put(decided(4, 'restored', 1));
    await store.put(decided(6, 'dismissed', 25));
    await store.put(incident({ version: 8, status: 'auto-restored', restoredVersion: 9 }));
    const s = await ui.pageStatus({ pageId: PAGE });
    expect(s.recent?.map((i) => i.id)).toEqual([`${PAGE}:4`, `${PAGE}:2`]);
  });

  it('shows at most three, and leaves the key out when there are none', async () => {
    for (const v of [2, 3, 4, 5]) await store.put(decided(v, 'dismissed', 6 - v));
    expect((await ui.pageStatus({ pageId: PAGE })).recent?.map((i) => i.version)).toEqual([5, 4, 3]);
    store = createMemoryStore();
    ui = createUiHandlers({ client: fake.client, store, now: () => NOW, sleep: async () => {} });
    expect(await ui.pageStatus({ pageId: PAGE })).toEqual({ open: [] });
  });

  it('shows nothing to a user who cannot view the page', async () => {
    fake.page(PAGE).canView = false;
    await store.put(decided(4, 'restored', 1));
    expect(await ui.pageStatus({ pageId: PAGE })).toEqual({ open: [] });
  });
});

describe('pageTitle (byline title function)', () => {
  it('does not claim more than Edit Guard knows on a page with no records (B3)', async () => {
    const t = await ui.pageTitle({ pageId: PAGE });
    expect(t).toEqual({ title: 'Edit Guard', tooltip: 'No risky edits recorded on this page.' });
  });

  it('needs no Confluence call and returns only the title and tooltip', async () => {
    await store.put(incident({ version: 2 }));
    const t = await ui.pageTitle({ pageId: PAGE });
    expect(t.title).toBe('Edit Guard: 1 risky edit');
    expect(JSON.stringify(t)).not.toContain(report.excerpt);
    expect(fake.client.viewPage).not.toHaveBeenCalled();
    expect(fake.client.getCurrent).not.toHaveBeenCalled();
  });
});

describe('bylineTitle', () => {
  const auto = incident({ version: 2, status: 'auto-restored', restoredVersion: 3 });
  it('counts open incidents, prefers that over an auto-restore, and falls back to the name', () => {
    expect(bylineTitle({ open: [incident({ version: 2 })] })).toBe('Edit Guard: 1 risky edit');
    expect(bylineTitle({ open: [incident({ version: 2 }), incident({ version: 4 })], lastAuto: auto })).toBe(
      'Edit Guard: 2 risky edits',
    );
    expect(bylineTitle({ open: [], lastAuto: auto })).toBe('Restored automatically');
    expect(bylineTitle({ open: [] })).toBe('Edit Guard');
  });
});

describe('restore', () => {
  it('restores the previous version as the user while the damaged version is still the latest', async () => {
    fake.addPage(PAGE, 5);
    await store.put(incident({ version: 5 }));
    const r = await ui.restore({ incidentId: `${PAGE}:5` }, onPage, ME);
    expect(r.status).toBe('restored');
    expect(fake.client.restoreVersion).toHaveBeenCalledTimes(1);
    const [, target, message, as] = fake.client.restoreVersion.mock.calls[0];
    expect([target, as]).toEqual([4, 'user']);
    expect(message.startsWith(RESTORE_PREFIX)).toBe(true);
    expect(await store.get(`${PAGE}:5`)).toMatchObject({ status: 'restored', restoredVersion: 6 });
    // B4: both versions, so history readers can match them.
    expect(r.message).toBe('Put back version 4 as version 6, so the page is as it was before edit 5. Reload the page to see it.');
  });

  it('returns changed-since and writes nothing when the page changed since the damaging edit', async () => {
    fake.addPage(PAGE, 5);
    fake.edit(PAGE); // v6, a later edit by someone
    await store.put(incident({ version: 5 }));
    const r = await ui.restore({ incidentId: `${PAGE}:5` }, onPage, ME);
    expect(r.status).toBe('changed-since');
    expect(r.message).toMatch(/changed since/i);
    expect(fake.client.restoreVersion).not.toHaveBeenCalled();
    expect(fake.latest(PAGE)).toBe(6);
    expect((await store.get(`${PAGE}:5`))?.status).toBe('changed-since');
  });

  it('passes on the note when a restore raced a newer edit and was undone', async () => {
    fake.addPage(PAGE, 5);
    await store.put(incident({ version: 5 }));
    let once = true;
    fake.state.beforeRestore = (id) => {
      if (once) fake.edit(id); // lands between the latest-version check and the restore
      once = false;
    };
    const r = await ui.restore({ incidentId: `${PAGE}:5` }, onPage, ME);
    expect(r.status).toBe('changed-since');
    expect(r.message).toMatch(/newer edit/i);
  });

  it('says busy and writes nothing while another restore of the incident holds the claim', async () => {
    fake.addPage(PAGE, 5);
    await store.put(incident({ version: 5 }));
    await store.claimRestore(`${PAGE}:5`); // the trigger's auto-restore is in flight
    const r = await ui.restore({ incidentId: `${PAGE}:5` }, onPage, ME);
    expect(r).toMatchObject({
      status: 'busy',
      message: 'Edit Guard is restoring this page right now. Try again in a moment.',
    });
    expect(fake.client.getCurrent).not.toHaveBeenCalled();
    expect(fake.client.restoreVersion).not.toHaveBeenCalled();
  });

  it('releases the claim afterwards, so a following Keep is not refused as busy', async () => {
    fake.addPage(PAGE, 5);
    await store.put(incident({ version: 5 }));
    expect((await ui.restore({ incidentId: `${PAGE}:5` }, onPage, ME)).status).toBe('restored');
    expect((await ui.keepEdit({ incidentId: `${PAGE}:5` }, onPage, ME)).status).toBe('kept');
  });

  it('reports not-permitted when Confluence refuses the user, and leaves the incident open', async () => {
    fake.addPage(PAGE, 5, { canEdit: false });
    await store.put(incident({ version: 5 }));
    const r = await ui.restore({ incidentId: `${PAGE}:5` }, onPage, ME);
    expect(r.status).toBe('not-permitted');
    expect((await store.get(`${PAGE}:5`))?.status).toBe('open');
    // and the claim is released, so someone who may edit can restore at once
    expect(await store.claimRestore(`${PAGE}:5`)).toBe(true);
  });

  it('refuses an incident outside the caller scope (another page, another space)', async () => {
    fake.addPage(OTHER_PAGE, 3);
    await store.put(incident({ version: 3, pageId: OTHER_PAGE }));
    expect((await ui.restore({ incidentId: `${OTHER_PAGE}:3` }, onPage, ME)).status).toBe('not-found');
    expect((await ui.restore({ incidentId: `${OTHER_PAGE}:3` }, { spaceId: '999' }, ME)).status).toBe('not-found');
    expect(fake.client.restoreVersion).not.toHaveBeenCalled();
  });

  it('restores from the space page for an incident in that space', async () => {
    fake.addPage(OTHER_PAGE, 3);
    await store.put(incident({ version: 3, pageId: OTHER_PAGE }));
    expect((await ui.restore({ incidentId: `${OTHER_PAGE}:3` }, onSpace, ME)).status).toBe('restored');
  });

  it('explains a changed-since incident without calling it handled', async () => {
    fake.addPage(PAGE, 7);
    await store.put(incident({ version: 5, status: 'changed-since' }));
    const r = await ui.restore({ incidentId: `${PAGE}:5` }, onPage, ME);
    expect(r.status).toBe('not-allowed');
    expect(r.message).toMatch(/changed since/i);
    expect(r.message).not.toMatch(/already handled/i);
  });

  it('keeps the claim when the restore failed in a way that may still land (timeout, 5xx)', async () => {
    fake.addPage(PAGE, 5);
    await store.put(incident({ version: 5 }));
    fake.client.restoreVersion.mockRejectedValue(new ConfluenceError('restore failed with HTTP 504', 504));
    const r = await ui.restore({ incidentId: `${PAGE}:5` }, onPage, ME);
    expect(r.status).toBe('error');
    expect(await store.claimRestore(`${PAGE}:5`)).toBe(false);
    expect((await ui.restore({ incidentId: `${PAGE}:5` }, onPage, ME)).status).toBe('busy');
  });

  it('refuses an incident that no longer needs a restore', async () => {
    fake.addPage(PAGE, 6);
    await store.put(incident({ version: 5, status: 'auto-restored', restoredVersion: 6 }));
    expect((await ui.restore({ incidentId: `${PAGE}:5` }, onPage, ME)).status).toBe('not-allowed');
    expect(fake.client.restoreVersion).not.toHaveBeenCalled();
  });
});

describe('restore and keepEdit without a known user', () => {
  const NO_USER = 'Edit Guard could not tell who you are, so nothing was changed. Reload the page and try again.';

  it('restore refuses and writes nothing when the call carries no account id', async () => {
    fake.addPage(PAGE, 5);
    await store.put(incident({ version: 5 }));
    for (const actor of [undefined, {}, { accountId: '' }]) {
      expect(await ui.restore({ incidentId: `${PAGE}:5` }, onPage, actor)).toEqual({ status: 'unknown-user', message: NO_USER });
    }
    expect(fake.client.restoreVersion).not.toHaveBeenCalled();
    expect((await store.get(`${PAGE}:5`))?.status).toBe('open');
    expect(await store.claimRestore(`${PAGE}:5`)).toBe(true); // no claim was taken
  });

  it('keepEdit refuses and writes nothing, so its write is never scored and restored again', async () => {
    fake.addPage(PAGE, 6);
    await store.put(incident({ version: 5, status: 'auto-restored', restoredVersion: 6 }));
    expect(await ui.keepEdit({ incidentId: `${PAGE}:5` }, onPage)).toEqual({ status: 'unknown-user', message: NO_USER });
    expect(fake.client.restoreVersion).not.toHaveBeenCalled();
    expect((await store.get(`${PAGE}:5`))?.status).toBe('auto-restored');
  });
});

describe('keepEdit', () => {
  it('after an auto-restore, puts the edit back as the user and marks the incident kept', async () => {
    fake.addPage(PAGE, 6); // v5 the wipe, v6 Edit Guard's restore
    await store.put(incident({ version: 5, status: 'auto-restored', restoredVersion: 6 }));
    const r = await ui.keepEdit({ incidentId: `${PAGE}:5` }, onPage, ME);
    expect(r.status).toBe('kept');
    expect(fake.client.restoreVersion).toHaveBeenCalledWith(PAGE, 5, 'Restored by Edit Guard (kept edit 5 on request)', 'user');
    expect(keepMessage(5).startsWith(RESTORE_PREFIX)).toBe(true); // the trigger must skip it
    expect(fake.page(PAGE).versions[6].storage).toBe(fake.page(PAGE).versions[4].storage);
    expect((await store.get(`${PAGE}:5`))?.status).toBe('kept');
    expect(r.message).toBe('Edit 5 is back on the page as version 7. Reload the page to see it.');
  });

  it('works after a manual restore too', async () => {
    fake.addPage(PAGE, 6);
    await store.put(incident({ version: 5, status: 'restored', restoredVersion: 6 }));
    expect((await ui.keepEdit({ incidentId: `${PAGE}:5` }, onPage, ME)).status).toBe('kept');
    expect((await store.get(`${PAGE}:5`))?.status).toBe('kept');
  });

  it('returns changed-since and changes nothing when the page was edited after the restore', async () => {
    fake.addPage(PAGE, 6);
    fake.edit(PAGE); // v7
    await store.put(incident({ version: 5, status: 'auto-restored', restoredVersion: 6 }));
    const r = await ui.keepEdit({ incidentId: `${PAGE}:5` }, onPage, ME);
    expect(r.status).toBe('changed-since');
    expect(fake.client.restoreVersion).not.toHaveBeenCalled();
    expect((await store.get(`${PAGE}:5`))?.status).toBe('auto-restored');
  });

  it('undoes itself when an edit lands during the keep, and keeps the incident as it was', async () => {
    fake.addPage(PAGE, 6);
    await store.put(incident({ version: 5, status: 'auto-restored', restoredVersion: 6 }));
    let once = true;
    fake.state.beforeRestore = (id) => {
      if (once) fake.edit(id, '<p>newer edit</p>'); // v7 lands, the keep becomes v8
      once = false;
    };
    const r = await ui.keepEdit({ incidentId: `${PAGE}:5` }, onPage, ME);
    expect(r.status).toBe('changed-since');
    expect(fake.latest(PAGE)).toBe(9);
    expect(fake.page(PAGE).versions[8].storage).toBe('<p>newer edit</p>');
    expect(fake.page(PAGE).versions[8].message.startsWith(RESTORE_PREFIX)).toBe(true);
    expect((await store.get(`${PAGE}:5`))?.status).toBe('auto-restored');
  });

  it('is not offered for an open incident', async () => {
    fake.addPage(PAGE, 5);
    await store.put(incident({ version: 5 }));
    expect((await ui.keepEdit({ incidentId: `${PAGE}:5` }, onPage, ME)).status).toBe('not-allowed');
    expect(fake.client.restoreVersion).not.toHaveBeenCalled();
  });

  it('keeps the claim when the keep failed in a way that may still land', async () => {
    fake.addPage(PAGE, 6);
    await store.put(incident({ version: 5, status: 'auto-restored', restoredVersion: 6 }));
    fake.client.restoreVersion.mockRejectedValue(new ConfluenceError('restore failed with HTTP 500', 500));
    expect((await ui.keepEdit({ incidentId: `${PAGE}:5` }, onPage, ME)).status).toBe('error');
    expect(await store.claimRestore(`${PAGE}:5`)).toBe(false);
  });

  it('says busy while the claim is held', async () => {
    fake.addPage(PAGE, 6);
    await store.put(incident({ version: 5, status: 'auto-restored', restoredVersion: 6 }));
    await store.claimRestore(`${PAGE}:5`);
    expect((await ui.keepEdit({ incidentId: `${PAGE}:5` }, onPage, ME)).status).toBe('busy');
    expect(fake.client.restoreVersion).not.toHaveBeenCalled();
  });
});

describe('dismiss', () => {
  it('marks an open incident dismissed for a user who can edit the page', async () => {
    fake.addPage(PAGE, 5);
    await store.put(incident({ version: 5 }));
    expect((await ui.dismiss({ incidentId: `${PAGE}:5` }, onPage, ME)).status).toBe('dismissed');
    expect((await store.get(`${PAGE}:5`))?.status).toBe('dismissed');
    expect(fake.client.restoreVersion).not.toHaveBeenCalled();
  });

  it('refuses a user who can only view the page', async () => {
    fake.addPage(PAGE, 5, { canEdit: false });
    await store.put(incident({ version: 5 }));
    expect((await ui.dismiss({ incidentId: `${PAGE}:5` }, onPage, ME)).status).toBe('not-permitted');
    expect((await store.get(`${PAGE}:5`))?.status).toBe('open');
  });

  it('says busy while an auto-restore holds the claim, and changes nothing', async () => {
    fake.addPage(PAGE, 5);
    await store.put(incident({ version: 5 }));
    await store.claimRestore(`${PAGE}:5`);
    expect(await ui.dismiss({ incidentId: `${PAGE}:5` }, onPage, ME)).toMatchObject({
      status: 'busy',
      message: 'Edit Guard is restoring this page right now. Try again in a moment.',
    });
    expect((await store.get(`${PAGE}:5`))?.status).toBe('open');
  });

  it('gives the claim back when done, also when the permission check fails', async () => {
    fake.addPage(PAGE, 5);
    await store.put(incident({ version: 5 }));
    await store.put(incident({ version: 4 }));
    fake.client.pageOperations.mockRejectedValueOnce(new ConfluenceError('HTTP 502', 502));
    expect((await ui.dismiss({ incidentId: `${PAGE}:4` }, onPage, ME)).status).toBe('error');
    expect(await store.claimRestore(`${PAGE}:4`)).toBe(true);
    expect((await ui.dismiss({ incidentId: `${PAGE}:5` }, onPage, ME)).status).toBe('dismissed');
    expect(await store.claimRestore(`${PAGE}:5`)).toBe(true);
  });

  it('gives the claim back when recording the dismiss fails, since it writes no page', async () => {
    fake.addPage(PAGE, 5);
    await store.put(incident({ version: 5 }));
    vi.spyOn(store, 'update').mockRejectedValueOnce(new Error('kvs unavailable'));
    expect((await ui.dismiss({ incidentId: `${PAGE}:5` }, onPage, ME)).status).toBe('error');
    expect((await store.get(`${PAGE}:5`))?.status).toBe('open');
    expect(await store.claimRestore(`${PAGE}:5`)).toBe(true);
  });

  it('dismisses a changed-since incident, but not one already handled', async () => {
    fake.addPage(PAGE, 7);
    await store.put(incident({ version: 5, status: 'changed-since' }));
    await store.put(incident({ version: 6, status: 'restored', restoredVersion: 7 }));
    expect((await ui.dismiss({ incidentId: `${PAGE}:5` }, onPage, ME)).status).toBe('dismissed');
    expect((await ui.dismiss({ incidentId: `${PAGE}:6` }, onPage, ME)).status).toBe('not-allowed');
  });
});

describe('audit trail (A5)', () => {
  const PERSON = { accountId: 'acct-person' };
  const isRecent = (iso: string | undefined) => Math.abs(Date.parse(iso ?? '') - Date.now()) < 5_000;

  it('restore records who restored and when', async () => {
    fake.addPage(PAGE, 5);
    await store.put(incident({ version: 5 }));
    await ui.restore({ incidentId: `${PAGE}:5` }, onPage, PERSON);
    const i = await store.get(`${PAGE}:5`);
    expect(i).toMatchObject({ status: 'restored', resolvedBy: 'acct-person' });
    expect(isRecent(i?.resolvedAt)).toBe(true);
  });

  it('keepEdit records who kept the edit and when', async () => {
    fake.addPage(PAGE, 6);
    await store.put(incident({ version: 5, status: 'auto-restored', restoredVersion: 6 }));
    await ui.keepEdit({ incidentId: `${PAGE}:5` }, onPage, PERSON);
    const i = await store.get(`${PAGE}:5`);
    expect(i).toMatchObject({ status: 'kept', resolvedBy: 'acct-person' });
    expect(isRecent(i?.resolvedAt)).toBe(true);
  });

  it('dismiss records who dismissed and when', async () => {
    fake.addPage(PAGE, 5);
    await store.put(incident({ version: 5 }));
    await ui.dismiss({ incidentId: `${PAGE}:5` }, onPage, PERSON);
    const i = await store.get(`${PAGE}:5`);
    expect(i).toMatchObject({ status: 'dismissed', resolvedBy: 'acct-person' });
    expect(isRecent(i?.resolvedAt)).toBe(true);
  });

  it('the audit fields never reach the log', async () => {
    fake.addPage(PAGE, 5);
    await store.put(incident({ version: 5 }));
    await ui.dismiss({ incidentId: `${PAGE}:5` }, onPage, PERSON);
    expect(logged()).not.toContain('acct-person');
  });
});

describe('spaceList', () => {
  it('leaves out every row of a page the user cannot view (A6)', async () => {
    fake.addPage(PAGE, 5);
    fake.addPage(OTHER_PAGE, 3, { canView: false, title: 'Salaries 2027' });
    await store.put(incident({ version: 5, at: new Date(NOW - 2 * HOUR).toISOString() }));
    await store.put(
      incident({ version: 3, pageId: OTHER_PAGE, at: new Date(NOW - HOUR).toISOString(), note: 'agent reason: payroll cleanup' }),
    );
    const rows = await ui.spaceList({ spaceId: SPACE, limit: 50 });
    expect(rows.map((r) => r.id)).toEqual([`${PAGE}:5`]);
    expect(JSON.stringify(rows)).not.toContain(OTHER_PAGE);
    expect(JSON.stringify(rows)).not.toContain('Salaries');
    expect(JSON.stringify(rows)).not.toContain('payroll');
    expect(rows[0]).toMatchObject({
      title: `Page ${PAGE}`,
      excerpt: report.excerpt,
      url: `/wiki/spaces/EG/pages/${PAGE}`,
      lost: '55% of text, 1 table, 1 heading',
      version: 5,
      prevVersion: 4,
      status: 'open',
      editorId: 'acct-editor',
    });
  });

  it("shows an agent's reason only to people who can view the page", async () => {
    fake.addPage(PAGE, 5);
    fake.addPage(OTHER_PAGE, 3, { canView: false });
    await store.put(incident({ version: 5, agentReason: 'Archiving the runbook' }));
    await store.put(incident({ version: 3, pageId: OTHER_PAGE, agentReason: 'payroll cleanup' }));
    const rows = await ui.spaceList({ spaceId: SPACE, limit: 50 });
    expect(rows.find((r) => r.pageId === PAGE)?.agentReason).toBe('Archiving the runbook');
    expect(rows.find((r) => r.pageId === OTHER_PAGE)).toBeUndefined();
    expect(JSON.stringify(rows)).not.toContain('payroll');
  });

  it('treats a failed view check as no access instead of failing the list', async () => {
    fake.addPage(PAGE, 5);
    fake.addPage(OTHER_PAGE, 3);
    await store.put(incident({ version: 5 }));
    await store.put(incident({ version: 3, pageId: OTHER_PAGE }));
    fake.client.viewPage.mockImplementationOnce(async () => {
      throw new Error('HTTP 502');
    });
    const rows = await ui.spaceList({ spaceId: SPACE, limit: 50 });
    expect(rows).toHaveLength(1);
  });

  it('shows the removed section titles to viewers, and an empty list for older records (A7)', async () => {
    fake.addPage(PAGE, 9);
    await store.put(incident({ version: 5, report: { ...report, removedHeadings: ['Mitigation', 'Escalation'] } }));
    await store.put(incident({ version: 7, at: new Date(NOW - 2 * HOUR).toISOString() }));
    const rows = await ui.spaceList({ spaceId: SPACE, limit: 50 });
    expect(rows.find((r) => r.version === 5)?.removedHeadings).toEqual(['Mitigation', 'Escalation']);
    expect(rows.find((r) => r.version === 7)?.removedHeadings).toEqual([]);
  });

  it('shows who resolved an edit and when', async () => {
    fake.addPage(PAGE, 5);
    await store.put(incident({ version: 5, status: 'dismissed', resolvedBy: 'acct-person', resolvedAt: new Date(NOW).toISOString() }));
    const [row] = await ui.spaceList({ spaceId: SPACE, limit: 50 });
    expect(row).toMatchObject({ resolvedBy: 'acct-person', resolvedAt: new Date(NOW).toISOString() });
  });

  it('carries the version a restore created (B4)', async () => {
    fake.addPage(PAGE, 6);
    await store.put(incident({ version: 5, status: 'auto-restored', restoredVersion: 6 }));
    const [row] = await ui.spaceList({ spaceId: SPACE, limit: 50 });
    expect(row).toMatchObject({ prevVersion: 4, restoredVersion: 6 });
  });

  it('checks each page once and caps the limit', async () => {
    fake.addPage(PAGE, 9);
    for (const v of [3, 5, 7]) await store.put(incident({ version: v }));
    const rows = await ui.spaceList({ spaceId: SPACE, limit: 2 });
    expect(rows).toHaveLength(2);
    expect(fake.client.viewPage).toHaveBeenCalledTimes(1);
    await expect(ui.spaceList({ spaceId: SPACE, limit: 10_000 })).resolves.toHaveLength(3);
  });
});

describe('settings', () => {
  const DEFAULTS = { autoRestore: false, sensitivity: 'normal', comments: 'auto-restores' };
  const ADMIN = { accountId: 'acct-admin' };

  it('getSettings returns the settings, where they come from, the site default and whether the user may change them', async () => {
    expect(await ui.getSettings({ spaceId: SPACE })).toEqual({
      settings: DEFAULTS,
      source: 'default',
      site: DEFAULTS,
      siteSaved: false,
      canEdit: false,
    });
    fake.state.spaceAdmin = true;
    expect((await ui.getSettings({ spaceId: SPACE })).canEdit).toBe(true);
  });

  it('getSettings shows the site default for a space without its own, and the space\'s own once saved (D1)', async () => {
    await store.setSiteSettings({ autoRestore: true, sensitivity: 'strict', comments: 'all' }, 'acct-site-admin');
    expect(await ui.getSettings({ spaceId: SPACE })).toMatchObject({
      settings: { autoRestore: true, sensitivity: 'strict', comments: 'all', updatedBy: 'acct-site-admin' },
      source: 'site',
      siteSaved: true,
    });
    fake.state.spaceAdmin = true;
    await ui.setSettings({ spaceId: SPACE, settings: { autoRestore: false, sensitivity: 'normal', comments: 'off' } }, ADMIN);
    expect(await ui.getSettings({ spaceId: SPACE })).toMatchObject({
      settings: { autoRestore: false, comments: 'off', updatedBy: 'acct-admin' },
      source: 'space',
      site: { autoRestore: true, updatedBy: 'acct-site-admin' },
    });
  });

  it('useSiteDefault drops the space\'s own settings, for space admins only (D1)', async () => {
    await store.setSettings(SPACE, { autoRestore: true, sensitivity: 'strict', comments: 'off' }, 'acct-admin');
    expect(await ui.useSiteDefault({ spaceId: SPACE })).toEqual({ ok: false, message: 'Only space admins can change Edit Guard settings.' });
    expect((await store.resolveSettings(SPACE)).source).toBe('space');
    fake.state.spaceAdmin = true;
    expect(await ui.useSiteDefault({ spaceId: SPACE })).toEqual({
      ok: true,
      message: 'This space now uses the site default.',
    });
    expect((await store.resolveSettings(SPACE)).source).toBe('default');
    expect(logged()).toContain(JSON.stringify({ action: 'settings', spaceId: SPACE, result: 'site-default' }));
  });

  it('useSiteDefault says so when the permission check fails, and keeps the space\'s settings (D1)', async () => {
    await store.setSettings(SPACE, { autoRestore: true, sensitivity: 'strict', comments: 'off' });
    fake.client.spaceOperations.mockRejectedValueOnce(new ConfluenceError('HTTP 503', 503));
    expect(await ui.useSiteDefault({ spaceId: SPACE })).toMatchObject({ ok: false, message: 'Edit Guard could not check your permissions. Try again in a moment.' });
    expect((await store.resolveSettings(SPACE)).source).toBe('space');
  });

  it('setSettings by a user who is not a space admin is refused and stores nothing', async () => {
    const r = await ui.setSettings({ spaceId: SPACE, settings: { autoRestore: false, sensitivity: 'strict', comments: 'off' } }, ADMIN);
    expect(r).toMatchObject({ ok: false, message: 'Only space admins can change Edit Guard settings.' });
    expect(await store.getSettings(SPACE)).toEqual(DEFAULTS);
  });

  it('setSettings by a space admin saves, with who saved them and when', async () => {
    fake.state.spaceAdmin = true;
    const r = await ui.setSettings({ spaceId: SPACE, settings: { autoRestore: false, sensitivity: 'strict', comments: 'off' } }, ADMIN);
    expect(r).toMatchObject({
      ok: true,
      settings: { autoRestore: false, sensitivity: 'strict', comments: 'off', updatedBy: 'acct-admin', updatedAt: expect.any(String) },
    });
    expect(await store.getSettings(SPACE)).toMatchObject({ autoRestore: false, sensitivity: 'strict', comments: 'off', updatedBy: 'acct-admin' });
    expect(logged()).not.toContain('acct-admin');
    expect(JSON.parse(logged())).toEqual({ action: 'settings', spaceId: SPACE, result: 'saved', autoRestore: false, sensitivity: 'strict', comments: 'off' });
  });

  it('setSettings ignores updatedBy and updatedAt sent by the browser', async () => {
    fake.state.spaceAdmin = true;
    const forged = { autoRestore: true, sensitivity: 'normal' as const, comments: 'all' as const, updatedBy: 'someone-else', updatedAt: '2000-01-01T00:00:00.000Z' };
    await ui.setSettings({ spaceId: SPACE, settings: forged }, ADMIN);
    const s = await store.getSettings(SPACE);
    expect(s.updatedBy).toBe('acct-admin');
    expect(s.updatedAt).not.toBe(forged.updatedAt);
  });

  it('setSettings says so, and logs one structured line, when the permission check fails', async () => {
    fake.client.spaceOperations.mockRejectedValueOnce(new ConfluenceError('HTTP 503', 503));
    const r = await ui.setSettings({ spaceId: SPACE, settings: { autoRestore: false, sensitivity: 'strict', comments: 'all' } }, ADMIN);
    expect(r).toMatchObject({ ok: false, message: 'Edit Guard could not check your permissions. Try again in a moment.' });
    expect(JSON.parse(logged())).toMatchObject({ action: 'settings', spaceId: SPACE, result: 'error', status: 503 });
    expect(await store.getSettings(SPACE)).toEqual(DEFAULTS);
  });

  it('setSettings rejects malformed settings with a plain message, a missing or old-style comments setting included', async () => {
    fake.state.spaceAdmin = true;
    for (const bad of [
      { autoRestore: 'yes', sensitivity: 'loud' },
      { autoRestore: true, sensitivity: 'normal' },
      { autoRestore: true, sensitivity: 'normal', notify: true },
      { autoRestore: true, sensitivity: 'normal', comments: 'sometimes' },
    ]) {
      const r = await ui.setSettings({ spaceId: SPACE, settings: bad as never }, ADMIN);
      expect(r).toMatchObject({
        ok: false,
        message: 'Choose auto-restore on or off, when Edit Guard comments on the page, and a sensitivity of normal or strict.',
      });
    }
    expect(await store.getSettings(SPACE)).toEqual(DEFAULTS);
  });
});

describe('site settings (D1)', () => {
  const SITE_ADMIN = { accountId: 'acct-site-admin' };
  const ON = { autoRestore: true, sensitivity: 'strict' as const, comments: 'all' as const };

  it('getSiteSettings returns the built-in default until one is saved, and whether the user is a Confluence admin', async () => {
    expect(await ui.getSiteSettings()).toEqual({
      settings: { autoRestore: false, sensitivity: 'normal', comments: 'auto-restores' },
      saved: false,
      canEdit: false,
    });
    fake.state.siteAdmin = true;
    expect((await ui.getSiteSettings()).canEdit).toBe(true);
  });

  it('getSiteSettings answers canEdit false, and logs, when the admin check fails', async () => {
    fake.client.isSiteAdmin.mockRejectedValueOnce(new NotPermitted('current user'));
    expect((await ui.getSiteSettings()).canEdit).toBe(false);
    expect(JSON.parse(logged())).toMatchObject({ action: 'site-settings-permission-check', result: 'error', status: 403 });
  });

  it('setSiteSettings by a Confluence admin saves, with who and when, and applies to spaces without their own', async () => {
    fake.state.siteAdmin = true;
    const r = await ui.setSiteSettings({ settings: { ...ON, updatedBy: 'forged' } }, SITE_ADMIN);
    expect(r).toMatchObject({
      ok: true,
      message: 'Site default saved. Spaces without their own settings use it.',
      settings: { ...ON, updatedBy: 'acct-site-admin', updatedAt: expect.any(String) },
    });
    expect(await store.getSettings(SPACE)).toMatchObject(ON);
    expect(JSON.parse(logged())).toEqual({ action: 'site-settings', result: 'saved', autoRestore: true, sensitivity: 'strict', comments: 'all' });
  });

  it('setSiteSettings is checked on the server: anyone who is not a Confluence admin is refused, a space admin included', async () => {
    fake.state.spaceAdmin = true;
    const r = await ui.setSiteSettings({ settings: ON }, SITE_ADMIN);
    expect(r).toEqual({ ok: false, message: 'Only Confluence admins can change the site default.' });
    expect(await store.getSiteSettings()).toMatchObject({ saved: false });
    expect(JSON.parse(logged())).toEqual({ action: 'site-settings', result: 'not-permitted' });
  });

  it('setSiteSettings saves nothing when the admin check fails', async () => {
    fake.state.siteAdmin = true;
    fake.client.isSiteAdmin.mockRejectedValueOnce(new ConfluenceError('HTTP 503', 503));
    const r = await ui.setSiteSettings({ settings: ON }, SITE_ADMIN);
    expect(r).toEqual({ ok: false, message: 'Edit Guard could not check your permissions. Try again in a moment.' });
    expect(await store.getSiteSettings()).toMatchObject({ saved: false });
  });

  it('setSiteSettings refuses a caller with no account id before any check', async () => {
    fake.state.siteAdmin = true;
    const r = await ui.setSiteSettings({ settings: ON }, {});
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining('could not tell who you are') });
    expect(fake.client.isSiteAdmin).not.toHaveBeenCalled();
    expect(await store.getSiteSettings()).toMatchObject({ saved: false });
  });

  it('setSiteSettings rejects malformed settings with a plain message', async () => {
    fake.state.siteAdmin = true;
    const r = await ui.setSiteSettings({ settings: { autoRestore: 'yes' } as never }, SITE_ADMIN);
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining('Choose auto-restore on or off') });
  });
});

describe('addDemoPages (B5)', () => {
  const titles = demoData.pages.map((p) => p.title);
  const TURNED_ON = 'Edit Guard also turned on automatic restore in this space, so a wiped page is put back at once.';
  const ALREADY_ON = 'Automatic restore is on in this space.';

  it('turns on automatic restore in the space, keeping its other settings, saved as the user (D3)', async () => {
    fake.state.spaceAdmin = true;
    await store.setSiteSettings({ autoRestore: false, sensitivity: 'strict', comments: 'all' }, 'acct-site-admin');
    await ui.addDemoPages({ spaceId: SPACE }, ME);
    expect(await store.resolveSettings(SPACE)).toMatchObject({
      source: 'space',
      settings: { autoRestore: true, sensitivity: 'strict', comments: 'all', updatedBy: ME.accountId },
    });
    expect(await store.getSettings(OTHER_SPACE)).toMatchObject({ autoRestore: false });
  });

  it('leaves the settings alone, and says auto-restore is on, when it already is (D3)', async () => {
    fake.state.spaceAdmin = true;
    await store.setSettings(SPACE, { autoRestore: true, sensitivity: 'normal', comments: 'off' }, 'acct-earlier');
    const r = await ui.addDemoPages({ spaceId: SPACE }, ME);
    expect(r.autoRestore).toBe('already-on');
    expect(r.message.endsWith(ALREADY_ON)).toBe(true);
    expect((await store.getSettings(SPACE)).updatedBy).toBe('acct-earlier');
  });

  it('saves auto-restore on as the space\'s own settings when it is only inherited from the site default (D3, fix round 1)', async () => {
    fake.state.spaceAdmin = true;
    await store.setSiteSettings({ autoRestore: true, sensitivity: 'strict', comments: 'all' }, 'acct-site-admin');
    const r = await ui.addDemoPages({ spaceId: SPACE }, ME);
    expect(r.autoRestore).toBe('turned-on');
    expect(r.message.endsWith(TURNED_ON)).toBe(true);
    expect(await store.resolveSettings(SPACE)).toMatchObject({
      source: 'space',
      settings: { autoRestore: true, sensitivity: 'strict', comments: 'all', updatedBy: ME.accountId },
    });
    // A later site default change no longer switches the demo space to flag only.
    await store.setSiteSettings({ autoRestore: false, sensitivity: 'normal', comments: 'auto-restores' }, 'acct-site-admin');
    expect((await store.getSettings(SPACE)).autoRestore).toBe(true);
  });

  it('adds the pages and says so when automatic restore could not be turned on (D3)', async () => {
    fake.state.spaceAdmin = true;
    vi.spyOn(store, 'setSettings').mockRejectedValueOnce(new Error('kvs down'));
    const r = await ui.addDemoPages({ spaceId: SPACE }, ME);
    expect(r).toMatchObject({ status: 'partial', created: titles, autoRestore: 'failed' });
    expect(r.message).toBe(
      `Added 4 demo pages to this space: ${titles.join(', ')}. Edit Guard could not turn on automatic restore. Turn it on in the settings below.`,
    );
  });

  it('turns nothing on for a user who is not a space admin (D3)', async () => {
    const r = await ui.addDemoPages({ spaceId: SPACE }, ME);
    expect(r.status).toBe('not-permitted');
    expect((await store.resolveSettings(SPACE)).source).toBe('default');
  });

  it('creates the four demo pages in the space as the user, with the bundled storage bodies', async () => {
    fake.state.spaceAdmin = true;
    const r = await ui.addDemoPages({ spaceId: SPACE }, ME);
    expect(r).toMatchObject({ status: 'done', created: titles, skipped: [], failed: [], autoRestore: 'turned-on' });
    expect(r.message).toBe(`Added 4 demo pages to this space: ${titles.join(', ')}. ${TURNED_ON}`);
    expect(fake.client.createPage.mock.calls).toEqual(demoData.pages.map((p) => [SPACE, p.title, p.body]));
  });

  it('skips titles that already exist, and says so', async () => {
    fake.state.spaceAdmin = true;
    fake.state.titles.add(titles[0]).add(titles[2]);
    const r = await ui.addDemoPages({ spaceId: SPACE });
    expect(r).toMatchObject({ status: 'done', created: [titles[1], titles[3]], skipped: [titles[0], titles[2]], failed: [] });
    expect(r.message).toBe(
      `Added 2 demo pages to this space: ${titles[1]}, ${titles[3]}. Already here, left as they are: ${titles[0]}, ${titles[2]}. ${TURNED_ON}`,
    );
    expect(fake.client.createPage).toHaveBeenCalledTimes(2);
  });

  it('adds nothing a second time', async () => {
    fake.state.spaceAdmin = true;
    await ui.addDemoPages({ spaceId: SPACE });
    const r = await ui.addDemoPages({ spaceId: SPACE });
    expect(r).toMatchObject({ status: 'done', created: [], skipped: titles });
    expect(r.message).toBe(`The 4 demo pages are already in this space, so nothing was added. ${ALREADY_ON}`);
    expect(fake.client.createPage).toHaveBeenCalledTimes(4);
  });

  it('refuses a user who is not a space admin and creates nothing', async () => {
    const r = await ui.addDemoPages({ spaceId: SPACE });
    expect(r).toMatchObject({ status: 'not-permitted', message: 'Only space admins can add the demo pages.' });
    expect(fake.client.pageTitleTaken).not.toHaveBeenCalled();
    expect(fake.client.createPage).not.toHaveBeenCalled();
  });

  it('says so when the permission check fails, and creates nothing', async () => {
    fake.client.spaceOperations.mockRejectedValueOnce(new ConfluenceError('HTTP 503', 503));
    const r = await ui.addDemoPages({ spaceId: SPACE });
    expect(r).toMatchObject({ status: 'error', message: 'Edit Guard could not check your permissions. Try again in a moment.' });
    expect(fake.client.createPage).not.toHaveBeenCalled();
  });

  it('carries on past a page it could not create, and names it', async () => {
    fake.state.spaceAdmin = true;
    fake.client.createPage.mockRejectedValueOnce(new NotPermitted('create page'));
    const r = await ui.addDemoPages({ spaceId: SPACE });
    expect(r).toMatchObject({ status: 'partial', created: titles.slice(1), skipped: [], failed: [titles[0]] });
    expect(r.message).toBe(
      `Added 3 demo pages to this space: ${titles.slice(1).join(', ')}. Could not add: ${titles[0]}. Try again in a moment. ${TURNED_ON}`,
    );
  });

  it('counts a page another click created meanwhile as already here', async () => {
    fake.state.spaceAdmin = true;
    fake.client.pageTitleTaken.mockResolvedValueOnce(false); // checked before the other click created it
    fake.state.titles.add(titles[0]);
    const r = await ui.addDemoPages({ spaceId: SPACE });
    expect(r).toMatchObject({ created: titles.slice(1), skipped: [titles[0]], failed: [] });
  });

  it('retries a create that may have landed, and counts it as created once it is there', async () => {
    fake.state.spaceAdmin = true;
    const real = fake.client.createPage.getMockImplementation()!;
    fake.client.createPage.mockImplementationOnce(async (...a) => {
      await real(...a);
      throw new ConfluenceError('create page failed with HTTP 502', 502);
    });
    const r = await ui.addDemoPages({ spaceId: SPACE });
    expect(r).toMatchObject({ status: 'done', created: titles, skipped: [], failed: [] });
  });

  it('fails a page whose title lookup fails, rather than risk a duplicate', async () => {
    fake.state.spaceAdmin = true;
    fake.client.pageTitleTaken.mockRejectedValueOnce(new NotPermitted('pages'));
    const r = await ui.addDemoPages({ spaceId: SPACE });
    expect(r).toMatchObject({ status: 'partial', failed: [titles[0]] });
    expect(fake.client.createPage).toHaveBeenCalledTimes(3);
  });

  it('logs one line with counts only', async () => {
    fake.state.spaceAdmin = true;
    await ui.addDemoPages({ spaceId: SPACE });
    expect(JSON.parse(logged())).toEqual({
      action: 'demo-pages',
      spaceId: SPACE,
      result: 'done',
      created: 4,
      skipped: 0,
      failed: 0,
      autoRestore: 'turned-on',
    });
    expect(logged()).not.toContain(demoData.pages[0].body.slice(0, 40));
  });
});

describe('no content reaches people who cannot view the page (Critical, fix round 1)', () => {
  const statuses = ['open', 'changed-since', 'auto-restored', 'restored', 'kept', 'dismissed'] as const;

  it.each(statuses)('restore, keepEdit and dismiss on a %s incident return no excerpt, title or note', async (status) => {
    fake.addPage(OTHER_PAGE, 4, { canView: false, canEdit: false, title: 'Salaries 2027' });
    await store.put(
      incident({
        version: 3,
        pageId: OTHER_PAGE,
        status,
        restoredVersion: status === 'auto-restored' || status === 'restored' ? 4 : undefined,
        note: 'agent reason: salary table cleanup',
      }),
    );
    for (const action of ['restore', 'keepEdit', 'dismiss'] as const) {
      const r = await ui[action]({ incidentId: `${OTHER_PAGE}:3` }, onSpace, ME);
      const json = JSON.stringify(r);
      expect(json).not.toContain(report.excerpt);
      expect(json).not.toContain('Salaries');
      expect(json).not.toContain('salary');
      expect(Object.keys(r).sort()).toEqual(['message', 'status']);
    }
  });

  it('successful actions return only status and message too', async () => {
    fake.addPage(PAGE, 5);
    await store.put(incident({ version: 5 }));
    const r = await ui.restore({ incidentId: `${PAGE}:5` }, onPage, ME);
    expect(r.status).toBe('restored');
    expect(Object.keys(r).sort()).toEqual(['message', 'status']);
  });
});

describe('allSpacesList (N3)', () => {
  const everywhere = { allSpaces: true } as const;
  const at = (hoursAgo: number) => new Date(NOW - hoursAgo * HOUR).toISOString();

  beforeEach(() => {
    fake.addPage(PAGE, 9);
    fake.addPage(THIRD_PAGE, 9, { title: 'Ops handbook' });
    fake.addPage(OTHER_PAGE, 9, { canView: false, title: 'Salaries 2027' });
  });

  it('lists edits of every space, newest first, with the space key and name', async () => {
    await store.put(incident({ version: 3, at: at(3) }));
    await store.put(incident({ version: 4, pageId: THIRD_PAGE, spaceId: OTHER_SPACE, at: at(1) }));
    await store.put(incident({ version: 5, at: at(2) }));
    const { rows, more } = await ui.allSpacesList({ limit: 50 });
    expect(rows.map((r) => r.id)).toEqual([`${THIRD_PAGE}:4`, `${PAGE}:5`, `${PAGE}:3`]);
    expect(rows[0]).toMatchObject({ spaceId: OTHER_SPACE, spaceKey: 'OPS', spaceName: 'Operations', title: 'Ops handbook' });
    expect(rows[1]).toMatchObject({
      spaceId: SPACE,
      spaceKey: 'EG',
      spaceName: 'Edit Guard demo',
      title: `Page ${PAGE}`,
      url: `/wiki/spaces/EG/pages/${PAGE}`,
      excerpt: report.excerpt,
      lost: '55% of text, 1 table, 1 heading',
      status: 'open',
    });
    expect(more).toBeUndefined();
  });

  it('leaves out every row of a page the user cannot view, in any space', async () => {
    await store.put(incident({ version: 3 }));
    await store.put(incident({ version: 4, pageId: OTHER_PAGE, spaceId: OTHER_SPACE, agentReason: 'payroll cleanup' }));
    const out = await ui.allSpacesList({ limit: 50 });
    expect(out.rows.map((r) => r.id)).toEqual([`${PAGE}:3`]);
    expect(JSON.stringify(out)).not.toMatch(/Salaries|payroll|4456449|Operations/);
  });

  it('treats a failed view check as no access', async () => {
    await store.put(incident({ version: 3 }));
    fake.client.viewPage.mockRejectedValueOnce(new ConfluenceError('HTTP 502', 502));
    expect((await ui.allSpacesList({ limit: 50 })).rows).toEqual([]);
  });

  it('asks for the space names once, as the user, only for spaces with visible rows', async () => {
    await store.put(incident({ version: 3 }));
    await store.put(incident({ version: 4, pageId: OTHER_PAGE, spaceId: OTHER_SPACE }));
    await ui.allSpacesList({ limit: 50 });
    expect(fake.client.spacesById.mock.calls).toEqual([[[SPACE]]]);
  });

  it('still lists the rows, without names, when the space lookup fails', async () => {
    await store.put(incident({ version: 3 }));
    fake.client.spacesById.mockRejectedValueOnce(new ConfluenceError('HTTP 503', 503));
    const { rows } = await ui.allSpacesList({ limit: 50 });
    expect(rows).toHaveLength(1);
    expect(rows[0].spaceId).toBe(SPACE);
    expect(rows[0].spaceName).toBeUndefined();
    expect(logged()).toContain('all-spaces-list-space-names');
  });

  it('caps the limit like the space list, and reads further past pages the user cannot view', async () => {
    for (let v = 10; v < 20; v++) await store.put(incident({ version: v, pageId: OTHER_PAGE, at: at(1) }));
    for (let v = 2; v < 5; v++) await store.put(incident({ version: v, at: at(10 - v) }));
    const out = await ui.allSpacesList({ limit: 5 });
    expect(out.rows.map((r) => r.id)).toEqual([`${PAGE}:4`, `${PAGE}:3`, `${PAGE}:2`]);
    expect(fake.client.viewPage).toHaveBeenCalledTimes(2); // each page checked once
    for (let v = 100; v < 230; v++) await store.put(incident({ version: v, at: at(10) }));
    expect((await ui.allSpacesList({ limit: 10_000 })).rows).toHaveLength(100);
  });

  it('says there may be more when it stopped reading before finding enough rows', async () => {
    for (let v = 10; v < 40; v++) await store.put(incident({ version: v, pageId: OTHER_PAGE, at: at(1) }));
    await store.put(incident({ version: 2, at: at(5) }));
    expect(await ui.allSpacesList({ limit: 5 })).toEqual({ rows: [], more: true });
  });

  describe('actions from the all-spaces page', () => {
    it('restore, keepEdit and dismiss refuse an incident on a page the user cannot view, and change nothing', async () => {
      await store.put(incident({ version: 3, pageId: OTHER_PAGE, spaceId: OTHER_SPACE }));
      await store.put(incident({ version: 4, pageId: OTHER_PAGE, spaceId: OTHER_SPACE, status: 'auto-restored', restoredVersion: 5 }));
      for (const [action, id] of [['restore', 3], ['dismiss', 3], ['keepEdit', 4]] as const) {
        const r = await ui[action]({ incidentId: `${OTHER_PAGE}:${id}` }, everywhere, ME);
        expect(r).toEqual({ status: 'not-found', message: 'Edit Guard has no record of this edit here. Refresh to see the current list.' });
      }
      expect(fake.client.restoreVersion).not.toHaveBeenCalled();
      expect(fake.client.pageOperations).not.toHaveBeenCalled();
      expect((await store.get(`${OTHER_PAGE}:3`))?.status).toBe('open');
      expect((await store.get(`${OTHER_PAGE}:4`))?.status).toBe('auto-restored');
    });

    it('refuses an id that does not exist', async () => {
      expect((await ui.restore({ incidentId: 'nope:1' }, everywhere, ME)).status).toBe('not-found');
      expect((await ui.dismiss({ incidentId: '' }, everywhere, ME)).status).toBe('not-found');
    });

    it('restores, dismisses and keeps on viewable pages of any space, as the user', async () => {
      await store.put(incident({ version: 9, pageId: THIRD_PAGE, spaceId: OTHER_SPACE }));
      expect((await ui.restore({ incidentId: `${THIRD_PAGE}:9` }, everywhere, ME)).status).toBe('restored');
      await store.put(incident({ version: 9 }));
      expect((await ui.dismiss({ incidentId: `${PAGE}:9` }, everywhere, ME)).status).toBe('dismissed');
      expect((await store.get(`${THIRD_PAGE}:9`))?.status).toBe('restored');
      expect((await ui.keepEdit({ incidentId: `${THIRD_PAGE}:9` }, everywhere, ME)).status).toBe('kept');
    });

    it('a space page still refuses an incident of another space', async () => {
      await store.put(incident({ version: 9, pageId: THIRD_PAGE, spaceId: OTHER_SPACE }));
      expect((await ui.restore({ incidentId: `${THIRD_PAGE}:9` }, onSpace, ME)).status).toBe('not-found');
    });
  });
});

describe('scopeOf (N3)', () => {
  it('scopes the all-spaces page to every space, by its module key', async () => {
    expect(await scopeOf({ moduleKey: ALL_SPACES_PAGE_KEY, extension: { type: 'confluence:globalPage' } })).toEqual({ allSpaces: true });
  });

  it('keeps the byline on its page and the space page on its space', async () => {
    expect(await scopeOf({ moduleKey: 'edit-guard-byline', extension: { content: { id: PAGE } } })).toEqual({ pageId: PAGE });
    expect(await scopeOf({ moduleKey: 'edit-guard-space', extension: { space: { id: SPACE } } })).toEqual({ spaceId: SPACE });
  });

  it('gives no scope to an unknown module without a page or space', async () => {
    expect(await scopeOf({ moduleKey: 'something-else', extension: {} })).toEqual({});
  });
});

describe('the comment follows the outcome (C7)', () => {
  const ORIGINAL = '<p>Edit Guard flagged edit 5 by someone: it removed 55% of text. Review it from Edit Guard on this page.</p>';
  const mention = (id: string) => `<ac:link><ri:user ri:account-id="${id}" /></ac:link>`;
  beforeEach(async () => {
    fake.addPage(PAGE, 5);
    await store.putComment(`${PAGE}:5`, { id: 'c77', version: 1, body: ORIGINAL });
  });

  it('after a Restore, adds who put the edit back and as which version, as the app', async () => {
    await store.put(incident({ version: 5 }));
    expect((await ui.restore({ incidentId: `${PAGE}:5` }, onPage, ME)).status).toBe('restored');
    expect(fake.client.updateFooterComment).toHaveBeenCalledWith(
      'c77',
      `${ORIGINAL}<p>Update: edit 5 was put back by ${mention('acct-me')} (version 6).</p>`,
      2,
      'app',
    );
    expect(await store.getComment(`${PAGE}:5`)).toMatchObject({ id: 'c77', version: 2 });
  });

  it('after Keep, says who kept the edit', async () => {
    fake.edit(PAGE, '<p>body 4</p>'); // v6: Edit Guard's restore
    await store.put(incident({ version: 5, status: 'auto-restored', restoredVersion: 6 }));
    expect((await ui.keepEdit({ incidentId: `${PAGE}:5` }, onPage, ME)).status).toBe('kept');
    expect(fake.client.updateFooterComment.mock.calls[0][1]).toBe(`${ORIGINAL}<p>Update: edit 5 was kept by ${mention('acct-me')}.</p>`);
  });

  it('after Dismiss, says who dismissed it', async () => {
    await store.put(incident({ version: 5 }));
    expect((await ui.dismiss({ incidentId: `${PAGE}:5` }, onPage, ME)).status).toBe('dismissed');
    expect(fake.client.updateFooterComment.mock.calls[0][1]).toBe(
      `${ORIGINAL}<p>Update: edit 5 was dismissed by ${mention('acct-me')}.</p>`,
    );
  });

  it('changes no comment when Edit Guard posted none, or when nothing was decided', async () => {
    await store.put(incident({ version: 4 }));
    await ui.dismiss({ incidentId: `${PAGE}:4` }, onPage, ME); // no comment for edit 4
    fake.edit(PAGE); // the page moved on, so a Restore of edit 5 is refused
    await store.put(incident({ version: 5 }));
    expect((await ui.restore({ incidentId: `${PAGE}:5` }, onPage, ME)).status).toBe('changed-since');
    expect(fake.client.updateFooterComment).not.toHaveBeenCalled();
  });

  it('a failed update never fails the action, and is logged without content', async () => {
    await store.put(incident({ version: 5 }));
    fake.client.updateFooterComment.mockRejectedValue(new ConfluenceError('HTTP 409', 409));
    expect((await ui.dismiss({ incidentId: `${PAGE}:5` }, onPage, ME)).status).toBe('dismissed');
    expect(logged()).toContain('"comment-update"');
    expect(logged()).not.toContain('Review it from Edit Guard');
  });
});

describe('who may learn about an incident (C9)', () => {
  it('answers not-found, not its status, for an incident on a page in the space the user cannot view', async () => {
    fake.addPage(OTHER_PAGE, 4, { canView: false });
    for (const status of ['open', 'dismissed', 'kept'] as const) {
      await store.put(incident({ version: 3, pageId: OTHER_PAGE, status }));
      for (const action of ['restore', 'keepEdit', 'dismiss'] as const) {
        expect((await ui[action]({ incidentId: `${OTHER_PAGE}:3` }, onSpace, ME)).status).toBe('not-found');
      }
      await store.update(`${OTHER_PAGE}:3`, { status: 'open' }, { expect: status });
    }
  });

  it('answers not-found on a page context the user cannot view', async () => {
    fake.addPage(PAGE, 5, { canView: false });
    await store.put(incident({ version: 5, status: 'dismissed' }));
    expect((await ui.dismiss({ incidentId: `${PAGE}:5` }, onPage, ME)).status).toBe('not-found');
  });

  it('Dismiss refuses a call with no account id and changes nothing', async () => {
    fake.addPage(PAGE, 5);
    await store.put(incident({ version: 5 }));
    expect((await ui.dismiss({ incidentId: `${PAGE}:5` }, onPage)).status).toBe('unknown-user');
    expect((await store.get(`${PAGE}:5`))?.status).toBe('open');
  });
});

describe('rows say when a page was replaced by a short note (C3)', () => {
  it('marks a stub row, and only that one', async () => {
    fake.addPage(PAGE, 6);
    await store.put(incident({ version: 5, report: { ...report, stub: true } }));
    await store.put(incident({ version: 6 }));
    const rows = await ui.spaceList({ spaceId: SPACE });
    const byVersion = new Map(rows.map((r) => [r.version, r]));
    expect(byVersion.get(5)?.stub).toBe(true);
    expect(byVersion.get(6)).not.toHaveProperty('stub');
  });
});

describe('the comment update runs after the action, bounded (C7, fix round 1)', () => {
  beforeEach(async () => {
    fake.addPage(PAGE, 5);
    await store.putComment(`${PAGE}:5`, { id: 'c77', version: 1, body: '<p>x</p>' });
    await store.put(incident({ version: 5 }));
  });

  it('gives the claim back before the comment update starts', async () => {
    let claimFree: boolean | undefined;
    fake.client.updateFooterComment.mockImplementation(async (_id, _b, version) => {
      claimFree = await store.claimRestore(`${PAGE}:5`);
      return { version };
    });
    expect((await ui.dismiss({ incidentId: `${PAGE}:5` }, onPage, ME)).status).toBe('dismissed');
    expect(claimFree).toBe(true);
  });

  it('a comment update that never answers does not hold up a Restore', async () => {
    ui = createUiHandlers({ client: fake.client, store, now: () => NOW, sleep: async () => {}, followUpTimeoutMs: 20 });
    fake.client.updateFooterComment.mockImplementation(() => new Promise(() => {}));
    expect((await ui.restore({ incidentId: `${PAGE}:5` }, onPage, ME)).status).toBe('restored');
    expect(logged()).toContain('"comment-update"');
  });
});

describe('rows say when a page was replaced by content from elsewhere (fix round 1)', () => {
  it('marks that row, and only that one', async () => {
    fake.addPage(PAGE, 6);
    await store.put(incident({ version: 5, report: { ...report, elsewhere: true } }));
    await store.put(incident({ version: 6 }));
    const byVersion = new Map((await ui.spaceList({ spaceId: SPACE })).map((r) => [r.version, r]));
    expect(byVersion.get(5)?.elsewhere).toBe(true);
    expect(byVersion.get(6)).not.toHaveProperty('elsewhere');
  });
});

describe('the comment update and a stale version (C7, fix round 2)', () => {
  const mention = (id: string) => `<ac:link><ri:user ri:account-id="${id}" /></ac:link>`;
  beforeEach(async () => {
    fake.addPage(PAGE, 5);
    await store.putComment(`${PAGE}:5`, { id: 'c77', version: 1, body: '<p>x</p>' });
    await store.put(incident({ version: 5 }));
  });

  it('on a 409, reads the stored reference again and retries once on top of it', async () => {
    const other = '<p>x</p><p>Update: edit 5 was put back by someone.</p>';
    fake.client.updateFooterComment
      .mockImplementationOnce(async () => {
        // A late update of an earlier decision landed meanwhile.
        await store.putComment(`${PAGE}:5`, { id: 'c77', version: 2, body: other });
        throw new Conflict('update comment c77');
      })
      .mockImplementationOnce(async (_id, _b, version) => ({ version }));
    expect((await ui.dismiss({ incidentId: `${PAGE}:5` }, onPage, ME)).status).toBe('dismissed');
    expect(fake.client.updateFooterComment).toHaveBeenCalledTimes(2);
    expect(fake.client.updateFooterComment.mock.calls[1]).toEqual([
      'c77',
      `${other}<p>Update: edit 5 was dismissed by ${mention('acct-me')}.</p>`,
      3,
      'app',
    ]);
    expect(await store.getComment(`${PAGE}:5`)).toMatchObject({ version: 3 });
  });

  it('retries a 409 only once', async () => {
    fake.client.updateFooterComment.mockRejectedValue(new Conflict('update comment c77'));
    expect((await ui.dismiss({ incidentId: `${PAGE}:5` }, onPage, ME)).status).toBe('dismissed');
    expect(fake.client.updateFooterComment).toHaveBeenCalledTimes(2);
  });

  it('a late update never moves the stored version back', async () => {
    fake.client.updateFooterComment.mockImplementationOnce(async () => {
      await store.putComment(`${PAGE}:5`, { id: 'c77', version: 5, body: '<p>newer</p>' });
      return { version: 2 };
    });
    await ui.dismiss({ incidentId: `${PAGE}:5` }, onPage, ME);
    expect(await store.getComment(`${PAGE}:5`)).toMatchObject({ version: 5, body: '<p>newer</p>' });
  });
});


/* ---- Pending proposals in the byline and the review pages (P2) ---- */

const proposal = (over: Partial<NewProposal> & { id: string }): NewProposal => ({
  pageId: PAGE,
  spaceId: SPACE,
  baseVersion: 2,
  report: { ...report, level: 'wipe', textRemovedRatio: 1, removedHeadings: ['Escalation'] },
  reason: 'Moved to the new runbook',
  accountId: 'acct-agent-user',
  at: new Date(NOW - HOUR).toISOString(),
  tool: 'safe-update-page',
  keeps: ['Summary', 'Links'],
  keepsTotal: 2,
  status: 'proposed',
  ...over,
});
const addProposal = async (over: Partial<NewProposal> & { id: string }) => {
  const p = await store.putProposal(proposal(over), '<h2>Summary</h2><p>x</p>');
  if (p.status === 'proposed') await store.takeProposalSlot(p.pageId, p.id);
  return p;
};

describe('pageStatus and the byline title: proposals', () => {
  it('shows a pending proposal with what it removes, what it leaves, the reason and who ran the agent', async () => {
    fake.addPage(PAGE, 2);
    await addProposal({ id: `${PAGE}:2:aaaaaaaa` });
    const s = await ui.pageStatus(onPage);
    expect(s.proposals).toEqual([
      expect.objectContaining({
        id: `${PAGE}:2:aaaaaaaa`,
        accountId: 'acct-agent-user',
        status: 'proposed',
        lost: expect.stringMatching(/100% of text/),
        removedHeadings: ['Escalation'],
        excerpt: 'Escalation steps for on-call',
        keeps: ['Summary', 'Links'],
        keepsTotal: 2,
        reason: 'Moved to the new runbook',
        canDecide: true,
      }),
    ]);
  });

  it('offers the buttons only to people who can edit the page', async () => {
    fake.addPage(PAGE, 2, { canEdit: false });
    await addProposal({ id: `${PAGE}:2:aaaaaaaa` });
    expect((await ui.pageStatus(onPage)).proposals?.[0].canDecide).toBe(false);
  });

  it('shows a proposal the page moved past as stale, and one older than 7 days as expired', async () => {
    fake.addPage(PAGE, 3);
    await addProposal({ id: `${PAGE}:2:aaaaaaaa` });
    expect((await ui.pageStatus(onPage)).proposals?.[0].status).toBe('stale');
    await store.releaseProposalSlot(PAGE, `${PAGE}:2:aaaaaaaa`);
    await store.updateProposal(`${PAGE}:2:aaaaaaaa`, { status: 'stale' }, { expect: 'proposed' });
    await addProposal({ id: `${PAGE}:3:bbbbbbbb`, baseVersion: 3, at: new Date(NOW - 8 * 24 * HOUR).toISOString() });
    const s = await ui.pageStatus(onPage);
    expect(s.proposals ?? []).toEqual([]);
  });

  it('lists decisions on proposals from the last day with the other recent decisions', async () => {
    fake.addPage(PAGE, 3);
    const p = await addProposal({ id: `${PAGE}:2:aaaaaaaa` });
    await store.updateProposal(p.id, { status: 'approved', appliedVersion: 3, resolvedBy: 'acct-me', resolvedAt: new Date(NOW - 60_000).toISOString() }, { expect: 'proposed' });
    const s = await ui.pageStatus(onPage);
    expect(s.proposals ?? []).toEqual([]);
    expect(s.recentProposals).toEqual([expect.objectContaining({ id: p.id, status: 'approved', appliedVersion: 3, resolvedBy: 'acct-me' })]);
  });

  it('shows nothing to a user who cannot view the page', async () => {
    fake.addPage(PAGE, 2, { canView: false });
    await addProposal({ id: `${PAGE}:2:aaaaaaaa` });
    const s = await ui.pageStatus(onPage);
    expect(JSON.stringify(s)).not.toMatch(/Escalation|Moved|Summary|aaaaaaaa/);
  });

  it('the byline title counts a pending proposal without a Confluence call', async () => {
    fake.addPage(PAGE, 2);
    await addProposal({ id: `${PAGE}:2:aaaaaaaa` });
    vi.clearAllMocks();
    expect(await ui.pageTitle(onPage)).toEqual({
      title: 'Edit Guard: 1 proposed change',
      tooltip: 'An AI agent proposed a change to this page. Open to approve or decline it.',
    });
    await store.put(incident({ version: 1 }));
    expect((await ui.pageTitle(onPage)).title).toBe('Edit Guard: 1 risky edit, 1 proposed change');
    expect(fake.client.viewPage).not.toHaveBeenCalled();
  });

  it('the title reads the slot and one record, never a body or the page list of proposals (fix round 1)', async () => {
    fake.addPage(PAGE, 2);
    await addProposal({ id: `${PAGE}:2:aaaaaaaa` });
    const body = vi.spyOn(store, 'getProposalBody');
    const all = vi.spyOn(store, 'proposalsForPage');
    const one = vi.spyOn(store, 'getProposal');
    await ui.pageTitle(onPage);
    expect(body).not.toHaveBeenCalled();
    expect(all).not.toHaveBeenCalled();
    expect(one).toHaveBeenCalledTimes(1);
  });

  it('bylineTitle leaves out an expired proposal', async () => {
    fake.addPage(PAGE, 2);
    await addProposal({ id: `${PAGE}:2:aaaaaaaa`, at: new Date(NOW - 8 * 24 * HOUR).toISOString() });
    expect((await ui.pageTitle(onPage)).title).toBe('Edit Guard');
  });
});

describe('what the proposed page would say (F1)', () => {
  const preview = { text: 'Summary\nPREVIEW words of the proposed page', total: 4321, embeds: 0 };

  it('the byline, space and all-spaces rows carry the stored preview, without reading the body', async () => {
    fake.addPage(PAGE, 2);
    await addProposal({ id: `${PAGE}:2:aaaaaaaa`, preview });
    const body = vi.spyOn(store, 'getProposalBody');
    expect((await ui.pageStatus(onPage)).proposals?.[0].preview).toEqual(preview);
    expect((await ui.spaceProposals({ spaceId: SPACE }))[0].preview).toEqual(preview);
    expect((await ui.allSpacesProposals({})).rows[0].preview).toEqual(preview);
    expect(body).not.toHaveBeenCalled();
  });

  it('a proposal stored before previews existed has none', async () => {
    fake.addPage(PAGE, 2);
    await addProposal({ id: `${PAGE}:2:aaaaaaaa` });
    const [row] = (await ui.pageStatus(onPage)).proposals ?? [];
    expect(row.id).toBe(`${PAGE}:2:aaaaaaaa`);
    expect('preview' in row).toBe(false);
  });

  it('a page the user cannot view carries no preview anywhere', async () => {
    fake.addPage(PAGE, 2, { canView: false });
    await addProposal({ id: `${PAGE}:2:aaaaaaaa`, preview });
    const seen = JSON.stringify([
      await ui.pageStatus(onPage),
      await ui.spaceProposals({ spaceId: SPACE }),
      await ui.allSpacesProposals({}),
    ]);
    expect(seen).not.toMatch(/PREVIEW|preview/);
  });

  it('the store clears it when the proposal leaves proposed, and a patch cannot set it', async () => {
    fake.addPage(PAGE, 3);
    const p = await addProposal({ id: `${PAGE}:2:aaaaaaaa`, preview });
    expect(await store.updateProposal(p.id, { preview: { text: 'forged', total: 6, embeds: 0 } }, { expect: 'proposed' })).toMatchObject({ preview });
    for (const [k, status] of (['approved', 'declined', 'stale', 'expired'] as const).entries()) {
      const q = await addProposal({ id: `${PAGE}:2:0000000${k}`, preview });
      const out = await store.updateProposal(q.id, { status }, { expect: 'proposed' });
      expect(out && 'preview' in out).toBe(false);
      expect((await store.getProposal(q.id))?.preview).toBeUndefined();
    }
  });
});

describe('proposal lists on the space and all-spaces pages', () => {
  it('lists the proposals of the space on pages the user can view, newest first', async () => {
    fake.addPage(PAGE, 2);
    fake.addPage(OTHER_PAGE, 2, { canView: false });
    fake.addPage(THIRD_PAGE, 2, { canEdit: false });
    await addProposal({ id: `${PAGE}:2:aaaaaaaa` });
    await addProposal({ id: `${OTHER_PAGE}:2:bbbbbbbb`, pageId: OTHER_PAGE, reason: 'secret reason' });
    await addProposal({ id: `${THIRD_PAGE}:2:cccccccc`, pageId: THIRD_PAGE, at: new Date(NOW - 2 * HOUR).toISOString() });
    await addProposal({ id: `999:2:dddddddd`, pageId: '999', spaceId: OTHER_SPACE });
    fake.addPage('999', 2);
    const rows = await ui.spaceProposals({ spaceId: SPACE });
    expect(rows.map((r) => [r.id, r.title, r.canDecide])).toEqual([
      [`${PAGE}:2:aaaaaaaa`, `Page ${PAGE}`, true],
      [`${THIRD_PAGE}:2:cccccccc`, `Page ${THIRD_PAGE}`, false],
    ]);
    expect(JSON.stringify(rows)).not.toMatch(/secret reason|bbbbbbbb/);
    const all = await ui.allSpacesProposals({});
    expect(all.rows.map((r) => [r.id, r.spaceKey])).toEqual([
      [`${PAGE}:2:aaaaaaaa`, 'EG'],
      [`999:2:dddddddd`, 'OPS'],
      [`${THIRD_PAGE}:2:cccccccc`, 'EG'],
    ]);
  });

  it('does not check edit rights for decided proposals', async () => {
    fake.addPage(PAGE, 3);
    const p = await addProposal({ id: `${PAGE}:2:aaaaaaaa` });
    await store.updateProposal(p.id, { status: 'declined', resolvedBy: 'acct-me', resolvedAt: new Date(NOW).toISOString() }, { expect: 'proposed' });
    const rows = await ui.spaceProposals({ spaceId: SPACE });
    expect(rows).toEqual([expect.objectContaining({ status: 'declined', resolvedBy: 'acct-me' })]);
    expect(rows[0].canDecide).toBeUndefined();
    expect(rows[0].excerpt).toBe('');
    expect(rows[0].preview).toBeUndefined();
    expect(fake.client.pageOperations).not.toHaveBeenCalled();
  });

  it('an action outside the caller scope answers not-found', async () => {
    fake.addPage(PAGE, 2);
    await addProposal({ id: `${PAGE}:2:aaaaaaaa` });
    expect(await ui.declineProposal({ proposalId: `${PAGE}:2:aaaaaaaa` }, { pageId: OTHER_PAGE }, ME)).toMatchObject({ status: 'not-found' });
    expect(await ui.declineProposal({ proposalId: `${PAGE}:2:aaaaaaaa` }, { spaceId: OTHER_SPACE }, ME)).toMatchObject({ status: 'not-found' });
    expect(await ui.declineProposal({ proposalId: 'nonsense' }, { allSpaces: true }, ME)).toMatchObject({ status: 'not-found' });
    expect(await ui.declineProposal({ proposalId: `${PAGE}:2:aaaaaaaa` }, onSpace, ME)).toMatchObject({ status: 'declined' });
  });
});
