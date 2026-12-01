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
import { lossSummary } from '../src/score/summary';
import { createUiHandlers } from '../src/ui/resolvers';
import {
  AGENT_EDIT_MESSAGE,
  createMcpActions,
  MAX_STORAGE_CHARS,
  type McpClient,
  type McpDeps,
} from '../src/mcp/actions';
import { createMemoryStore, type Incident, type IncidentStore } from '../src/store/incidents';
import { PROPOSAL_SLOT_GRACE_MS } from '../src/store/proposals';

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
  /** Who writes through updatePage: the agent's user, or a person approving a proposal. */
  const state = { actor: USER };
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
    getVersionDetails: vi.fn(async (id: string, n: number, _as: 'app' | 'user') => {
      const v = view(id, n);
      return { version: v.version, message: v.message, authorId: v.authorId };
    }),
    updatePage: vi.fn(
      async (id: string, storage: string, baseVersion: number, message: string, _as: 'user', title: string) => {
        const p = page(id);
        if (!p.canView || !p.canEdit) throw new NotPermitted(`update page ${id}`);
        if (baseVersion !== p.versions.length) throw new Conflict(`update page ${id}`);
        p.title = title;
        p.versions.push({ storage, message, authorId: state.actor });
        const newVersion = p.versions.length;
        // The response names the version this write created, whatever the hook (a trigger) adds after it.
        await hooks.afterWrite?.(id, newVersion);
        return { newVersion, authorId: state.actor };
      },
    ),
    restoreVersion: vi.fn(async (id: string, n: number, message: string, as: 'app' | 'user') => {
      const p = page(id);
      if (as === 'user' && !p.canEdit) throw new NotPermitted(`restore page ${id}`);
      p.versions.push({ storage: p.versions[n - 1].storage, message, authorId: as === 'app' ? 'app' : USER });
      return { newVersion: p.versions.length };
    }),
    viewPage: vi.fn(async (id: string) =>
      pages.get(id)?.canView
        ? { title: page(id).title, webui: `/spaces/EG/pages/${id}`, version: page(id).versions.length }
        : undefined,
    ),
    pageOperations: vi.fn(async (id: string) => {
      const p = pages.get(id);
      if (!p?.canView) return [];
      const ops = [{ operation: 'read', targetType: 'page' }];
      return p.canEdit ? [...ops, { operation: 'update', targetType: 'page' }] : ops;
    }),
    currentUserName: vi.fn(async (): Promise<string | undefined> => 'Agent User'),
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
  return { client, pages, page, addPage, hooks, state };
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
    // Confirming stores the change for a person; it is not a way past the check (P1).
    expect(r.hint).toMatch(/Nothing is written then: Edit Guard keeps your change for a person to approve or decline/);
    expect(r.hint).not.toMatch(/puts the page back/);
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
    expect(await store.proposalsForPage(PAGE)).toEqual([]);
  });

  it('caps a long reason', async () => {
    fake.addPage(PAGE, [emptied.before]);
    await actions.safe_update_page(
      { pageId: PAGE, storage: emptied.after, baseVersion: 1, confirm_destructive: true, reason: 'r'.repeat(2000) },
      caller,
    );
    expect((await store.proposalsForPage(PAGE))[0].reason).toHaveLength(500);
  });
});

/* ---- Pending proposals (P1 to P4): the agent proposes, nothing is written, a person decides ---- */

const PROPOSED_MESSAGE =
  'Not written. Your change is waiting for a person to approve it in Edit Guard on this page. Your reason is shown to them.';
const APPROVER = 'acct-approver';
const DAY = 86_400_000;

describe('proposals', () => {
  let ui: ReturnType<typeof createUiHandlers>;
  const confirmed = (storage = emptied.after, baseVersion = 1, reason = 'Archiving: moved to the new runbook') => ({
    pageId: PAGE,
    storage,
    baseVersion,
    confirm_destructive: true,
    reason,
  });
  const propose = async (input = confirmed()) => {
    const out = await actions.safe_update_page(input, caller);
    expect(out).toMatchObject({ status: 'proposed' });
    return (out as { proposalId: string }).proposalId;
  };
  const triggerEvent = (version: number, by: string) =>
    onPageUpdate(
      {
        eventType: 'avi:confluence:updated:page',
        eventCreatedDate: new Date(NOW + version * 1000).toISOString(),
        content: { id: PAGE, space: { id: Number(SPACE) }, version: { number: version, by: { accountId: by } } },
      },
      { client: fake.client, store, sleep: async () => {} },
    );
  const comments = () => fake.client.createFooterComment.mock.calls.map(([, body]) => String(body));
  const commentUpdates = () => fake.client.updateFooterComment.mock.calls.map(([, body]) => String(body));
  const approver = { accountId: APPROVER };

  beforeEach(() => {
    ui = createUiHandlers({ client: fake.client, store, now: () => NOW, sleep: async () => {} });
    fake.addPage(PAGE, [emptied.before]);
  });

  describe('P1: a confirmed destructive change is stored, not written', () => {
    it.each([true, false])('stores it and writes nothing (auto-restore %s)', async (autoRestore) => {
      await store.setSettings(SPACE, { autoRestore, sensitivity: 'normal', comments: 'auto-restores' });
      const out = await actions.safe_update_page(confirmed(), caller);
      expect(out).toEqual({ status: 'proposed', proposalId: expect.stringMatching(new RegExp(`^${PAGE}:1:[0-9a-f]{8}$`)), message: PROPOSED_MESSAGE });
      expect(fake.client.updatePage).not.toHaveBeenCalled();
      expect(fake.page(PAGE).versions).toHaveLength(1);
      expect(await incidents()).toEqual([]);
      const [p, ...rest] = await store.proposalsForPage(PAGE);
      expect(rest).toEqual([]);
      expect(p).toMatchObject({
        id: (out as { proposalId: string }).proposalId,
        pageId: PAGE,
        spaceId: SPACE,
        baseVersion: 1,
        reason: 'Archiving: moved to the new runbook',
        accountId: USER,
        at: new Date(NOW).toISOString(),
        status: 'proposed',
        tool: 'safe-update-page',
      });
      expect(p.report.level).toBe('wipe');
      expect(p.report.excerpt.length).toBeGreaterThan(0);
      expect(await store.getProposalBody(p)).toBe(emptied.after);
    });

    it("keeps the proposed body's outline, at most 10 section titles", async () => {
      const sections = Array.from({ length: 12 }, (_, k) => `<h2>Part ${k + 1}</h2><p>x</p>`).join('');
      await propose(confirmed(sections));
      const [p] = await store.proposalsForPage(PAGE);
      expect(p.keeps).toEqual(Array.from({ length: 10 }, (_, k) => `Part ${k + 1}`));
      expect(p.keepsTotal).toBe(12);
    });

    it('works the same from edit-section and replace-text', async () => {
      fake.addPage(PAGE, [runbook]);
      const section = await actions.edit_section(
        { pageId: PAGE, baseVersion: 1, heading: 'Payments incident runbook', storage: '<p>Moved.</p>', confirm_destructive: true, reason: 'Moved' },
        caller,
      );
      expect(section).toEqual({ status: 'proposed', proposalId: expect.any(String), message: PROPOSED_MESSAGE });
      expect((await store.proposalsForPage(PAGE))[0].tool).toBe('edit-section');
      expect(fake.client.updatePage).not.toHaveBeenCalled();
    });

    it('answers a retried call (same caller, base version and body) with its own proposal, not review-pending', async () => {
      const id = await propose();
      expect(await actions.safe_update_page(confirmed(), caller)).toEqual({ status: 'proposed', proposalId: id, message: PROPOSED_MESSAGE });
      expect(await store.proposalsForPage(PAGE)).toHaveLength(1);
      expect(fake.client.createFooterComment).toHaveBeenCalledTimes(1);
      // Another user's agent with the same body is still refused.
      expect(await actions.safe_update_page(confirmed(), { accountId: 'acct-other' })).toMatchObject({ status: 'review-pending' });
    });

    it('does not take over a slot another call just took and has not stored yet; does after the grace period', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        await store.takeProposalSlot(PAGE, `${PAGE}:1:0000beef`); // a concurrent call, before its putProposal
        expect(await actions.safe_update_page(confirmed(), caller)).toMatchObject({ status: 'review-pending' });
        expect(await store.proposalsForPage(PAGE)).toEqual([]);
        expect(await store.pendingProposalId(PAGE)).toBe(`${PAGE}:1:0000beef`);
        vi.setSystemTime(Date.now() + PROPOSAL_SLOT_GRACE_MS + 1000);
        await propose();
      } finally {
        vi.useRealTimers();
      }
    });

    it('refuses a second confirmed change while one is pending, and writes nothing', async () => {
      await propose();
      for (let k = 0; k < 3; k++) {
        expect(await actions.safe_update_page(confirmed('<p>Other</p>'), caller)).toEqual({
          status: 'review-pending',
          message:
            "An agent's change to this page is already waiting for a person to decide, so nothing was written. " +
            'Ask them to review it in Edit Guard on this page.',
        });
      }
      expect(await store.proposalsForPage(PAGE)).toHaveLength(1);
      expect(fake.client.updatePage).not.toHaveBeenCalled();
    });

    it('lets an ordinary edit through while a proposal is pending; that proposal then reads as stale', async () => {
      const id = await propose();
      const added = emptied.before + '<p>One more line.</p>';
      expect(await actions.safe_update_page({ pageId: PAGE, storage: added, baseVersion: 1 }, caller)).toEqual({ status: 'written', version: 2 });
      const listed = (await actions.list_flagged_edits({})) as { proposals: Array<{ proposalId: string; status: string }> };
      expect(listed.proposals).toEqual([expect.objectContaining({ proposalId: id, status: 'stale' })]);
    });

    it('a pending proposal the page moved past no longer blocks a new one, and is marked stale with its comment updated', async () => {
      const old = await propose();
      fake.page(PAGE).versions.push({ storage: emptied.before + '<p>more</p>', message: '', authorId: 'acct-human' }); // v2
      const fresh = await propose(confirmed(emptied.after, 2));
      expect(fresh).not.toBe(old);
      expect((await store.getProposal(old))?.status).toBe('stale');
      expect(commentUpdates().at(-1)).toMatch(/<p>Update: could not be applied because the page changed\.<\/p>$/);
    });

    it('proposals expire after 7 days: shown as expired, and they stop blocking new ones', async () => {
      const old = new Date(NOW - 7 * DAY - 1000).toISOString();
      const p = await store.putProposal(
        { id: `${PAGE}:1:00000001`, pageId: PAGE, spaceId: SPACE, baseVersion: 1, report: { ...report, level: 'wipe' }, reason: 'old', accountId: USER, at: old, tool: 'safe-update-page', keeps: [], keepsTotal: 0, status: 'proposed' },
        emptied.after,
      );
      await store.takeProposalSlot(PAGE, p.id);
      const listed = (await actions.list_flagged_edits({})) as { proposals: Array<{ status: string }> };
      expect(listed.proposals.map((x) => x.status)).toEqual(['expired']);
      expect(await ui.approveProposal({ proposalId: p.id }, { pageId: PAGE }, approver)).toMatchObject({ status: 'not-allowed', message: expect.stringMatching(/expired/) });
      expect(fake.client.updatePage).not.toHaveBeenCalled();
      await propose();
      expect((await store.getProposal(p.id))?.status).toBe('expired');
    });

    it('answers not-permitted, and stores nothing, when the user cannot edit the page', async () => {
      fake.addPage(PAGE, [emptied.before], { canEdit: false });
      expect(await actions.safe_update_page(confirmed(), caller)).toMatchObject({ status: 'not-permitted' });
      expect(await store.proposalsForPage(PAGE)).toEqual([]);
      expect(await store.pendingProposalId(PAGE)).toBeUndefined();
      expect(fake.client.createFooterComment).not.toHaveBeenCalled();
    });

    it('stores nothing and gives the slot back when the proposal cannot be stored', async () => {
      vi.spyOn(store, 'putProposal').mockRejectedValueOnce(new Error('kvs down'));
      expect(await actions.safe_update_page(confirmed(), caller)).toMatchObject({ status: 'error' });
      expect(await store.pendingProposalId(PAGE)).toBeUndefined();
      expect(fake.client.createFooterComment).not.toHaveBeenCalled();
      await propose();
    });

    it('logs ids and outcomes only: no body, excerpt or reason', async () => {
      await propose(confirmed(emptied.after, 1, 'Archiving runbook'));
      const text = allLogs();
      expect(text).toContain('"proposed"');
      expect(text).not.toMatch(/Archiving runbook/);
      expect(text).not.toContain((await store.proposalsForPage(PAGE))[0].report.excerpt);
    });
  });

  describe('F1: a preview of what the proposed page would say', () => {
    it('is stored with the proposal: the visible text, cut at 1,500 characters, with the total', async () => {
      const paragraphs = Array.from({ length: 100 }, (_, k) => `${String(k).padStart(3, '0')} ${`word${k} `.repeat(16)}`.slice(0, 100));
      fake.addPage(PAGE, [paragraphs.map((t) => `<p>${t}</p>`).join('')]);
      const kept = paragraphs.slice(0, 20);
      const id = await propose(confirmed(`<h2>Kept</h2>${kept.map((t) => `<p>${t}</p>`).join('')}`));
      const full = ['Kept', ...kept.map((t) => t.replace(/\s+/g, ' ').trim())].join('\n');
      expect(full.length).toBeGreaterThan(1500);
      expect((await store.getProposal(id))?.preview).toEqual({ text: full.slice(0, 1500), total: full.length, embeds: 0 });
    });

    it('is empty for a proposal that would empty the page', async () => {
      const id = await propose(confirmed('<p></p>'));
      expect((await store.getProposal(id))?.preview).toEqual({ text: '', total: 0, embeds: 0 });
    });

    it('is never in the tool answer or in list-flagged-edits', async () => {
      const out = await actions.safe_update_page(confirmed('<p>Proposed words only</p>'), caller);
      expect(out).toEqual({ status: 'proposed', proposalId: expect.any(String), message: PROPOSED_MESSAGE });
      expect((await store.getProposal((out as { proposalId: string }).proposalId))?.preview?.text).toBe('Proposed words only');
      const listed = JSON.stringify(await actions.list_flagged_edits({}));
      expect(listed).toContain((out as { proposalId: string }).proposalId);
      expect(listed).not.toMatch(/Proposed words|preview/);
    });

    it('is cleared once the proposal is approved', async () => {
      fake.state.actor = APPROVER;
      const id = await propose();
      expect((await store.getProposal(id))?.preview).toBeDefined();
      expect(await ui.approveProposal({ proposalId: id }, { pageId: PAGE }, approver)).toMatchObject({ status: 'approved' });
      expect((await store.getProposal(id))?.preview).toBeUndefined();
    });

    it('is cleared once the proposal is declined', async () => {
      const id = await propose();
      expect((await store.getProposal(id))?.preview).toBeDefined();
      expect(await ui.declineProposal({ proposalId: id }, { pageId: PAGE }, approver)).toMatchObject({ status: 'declined' });
      expect((await store.getProposal(id))?.preview).toBeUndefined();
    });

    it('is cleared once the proposal is closed as stale', async () => {
      const old = await propose();
      expect((await store.getProposal(old))?.preview).toBeDefined();
      fake.page(PAGE).versions.push({ storage: emptied.before + '<p>more</p>', message: '', authorId: 'acct-human' });
      await propose(confirmed(emptied.after, 2));
      expect(await store.getProposal(old)).toMatchObject({ status: 'stale' });
      expect((await store.getProposal(old))?.preview).toBeUndefined();
    });
  });

  describe('P3: the page comment', () => {
    it('mentions the person who ran the agent, says nothing changed, and quotes no page text or reason', async () => {
      await propose();
      const [c, ...more] = comments();
      expect(more).toEqual([]);
      expect(c).toBe(
        `<p>An AI agent working for <ac:link><ri:user ri:account-id="${USER}" /></ac:link> proposes a change to this page ` +
          `that would remove ${lossSummary((await store.proposalsForPage(PAGE))[0].report)}. Nothing has been changed. ` +
          'Approve or decline it from Edit Guard on this page.</p>',
      );
      expect(c).not.toMatch(/Archiving/);
      expect(fake.client.createFooterComment.mock.calls[0][2]).toBe('app');
    });

    it.each(['auto-restores', 'all'] as const)('is posted when comments are %s, and never when they are off', async (comments) => {
      await store.setSettings(SPACE, { autoRestore: false, sensitivity: 'normal', comments });
      await propose();
      expect(fake.client.createFooterComment).toHaveBeenCalledTimes(1);
      await store.setSettings(SPACE, { autoRestore: true, sensitivity: 'normal', comments: 'off' });
      fake.addPage('9001', [emptied.before]);
      await actions.safe_update_page({ ...confirmed(), pageId: '9001' }, caller);
      expect(fake.client.createFooterComment).toHaveBeenCalledTimes(1);
    });

    it('a failed comment does not fail the proposal', async () => {
      fake.client.createFooterComment.mockRejectedValueOnce(new ConfluenceError('boom', 500));
      await propose();
    });
  });

  describe('P2: Approve', () => {
    it('writes the stored body as the approving user at the base version, with a message and a write marker', async () => {
      fake.state.actor = APPROVER;
      fake.client.currentUserName.mockResolvedValueOnce('Dana Reyes');
      const id = await propose();
      const out = await ui.approveProposal({ proposalId: id }, { pageId: PAGE }, approver);
      expect(out).toEqual({ status: 'approved', message: "Applied the agent's change as version 2. Reload the page to see it." });
      const [pageId, body, base, message, as, title] = fake.client.updatePage.mock.calls[0];
      expect([pageId, body, base, as, title]).toEqual([PAGE, emptied.after, 1, 'user', `Page ${PAGE}`]);
      expect(message).toBe("Applied an AI agent's change, approved by Dana Reyes through Edit Guard");
      expect(await store.getWriteMarker(PAGE, 2)).toMatchObject({ writer: 'user', accountId: APPROVER });
      expect(await store.getProposal(id)).toMatchObject({ status: 'approved', appliedVersion: 2, resolvedBy: APPROVER, resolvedAt: expect.any(String) });
      expect(await store.getProposalBody((await store.getProposal(id))!)).toBeUndefined();
      expect(await store.pendingProposalId(PAGE)).toBeUndefined();
      expect(commentUpdates()).toEqual([expect.stringMatching(new RegExp(`<p>Update: approved by <ac:link><ri:user ri:account-id="${APPROVER}" /></ac:link>, now version 2\\.</p>$`))]);
    });

    it('names no one in the version message when the name lookup fails', async () => {
      fake.client.currentUserName.mockRejectedValueOnce(new ConfluenceError('boom', 500));
      const id = await propose();
      await ui.approveProposal({ proposalId: id }, { pageId: PAGE }, { accountId: USER });
      expect(fake.client.updatePage.mock.calls[0][3]).toBe("Applied an AI agent's change through Edit Guard, approved by the author of this version");
    });

    it.each(['during the write', 'after the write'])(
      'the approved write is not scored or restored by the trigger, event %s (auto-restore on)',
      async (when) => {
        fake.state.actor = APPROVER;
        const id = await propose();
        if (when === 'during the write') fake.hooks.afterWrite = async (_id, version) => void (await triggerEvent(version, APPROVER));
        expect(await ui.approveProposal({ proposalId: id }, { pageId: PAGE }, approver)).toMatchObject({ status: 'approved' });
        if (when === 'after the write') await triggerEvent(2, APPROVER);
        expect(fake.client.restoreVersion).not.toHaveBeenCalled();
        expect(await incidents()).toEqual([]);
        expect(fake.page(PAGE).versions.at(-1)?.storage).toBe(emptied.after);
        expect(allLogs()).toContain('"own-restore"');
      },
    );

    it('a version that only copies the message, by someone else, is still scored and restored', async () => {
      const id = await propose();
      fake.state.actor = APPROVER;
      await ui.approveProposal({ proposalId: id }, { pageId: PAGE }, approver);
      const message = fake.page(PAGE).versions[1].message;
      fake.page(PAGE).versions.push({ storage: emptied.before, message: '', authorId: 'acct-human' }); // v3
      fake.page(PAGE).versions.push({ storage: emptied.after, message, authorId: 'acct-attacker' }); // v4
      await triggerEvent(4, 'acct-attacker');
      expect(fake.client.restoreVersion).toHaveBeenCalledTimes(1);
    });

    it('is refused as stale after a newer version, writes nothing, and updates the comment', async () => {
      const id = await propose();
      fake.page(PAGE).versions.push({ storage: emptied.before + '<p>later</p>', message: '', authorId: 'acct-human' });
      expect(await ui.approveProposal({ proposalId: id }, { pageId: PAGE }, approver)).toEqual({
        status: 'changed-since',
        message: 'The page changed after the agent proposed this, so it cannot be applied. Ask the agent to read the page again.',
      });
      expect(fake.client.updatePage).not.toHaveBeenCalled();
      expect(await store.getProposal(id)).toMatchObject({ status: 'stale' });
      expect(await store.pendingProposalId(PAGE)).toBeUndefined();
      expect(commentUpdates()).toEqual([expect.stringMatching(/<p>Update: could not be applied because the page changed\.<\/p>$/)]);
    });

    it('is refused as stale when an edit lands between the check and the write (409)', async () => {
      const id = await propose();
      fake.client.updatePage.mockImplementationOnce(async () => {
        fake.page(PAGE).versions.push({ storage: '<p>someone</p>', message: '', authorId: 'acct-human' });
        throw new Conflict(`update page ${PAGE}`);
      });
      expect(await ui.approveProposal({ proposalId: id }, { pageId: PAGE }, approver)).toMatchObject({ status: 'changed-since' });
      expect(await store.getProposal(id)).toMatchObject({ status: 'stale' });
      expect(await store.getWriteMarker(PAGE, 2)).toBeUndefined();
    });

    it('after a write that may have landed, keeps the proposal and the claim; a later click finds the write and records it', async () => {
      fake.state.actor = APPROVER;
      const id = await propose();
      fake.client.updatePage.mockImplementationOnce(async (pid, storage, _base, message) => {
        fake.page(pid).versions.push({ storage, message, authorId: APPROVER });
        throw new ConfluenceError('update failed with HTTP 503', 503);
      });
      expect(await ui.approveProposal({ proposalId: id }, { pageId: PAGE }, approver)).toMatchObject({ status: 'error' });
      expect((await store.getProposal(id))?.status).toBe('proposed');
      expect(await ui.approveProposal({ proposalId: id }, { pageId: PAGE }, approver)).toMatchObject({ status: 'busy' });
      await store.releaseRestore(`proposal:${id}`); // the claim's TTL ends
      await store.deleteWriteMarker(PAGE, 2); // the marker's hour is over: the record alone must say it landed
      expect(await ui.approveProposal({ proposalId: id }, { pageId: PAGE }, approver)).toMatchObject({ status: 'approved' });
      expect(await store.getProposal(id)).toMatchObject({ status: 'approved', appliedVersion: 2, resolvedBy: APPROVER });
      expect(fake.client.updatePage).toHaveBeenCalledTimes(1);
    });

    describe('an approval that landed behind a 503 is recorded approved by whoever closes the proposal next (fix round 1)', () => {
      const landBehind503 = async () => {
        fake.state.actor = APPROVER;
        const id = await propose();
        fake.client.updatePage.mockImplementationOnce(async (pid, storage, _base, message) => {
          fake.page(pid).versions.push({ storage, message, authorId: APPROVER });
          throw new ConfluenceError('update failed with HTTP 503', 503);
        });
        expect(await ui.approveProposal({ proposalId: id }, { pageId: PAGE }, approver)).toMatchObject({ status: 'error' });
        expect(await store.getProposal(id)).toMatchObject({ status: 'proposed', applying: { version: 2, by: APPROVER } });
        await store.releaseRestore(`proposal:${id}`); // the claim's TTL ends
        await store.deleteWriteMarker(PAGE, 2); // and the marker's hour
        fake.client.updateFooterComment.mockClear();
        return id;
      };
      const approvedLine = new RegExp(`<p>Update: approved by <ac:link><ri:user ri:account-id="${APPROVER}" /></ac:link>, now version 2\\.</p>$`);

      it('Decline: records approved, writes nothing, and the comment says approved', async () => {
        const id = await landBehind503();
        const out = await ui.declineProposal({ proposalId: id }, { pageId: PAGE }, { accountId: 'acct-someone' });
        expect(out).toEqual({ status: 'approved', message: "The agent's change was already applied as version 2, so there is nothing to decline." });
        expect(await store.getProposal(id)).toMatchObject({ status: 'approved', appliedVersion: 2, resolvedBy: APPROVER });
        expect(commentUpdates()).toEqual([expect.stringMatching(approvedLine)]);
        expect(commentUpdates().join('')).not.toMatch(/declined|could not be applied/);
        expect(fake.client.updatePage).toHaveBeenCalledTimes(1);
      });

      it('a new proposal on the page: the old one is recorded approved, not stale', async () => {
        const id = await landBehind503();
        fake.page(PAGE).versions.push({ storage: emptied.before, message: '', authorId: 'acct-human' }); // v3: put back by hand
        await propose(confirmed(emptied.after, 3));
        expect(await store.getProposal(id)).toMatchObject({ status: 'approved', appliedVersion: 2, resolvedBy: APPROVER });
        expect(commentUpdates()).toEqual([expect.stringMatching(approvedLine)]);
      });

      it('the byline: shown as approved, not as a stale proposal, reading version details and no body', async () => {
        const id = await landBehind503();
        fake.client.getPageVersion.mockClear();
        const s = await ui.pageStatus({ pageId: PAGE });
        expect(fake.client.getPageVersion).not.toHaveBeenCalled();
        expect(fake.client.getVersionDetails).toHaveBeenCalledWith(PAGE, 2, 'user');
        expect(commentUpdates()).toEqual([expect.stringMatching(approvedLine)]);
        expect(s.proposals ?? []).toEqual([]);
        expect(s.recentProposals).toEqual([expect.objectContaining({ id, status: 'approved', appliedVersion: 2 })]);
        expect((await store.getProposal(id))?.status).toBe('approved');
      });

      it('list-flagged-edits: shown as approved', async () => {
        const id = await landBehind503();
        const out = (await actions.list_flagged_edits({})) as { proposals: Array<Record<string, unknown>> };
        expect(out.proposals).toEqual([expect.objectContaining({ proposalId: id, status: 'approved', appliedVersion: 2 })]);
      });

      it('a reader that opens the panel while Approve is writing records nothing and adds no line: one approved line (fix round 2)', async () => {
        fake.state.actor = APPROVER;
        const id = await propose();
        fake.client.updateFooterComment.mockClear();
        fake.client.updatePage.mockImplementationOnce(async (pid, storage, _base, message) => {
          fake.page(pid).versions.push({ storage, message, authorId: APPROVER });
          await ui.pageStatus({ pageId: PAGE }); // before the PUT's answer arrives
          await actions.list_flagged_edits({});
          return { newVersion: 2, authorId: APPROVER };
        });
        expect(await ui.approveProposal({ proposalId: id }, { pageId: PAGE }, approver)).toMatchObject({ status: 'approved' });
        expect(await store.getProposal(id)).toMatchObject({ status: 'approved', appliedVersion: 2 });
        expect(commentUpdates()).toEqual([expect.stringMatching(approvedLine)]);
      });

      it('a version at that number by someone else, or with another message, is not taken for the approval', async () => {
        fake.state.actor = APPROVER;
        const id = await propose();
        fake.client.updatePage.mockImplementationOnce(async (pid) => {
          fake.page(pid).versions.push({ storage: '<p>someone</p>', message: '', authorId: 'acct-human' });
          throw new ConfluenceError('update failed with HTTP 503', 503);
        });
        await ui.approveProposal({ proposalId: id }, { pageId: PAGE }, approver);
        await store.releaseRestore(`proposal:${id}`);
        expect(await ui.declineProposal({ proposalId: id }, { pageId: PAGE }, approver)).toMatchObject({ status: 'declined' });
      });
    });

    it('a failed read before the write answers error and gives the claim back, so the next click is not busy (fix round 2)', async () => {
      const id = await propose();
      fake.client.getCurrent.mockRejectedValueOnce(new ConfluenceError('page failed with HTTP 503', 503));
      expect(await ui.approveProposal({ proposalId: id }, { pageId: PAGE }, approver)).toEqual({
        status: 'error',
        message: expect.any(String),
      });
      expect(fake.client.updatePage).not.toHaveBeenCalled();
      expect(await ui.approveProposal({ proposalId: id }, { pageId: PAGE }, approver)).toMatchObject({ status: 'approved' });
    });

    it.each(['approveProposal', 'declineProposal'] as const)(
      '%s on an expired proposal answers a clean error when the landed check cannot read the page (fix round 2)',
      async (action) => {
        const at = new Date(NOW - 8 * DAY).toISOString();
        const p = await store.putProposal(
          { id: `${PAGE}:1:00000002`, pageId: PAGE, spaceId: SPACE, baseVersion: 1, report: { ...report, level: 'wipe' }, reason: 'old', accountId: USER, at, tool: 'safe-update-page', keeps: [], keepsTotal: 0, status: 'proposed' },
          emptied.after,
        );
        await store.updateProposal(p.id, { applying: { version: 2, messageHash: 'x', by: APPROVER, at } }, { expect: 'proposed' });
        fake.client.getVersionDetails.mockRejectedValueOnce(new ConfluenceError('versions failed with HTTP 503', 503));
        expect(await ui[action]({ proposalId: p.id }, { pageId: PAGE }, approver)).toEqual({ status: 'error', message: expect.any(String) });
        expect((await store.getProposal(p.id))?.status).toBe('proposed');
        expect(await store.claimRestore(`proposal:${p.id}`)).toBe(true); // given back
      },
    );

    it('answers not-permitted when the user cannot edit the page, and leaves the proposal pending', async () => {
      const id = await propose();
      fake.page(PAGE).canEdit = false;
      expect(await ui.approveProposal({ proposalId: id }, { pageId: PAGE }, approver)).toMatchObject({ status: 'not-permitted' });
      expect((await store.getProposal(id))?.status).toBe('proposed');
      expect(await store.getWriteMarker(PAGE, 2)).toBeUndefined();
    });

    it('two clicks at once write once', async () => {
      const id = await propose();
      const outs = await Promise.all([
        ui.approveProposal({ proposalId: id }, { pageId: PAGE }, approver),
        ui.approveProposal({ proposalId: id }, { pageId: PAGE }, approver),
        ui.declineProposal({ proposalId: id }, { pageId: PAGE }, approver),
      ]);
      expect(fake.client.updatePage).toHaveBeenCalledTimes(1);
      expect(outs.filter((o) => o.status === 'approved')).toHaveLength(1);
      expect(outs.filter((o) => o.status === 'declined')).toHaveLength(0);
    });

    it('refuses a caller with no account id, and a proposal already decided', async () => {
      const id = await propose();
      expect(await ui.approveProposal({ proposalId: id }, { pageId: PAGE }, {})).toMatchObject({ status: 'unknown-user' });
      expect(await ui.declineProposal({ proposalId: id }, { pageId: PAGE }, {})).toMatchObject({ status: 'unknown-user' });
      await ui.declineProposal({ proposalId: id }, { pageId: PAGE }, approver);
      expect(await ui.approveProposal({ proposalId: id }, { pageId: PAGE }, approver)).toMatchObject({ status: 'not-allowed' });
      expect(fake.client.updatePage).not.toHaveBeenCalled();
    });

    it('treats a body that can no longer be read as expired, and writes nothing', async () => {
      const id = await propose();
      await store.deleteProposalBody((await store.getProposal(id))!);
      expect(await ui.approveProposal({ proposalId: id }, { pageId: PAGE }, approver)).toMatchObject({ status: 'not-allowed', message: expect.stringMatching(/propose it again/) });
      expect(fake.client.updatePage).not.toHaveBeenCalled();
      expect((await store.getProposal(id))?.status).toBe('expired');
    });
  });

  describe('P2: Decline', () => {
    it('writes nothing, records who and when, frees the page and updates the comment', async () => {
      const id = await propose();
      expect(await ui.declineProposal({ proposalId: id }, { pageId: PAGE }, approver)).toEqual({
        status: 'declined',
        message: 'Declined. Nothing was written, and the page stays as it is.',
      });
      expect(fake.client.updatePage).not.toHaveBeenCalled();
      expect(await store.getProposal(id)).toMatchObject({ status: 'declined', resolvedBy: APPROVER, resolvedAt: expect.any(String) });
      expect(await store.getProposalBody((await store.getProposal(id))!)).toBeUndefined();
      expect(await store.pendingProposalId(PAGE)).toBeUndefined();
      expect(commentUpdates()).toEqual([expect.stringMatching(new RegExp(`<p>Update: declined by <ac:link><ri:user ri:account-id="${APPROVER}" /></ac:link>\\.</p>$`))]);
      await propose();
    });

    it('is refused for a user who can only view the page', async () => {
      const id = await propose();
      fake.page(PAGE).canEdit = false;
      expect(await ui.declineProposal({ proposalId: id }, { pageId: PAGE }, approver)).toMatchObject({ status: 'not-permitted' });
      expect((await store.getProposal(id))?.status).toBe('proposed');
    });
  });

  describe('an unviewable page reveals nothing', () => {
    it('approve, decline and the list answer as if there were no proposal', async () => {
      fake.addPage(HIDDEN, [emptied.before]);
      const out = (await actions.safe_update_page({ ...confirmed(), pageId: HIDDEN }, caller)) as { proposalId: string };
      fake.page(HIDDEN).canView = false;
      fake.page(HIDDEN).title = 'Secret plans';
      for (const r of [
        await ui.approveProposal({ proposalId: out.proposalId }, { allSpaces: true }, approver),
        await ui.declineProposal({ proposalId: out.proposalId }, { allSpaces: true }, approver),
      ]) {
        expect(r).toEqual({ status: 'not-found', message: expect.any(String) });
      }
      expect(await ui.approveProposal({ proposalId: out.proposalId }, { pageId: PAGE }, approver)).toMatchObject({ status: 'not-found' });
      expect(fake.client.updatePage).not.toHaveBeenCalled();
      expect((await store.getProposal(out.proposalId))?.status).toBe('proposed');
      const listed = await actions.list_flagged_edits({});
      expect(listed).toEqual({ edits: [], proposals: [] });
    });
  });

  describe('P4: list-flagged-edits shows proposals', () => {
    it('with status, ids, versions and the reason as untrusted text, and never the proposed or removed text', async () => {
      const pending = await propose(confirmed('<h2>Kept heading</h2><p>Proposed words</p>'));
      fake.addPage('9002', [emptied.before]);
      const other = (await actions.safe_update_page({ ...confirmed(), pageId: '9002' }, caller)) as { proposalId: string };
      fake.state.actor = APPROVER;
      await ui.approveProposal({ proposalId: other.proposalId }, { allSpaces: true }, approver);
      const out = (await actions.list_flagged_edits({})) as { edits: unknown[]; proposals: Array<Record<string, unknown>> };
      expect(out.edits).toEqual([]);
      const byId = new Map(out.proposals.map((p) => [p.proposalId, p]));
      expect(byId.get(pending)).toEqual({
        proposalId: pending,
        pageId: PAGE,
        spaceId: SPACE,
        title: `Page ${PAGE}`,
        baseVersion: 1,
        currentVersion: 1,
        status: 'proposed',
        level: 'wipe',
        lost: expect.any(String),
        textRemovedRatio: expect.any(Number),
        at: new Date(NOW).toISOString(),
        accountId: USER,
        agentReason: { text: 'Archiving: moved to the new runbook', note: 'Written by the agent that made the change; not checked.' },
      });
      expect(byId.get(other.proposalId)).toMatchObject({ status: 'approved', appliedVersion: 2, resolvedBy: APPROVER });
      const text = JSON.stringify(out);
      expect(text).not.toMatch(/Kept heading|Proposed words/);
      const removed = (await store.proposalsForPage(PAGE))[0].report.excerpt;
      expect(removed.length).toBeGreaterThan(0);
      expect(text).not.toContain(removed);
      expect(text).not.toMatch(/excerpt|removedHeadings|keeps|preview/);
      expect((await store.getProposal(pending))?.preview?.text).toBe('Kept heading\nProposed words');
    });

    it('filters proposals by space like edits', async () => {
      fake.addPage('555', [emptied.before], { spaceId: OTHER_SPACE });
      await propose();
      await actions.safe_update_page({ ...confirmed(), pageId: '555' }, caller);
      const out = (await actions.list_flagged_edits({ spaceId: OTHER_SPACE })) as { proposals: Array<{ pageId: string }> };
      expect(out.proposals.map((p) => p.pageId)).toEqual(['555']);
    });
  });
});

describe('safe_update_page (ordinary writes)', () => {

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
    expect(await store.proposalsForPage(PAGE)).toEqual([]);
  });

  it('returns conflict when an edit lands between the check and the write', async () => {
    fake.addPage(PAGE, [typo.before]);
    fake.client.updatePage.mockImplementationOnce(async () => {
      fake.page(PAGE).versions.push({ storage: '<p>someone</p>', message: '', authorId: 'acct-human' });
      throw new Conflict(`update page ${PAGE}`);
    });
    const out = await actions.safe_update_page({ pageId: PAGE, storage: typo.after, baseVersion: 1 }, caller);
    expect(out).toMatchObject({ status: 'conflict', currentVersion: 2 });
    expect(await incidents()).toEqual([]);
  });

  it('says so when Confluence wrote another version than baseVersion + 1', async () => {
    fake.addPage(PAGE, [typo.before]);
    fake.client.updatePage.mockImplementationOnce(async (id, storage, _base, message) => {
      fake.page(id).versions.push({ storage: '<p>someone</p>', message: '', authorId: 'acct-human' });
      fake.page(id).versions.push({ storage, message, authorId: USER });
      return { newVersion: 3, authorId: USER };
    });
    const out = await actions.safe_update_page({ pageId: PAGE, storage: typo.after, baseVersion: 1 }, caller);
    expect(out).toEqual({
      status: 'written-over-newer-edit',
      version: 3,
      expectedVersion: 2,
      message: expect.stringMatching(/version 3.+get-page/),
    });
    expect(allLogs()).toContain('"unexpected-version"');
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
    fake.addPage(PAGE, [typo.before]);
    fake.client.updatePage.mockRejectedValueOnce(new Conflict(`update page ${PAGE}`));
    const out = await actions.safe_update_page({ pageId: PAGE, storage: typo.after, baseVersion: 1 }, caller);
    expect(out).toMatchObject({ status: 'rejected' });
    expect((out as { message: string }).message).toMatch(/approval/);
  });

  it('answers not-permitted when the user cannot edit the page', async () => {
    fake.addPage(PAGE, [typo.before], { canEdit: false });
    const out = await actions.safe_update_page({ pageId: PAGE, storage: typo.after, baseVersion: 1 }, caller);
    expect(out).toMatchObject({ status: 'not-permitted' });
    expect(await incidents()).toEqual([]);
  });

  it.each([503, 408])('says a write answered %i may or may not have landed', async (status) => {
    fake.addPage(PAGE, [typo.before]);
    fake.client.updatePage.mockRejectedValueOnce(new ConfluenceError(`update failed with HTTP ${status}`, status));
    const out = await actions.safe_update_page({ pageId: PAGE, storage: typo.after, baseVersion: 1 }, caller);
    expect(out).toMatchObject({ status: 'error' });
    expect((out as { message: string }).message).toMatch(/may or may not have landed.+get-page/);
    expect((out as { message: string }).message).not.toMatch(/rejected/);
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

  it('logs a refusal with ids and outcome only', async () => {
    fake.addPage(PAGE, [emptied.before]);
    await actions.safe_update_page({ pageId: PAGE, storage: emptied.after, baseVersion: 1 }, caller);
    expect(allLogs()).toContain('"refused"');
    expect(allLogs()).not.toContain('Escalation');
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
    expect(out).toEqual({ edits: [], proposals: [], more: true });
    expect(fake.client.viewPage).toHaveBeenCalledTimes(1);
  });

  it('leaves a page out when its view check fails, rather than failing the list', async () => {
    await store.put(incident({ version: 3 }));
    fake.client.viewPage.mockRejectedValueOnce(new ConfluenceError('boom', 500));
    expect(await actions.list_flagged_edits({})).toEqual({ edits: [], proposals: [] });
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

  it('refuses a section edit that removes most of the page, and stores it as a proposal once confirmed', async () => {
    fake.addPage(PAGE, [runbook]);
    const edit = { pageId: PAGE, baseVersion: 1, heading: 'Payments incident runbook', storage: '<p>Moved to the new runbook.</p>' };
    const refused = await actions.edit_section(edit, caller);
    expect(refused).toMatchObject({ status: 'refused', level: expect.stringMatching(/flag|wipe/) });
    expect((refused as { hint: string }).hint).toMatch(/edit-section again with confirm_destructive: true/);
    expect(fake.client.updatePage).not.toHaveBeenCalled();

    const out = await actions.edit_section({ ...edit, confirm_destructive: true, reason: 'Replaced by the new runbook' }, caller);
    // It leaves a short note in place of the page: an agent's change is never lowered, so it counts as a wipe.
    expect(out).toMatchObject({ status: 'proposed' });
    expect(fake.client.updatePage).not.toHaveBeenCalled();
    expect((await store.proposalsForPage(PAGE)).map((p) => [p.status, p.reason, p.report.level])).toEqual([
      ['proposed', 'Replaced by the new runbook', 'wipe'],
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

    it('stores it as a proposal once confirmed with a reason, and tells the person who ran the agent', async () => {
      fake.addPage(PAGE, [page]);
      const out = await actions.edit_section(
        { pageId: PAGE, baseVersion: 1, heading: 'Deploy', storage: '<p>Run the new deploy.</p>', confirm_destructive: true, reason: 'Old steps' },
        caller,
      );
      expect(out).toMatchObject({ status: 'proposed' });
      expect(fake.client.updatePage).not.toHaveBeenCalled();
      const [p] = await store.proposalsForPage(PAGE);
      expect(p).toMatchObject({ status: 'proposed', reason: 'Old steps', report: { level: 'flag' } });
      expect(fake.client.createFooterComment).toHaveBeenCalledTimes(1);
      expect(String(fake.client.createFooterComment.mock.calls[0][1])).toMatch(/An AI agent working for .+ proposes a change/);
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
