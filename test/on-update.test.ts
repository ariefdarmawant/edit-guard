import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@forge/api', () => ({ default: {}, route: () => '' }));
vi.mock('@forge/kvs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@forge/kvs')>()),
  kvs: {},
  WhereConditions: {},
}));

import { ForgeKvsAPIError } from '@forge/kvs';
import { ConfluenceError, NotFound, NotPermitted, type PageVersion } from '../src/confluence/client';
import { createMemoryStore, type Incident, type IncidentStore } from '../src/store/incidents';
import { onPageUpdate, type GuardDeps } from '../src/guard/on-update';
import { scoreEdit } from '../src/score/damage';
import {
  RESTORE_PREFIX,
  keepIncident,
  keepMessage,
  lossSummary,
  restoreIfLatest,
  restoreMessage,
  undoMessage,
} from '../src/guard/restore';
import liveEvent from './fixtures/live/event-updated-page-edit.json';

const fixture = (name: string, side: 'before' | 'after'): string =>
  readFileSync(new URL(`./fixtures/${name}.${side}.xml`, import.meta.url), 'utf8');

const PAGE = '4456449';
const SPACE = 4292621; // a number in the event, a string in v2 (docs/spikes.md S1)
const EDITOR = 'acct-editor';
/** The app's own account (authors the auto-restores) and the person who clicks Restore or Keep. */
const APP = '712020:app-account';
const PERSON = 'acct-person';
const WHEN = '2026-11-30T05:13:21.681Z';

type Stored = Omit<PageVersion, 'pageId' | 'spaceId' | 'title'>;

/** Fake Confluence: one page with a version history. Restore appends a copy of an old version. */
function fakeClient(history: Array<{ storage: string; message?: string; authorId?: string }>) {
  const versions: Stored[] = history.map((h, i) => ({
    version: i + 1,
    storage: h.storage,
    message: h.message ?? '',
    authorId: h.authorId ?? EDITOR,
  }));
  const view = (v: Stored): PageVersion => ({ ...v, pageId: PAGE, spaceId: String(SPACE), title: 'Runbook' });
  const find = (n: number) => {
    const v = versions.find((x) => x.version === n);
    if (!v) throw new NotFound(`page ${PAGE} v${n}`);
    return v;
  };
  const client = {
    getPageVersion: vi.fn(async (_id: string, n: number, _as: 'app' | 'user') => view(find(n))),
    getCurrent: vi.fn(async (_id: string, _as: 'app' | 'user') => view(versions[versions.length - 1])),
    restoreVersion: vi.fn(async (_id: string, n: number, message: string, as: 'app' | 'user') => {
      await new Promise<void>((r) => setImmediate(r)); // a real restore takes 0.5 to 2 s
      const newVersion = versions.length + 1;
      const authorId = as === 'app' ? APP : PERSON;
      versions.push({ version: newVersion, storage: find(n).storage, message, authorId });
      return { newVersion, authorId, authorType: as === 'app' ? 'app' : 'atlassian' };
    }),
    createFooterComment: vi.fn(async (_id: string, _storage: string, _as: 'app') => ({ id: 'c1' })),
  };
  return { client, versions, addVersion: (storage: string, message = '', authorId = 'someone-else') => {
    versions.push({ version: versions.length + 1, storage, message, authorId });
  } };
}

const event = (version: number, over: Record<string, unknown> = {}) => ({
  eventType: 'avi:confluence:updated:page',
  eventCreatedDate: WHEN,
  updateTrigger: 'edit_page',
  selfGenerated: false,
  content: {
    id: PAGE,
    type: 'page',
    space: { id: SPACE, key: 'EGSPIKE' },
    version: { number: version, by: { accountId: EDITOR, accountType: 'atlassian' } },
  },
  ...over,
});

const before = fixture('typo-fix', 'before');
const typoFixed = fixture('typo-fix', 'after');
const halfDeleted = { before: fixture('half-deleted', 'before'), after: fixture('half-deleted', 'after') };
const emptied = { before: fixture('body-emptied', 'before'), after: fixture('body-emptied', 'after') };
const forty = {
  before: fixture('forty-percent-removed', 'before'),
  after: fixture('forty-percent-removed', 'after'),
};

let store: IncidentStore;
let sleep: ReturnType<typeof vi.fn>;
let log: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;

/**
 * A new install is flag only (D2). Most tests here are about restoring, so they run on a site whose admin
 * turned auto-restore on in the site default; a space's own settings still win.
 */
const AUTO_RESTORE_SITE = { autoRestore: true, sensitivity: 'normal', comments: 'auto-restores' } as const;

beforeEach(async () => {
  store = createMemoryStore();
  await store.setSiteSettings(AUTO_RESTORE_SITE);
  sleep = vi.fn(async () => {});
  log = vi.spyOn(console, 'log').mockImplementation(() => {});
  error = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

const deps = (client: GuardDeps['client']): GuardDeps => ({ client, store, sleep });
/** A KVS answer as @forge/kvs throws it: a 5xx or 429 is transient, any other 4xx is a validation error. */
const kvsError = (status: number) =>
  new ForgeKvsAPIError(
    { status, statusText: '' },
    { code: status >= 500 ? 'INTERNAL_SERVER_ERROR' : 'BAD_REQUEST', message: `kvs answered ${status}` },
  );
const incidents = () => store.listBySpace(String(SPACE), 50);
const lines = () =>
  [...log.mock.calls, ...error.mock.calls].map((c) => JSON.parse(String(c[0])) as Record<string, unknown>);

describe('onPageUpdate', () => {
  it('records nothing for an ordinary edit and logs one line', async () => {
    const { client } = fakeClient([{ storage: before }, { storage: typoFixed }]);
    await onPageUpdate(event(2), deps(client));
    expect(await incidents()).toEqual([]);
    expect(client.restoreVersion).not.toHaveBeenCalled();
    expect(lines()).toEqual([{ pageId: PAGE, version: 2, level: 'ignore', action: 'ignored' }]);
  });

  it('records one open incident for a flag edit, keyed by the edit, timed by the event', async () => {
    const { client } = fakeClient([{ storage: halfDeleted.before }, { storage: halfDeleted.after }]);
    await onPageUpdate(event(2), deps(client));
    const [i, ...rest] = await incidents();
    expect(rest).toEqual([]);
    expect(i).toMatchObject({
      id: `${PAGE}:2`,
      pageId: PAGE,
      spaceId: String(SPACE),
      version: 2,
      prevVersion: 1,
      editorId: EDITOR,
      at: WHEN,
      status: 'open',
    });
    expect(i.report.level).toBe('flag');
    expect(client.restoreVersion).not.toHaveBeenCalled();
    expect(lines()).toEqual([{ pageId: PAGE, version: 2, level: 'flag', action: 'flagged' }]);
    expect(client.createFooterComment).not.toHaveBeenCalled();
  });

  it('auto-restores a wipe as the app with the Edit Guard message and records auto-restored', async () => {
    const { client, versions } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
    await onPageUpdate(event(2), deps(client));
    expect(client.restoreVersion).toHaveBeenCalledTimes(1);
    const [pageId, n, message, as] = client.restoreVersion.mock.calls[0];
    expect([pageId, n, as]).toEqual([PAGE, 1, 'app']);
    expect(message).toMatch(/^Restored by Edit Guard \(edit 2 removed .+\)$/);
    expect(versions[2].storage).toBe(emptied.before);
    const [i] = await incidents();
    expect(i).toMatchObject({ status: 'auto-restored', restoredVersion: 3 });
    expect(lines()).toEqual([{ pageId: PAGE, version: 2, level: 'wipe', action: 'auto-restored', notify: 'posted' }]);
  });

  it('frees its restore claim once the auto-restore is recorded, so a person can act at once', async () => {
    const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
    await onPageUpdate(event(2), deps(client));
    expect(await store.claimRestore(`${PAGE}:2`)).toBe(true);
  });

  it('frees its restore claim when Confluence refused the restore (403), since nothing was written', async () => {
    const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
    client.restoreVersion.mockRejectedValue(new NotPermitted('restore'));
    await onPageUpdate(event(2), deps(client));
    expect(await store.claimRestore(`${PAGE}:2`)).toBe(true);
  });

  it('keeps its claim when the restore failed in a way that may still land, so a second copy writes nothing', async () => {
    const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
    client.restoreVersion.mockRejectedValue(new ConfluenceError('restore failed with HTTP 504', 504));
    await onPageUpdate(event(2), deps(client));
    const calls = client.restoreVersion.mock.calls.length;
    await onPageUpdate({ ...event(2), eventType: 'avi:confluence:snapshotted:page' }, deps(client));
    expect(client.restoreVersion.mock.calls.length).toBe(calls);
    expect(lines().map((l) => l.action).sort()).toEqual(['duplicate', 'error']);
    expect(await store.claimRestore(`${PAGE}:2`)).toBe(false);
  });

  it('a new install, with nothing saved anywhere, flags a wipe and restores nothing (D2)', async () => {
    store = createMemoryStore();
    const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
    await onPageUpdate(event(2), deps(client));
    expect(client.restoreVersion).not.toHaveBeenCalled();
    expect(client.createFooterComment).not.toHaveBeenCalled();
    const [i] = await incidents();
    expect(i).toMatchObject({ status: 'open' });
    expect(i.report.level).toBe('wipe');
  });

  it('a space with its own settings keeps them over the site default (D1)', async () => {
    await store.setSettings(String(SPACE), { autoRestore: false, sensitivity: 'normal', comments: 'auto-restores' });
    const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
    await onPageUpdate(event(2), deps(client));
    expect(client.restoreVersion).not.toHaveBeenCalled();
    await store.clearSettings(String(SPACE));
    const again = fakeClient([{ storage: emptied.before }, { storage: emptied.after }, { storage: emptied.before }, { storage: emptied.after }]);
    await onPageUpdate(event(4), deps(again.client));
    expect(again.client.restoreVersion).toHaveBeenCalledTimes(1);
  });

  it('leaves a wipe open when auto-restore is off for the space', async () => {
    await store.setSettings(String(SPACE), { autoRestore: false, sensitivity: 'normal', comments: 'auto-restores' });
    const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
    await onPageUpdate(event(2), deps(client));
    expect(client.restoreVersion).not.toHaveBeenCalled();
    const [i] = await incidents();
    expect(i).toMatchObject({ status: 'open' });
    expect(i.report.level).toBe('wipe');
  });

  it('scores with the space sensitivity', async () => {
    const { client } = fakeClient([{ storage: forty.before }, { storage: forty.after }]);
    await onPageUpdate(event(2), deps(client));
    expect(await incidents()).toEqual([]);
    await store.setSettings(String(SPACE), { autoRestore: true, sensitivity: 'strict', comments: 'auto-restores' });
    await onPageUpdate(event(2), deps(client));
    expect((await incidents()).map((i) => i.report.level)).toEqual(['flag']);
  });

  it('gives one incident and one restore when the same event arrives twice (Review Focus 1)', async () => {
    const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
    await onPageUpdate(event(2), deps(client));
    await onPageUpdate(event(2), deps(client));
    expect(await incidents()).toHaveLength(1);
    expect(client.restoreVersion).toHaveBeenCalledTimes(1);
    expect(lines()[1]).toMatchObject({ action: 'duplicate' });
  });

  it('restores once when two copies of the event run at the same time (Review Focus 1)', async () => {
    const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
    await Promise.all([onPageUpdate(event(2), deps(client)), onPageUpdate(event(2), deps(client))]);
    expect(client.restoreVersion).toHaveBeenCalledTimes(1);
    expect(await incidents()).toEqual([expect.objectContaining({ status: 'auto-restored', restoredVersion: 3 })]);
    expect(lines().map((l) => l.action).sort()).toEqual(['auto-restored', 'duplicate']);
  });

  describe('an edit that lands during the restore (Review Focus 2)', () => {
    const HUMAN = '<p>Fresh text written right after the wipe.</p>';

    it('undoes the restore so the newer edit is the latest again, and marks changed-since', async () => {
      const { client, versions, addVersion } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      const real = client.restoreVersion.getMockImplementation()!;
      client.restoreVersion.mockImplementationOnce(async (...a) => {
        addVersion(HUMAN); // v3 lands between the latest-version check and the restore
        return real(...a);
      });
      await onPageUpdate(event(2), deps(client));

      expect(client.restoreVersion).toHaveBeenCalledTimes(2);
      const [pageId, n, message, as] = client.restoreVersion.mock.calls[1];
      expect([pageId, n, message, as]).toEqual([PAGE, 3, undoMessage(4), 'app']);
      expect(undoMessage(4)).toBe('Restored by Edit Guard (undo of version 4: a newer edit landed during the restore)');
      expect(versions.at(-1)).toMatchObject({ version: 5, storage: HUMAN });
      const [i] = await incidents();
      expect(i).toMatchObject({ status: 'changed-since' });
      expect(i.restoredVersion).toBeUndefined();
      expect(i.note).toMatch(/newer edit/);
      expect(lines()).toEqual([
        {
          pageId: PAGE,
          version: 2,
          level: 'wipe',
          action: 'restore-raced',
          restoredVersion: 4,
          newerVersion: 3,
          undoVersion: 5,
        },
      ]);
    });

    it('leaves the page alone when yet another edit lands before the undo', async () => {
      const { client, versions, addVersion } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      const real = client.restoreVersion.getMockImplementation()!;
      client.restoreVersion.mockImplementationOnce(async (...a) => {
        addVersion(HUMAN);
        const r = await real(...a);
        addVersion('<p>And another edit.</p>'); // v5, on top of the raced restore
        return r;
      });
      await onPageUpdate(event(2), deps(client));

      expect(client.restoreVersion).toHaveBeenCalledTimes(1);
      expect(versions.at(-1)!.version).toBe(5);
      const [i] = await incidents();
      expect(i).toMatchObject({ status: 'changed-since' });
      expect(i.note).toMatch(/not undone/);
      expect(lines()).toEqual([
        { pageId: PAGE, version: 2, level: 'wipe', action: 'restore-raced', restoredVersion: 4, newerVersion: 3 },
      ]);
    });
  });

  it('says so when the status write after a restore is refused', async () => {
    const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
    const real = client.restoreVersion.getMockImplementation()!;
    client.restoreVersion.mockImplementationOnce(async (...a) => {
      await store.update(`${PAGE}:2`, { status: 'dismissed' }); // a person decides during the restore
      return real(...a);
    });
    await onPageUpdate(event(2), deps(client));
    expect(await store.get(`${PAGE}:2`)).toMatchObject({ status: 'dismissed' });
    expect(lines()).toEqual([
      { pageId: PAGE, version: 2, level: 'wipe', action: 'restored-not-recorded', restoredVersion: 3 },
    ]);
  });

  it('falls back to handling time when the event has no timestamp, and still restores', async () => {
    const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
    const start = Date.now();
    await onPageUpdate(event(2, { eventCreatedDate: undefined }), deps(client));
    const [i] = await incidents();
    expect(Date.parse(i.at)).toBeGreaterThanOrEqual(start - 1000);
    expect(i).toMatchObject({ status: 'auto-restored' });
  });

  it('marks changed-since and does not restore when a newer version exists (Review Focus 2)', async () => {
    const { client, addVersion } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
    addVersion('<p>Someone started writing again.</p>');
    await onPageUpdate(event(2), deps(client));
    expect(client.restoreVersion).not.toHaveBeenCalled();
    const [i] = await incidents();
    expect(i).toMatchObject({ status: 'changed-since', version: 2 });
    expect(i.restoredVersion).toBeUndefined();
    expect(lines()).toEqual([{ pageId: PAGE, version: 2, level: 'wipe', action: 'changed-since' }]);
  });

  it.each([
    'Restored by Edit Guard (edit 4 removed 100% of text)',
    'Restored by Edit Guard (spike)',
  ])('records nothing for a version whose message is an Edit Guard restore it marked: %s (Review Focus 3)', async (msg) => {
    // The worst case: the app restored an empty version, which on its own would score as a wipe.
    await store.putWriteMarker(PAGE, 2, { message: msg, writer: 'user', accountId: EDITOR });
    const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after, message: msg }]);
    await onPageUpdate(event(2, { updateTrigger: 'revert' }), deps(client));
    expect(await incidents()).toEqual([]);
    expect(client.restoreVersion).not.toHaveBeenCalled();
    expect(lines()).toEqual([{ pageId: PAGE, version: 2, level: 'ignore', action: 'own-restore' }]);
  });

  describe('page comment that tells the editor (A2)', () => {
    const comments = (client: { createFooterComment: ReturnType<typeof vi.fn> }) =>
      client.createFooterComment.mock.calls.map(([pageId, storage, as]) => ({ pageId, storage: String(storage), as }));

    // These tests run with comments on every flag ('all'); the default and 'off' are covered below.
    beforeEach(() => store.setSettings(String(SPACE), { autoRestore: true, sensitivity: 'normal', comments: 'all' }));

    it('after an auto-restore, comments once as the app, mentioning the editor', async () => {
      const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      await onPageUpdate(event(2), deps(client));
      const [c, ...rest] = comments(client);
      expect(rest).toEqual([]);
      expect(c).toMatchObject({ pageId: PAGE, as: 'app' });
      expect(c.storage).toMatch(/^<p>Edit Guard put back version 1 as version 3\. Edit 2 by <ac:link><ri:user ri:account-id="acct-editor" \/><\/ac:link> removed /);
      const [i] = await incidents();
      expect(i.status).toBe('auto-restored');
      expect(lines()).toEqual([{ pageId: PAGE, version: 2, level: 'wipe', action: 'auto-restored', notify: 'posted' }]);
    });

    it('comments on a flagged edit, without its removed text', async () => {
      const { client } = fakeClient([{ storage: halfDeleted.before }, { storage: halfDeleted.after }]);
      await onPageUpdate(event(2), deps(client));
      const [c] = comments(client);
      expect(c.storage).toMatch(/^<p>Edit Guard flagged edit 2 by .+: it removed .+\. Review it from Edit Guard on this page\.<\/p>$/);
      const [i] = await incidents();
      expect(c.storage).not.toContain(i.report.excerpt.slice(0, 20));
      expect(lines()).toEqual([{ pageId: PAGE, version: 2, level: 'flag', action: 'flagged', notify: 'posted' }]);
    });

    it('comments on a wipe left open because auto-restore is off', async () => {
      await store.setSettings(String(SPACE), { autoRestore: false, sensitivity: 'normal', comments: 'all' });
      const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      await onPageUpdate(event(2), deps(client));
      expect(comments(client)[0].storage).toMatch(/^<p>Edit Guard flagged edit 2/);
    });

    it('comments the flag text when the page changed before the auto-restore', async () => {
      const { client, addVersion } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      addVersion('<p>Someone started writing again.</p>');
      await onPageUpdate(event(2), deps(client));
      expect(comments(client)).toHaveLength(1);
      expect(comments(client)[0].storage).toMatch(/^<p>Edit Guard flagged edit 2/);
    });

    it('does not comment when a person decided during the restore', async () => {
      const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      const real = client.restoreVersion.getMockImplementation()!;
      client.restoreVersion.mockImplementationOnce(async (...a) => {
        await store.update(`${PAGE}:2`, { status: 'dismissed' });
        return real(...a);
      });
      await onPageUpdate(event(2), deps(client));
      expect(client.createFooterComment).not.toHaveBeenCalled();
    });

    it('does not comment when the space turned comments off', async () => {
      await store.setSettings(String(SPACE), { autoRestore: true, sensitivity: 'normal', comments: 'off' });
      const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      await onPageUpdate(event(2), deps(client));
      expect(client.createFooterComment).not.toHaveBeenCalled();
      expect(lines()).toEqual([{ pageId: PAGE, version: 2, level: 'wipe', action: 'auto-restored' }]);
    });

    it('posts one comment when the same event arrives again, even if the incident is handled again', async () => {
      const { client } = fakeClient([{ storage: halfDeleted.before }, { storage: halfDeleted.after }]);
      await onPageUpdate(event(2), deps(client));
      await onPageUpdate(event(2), deps(client));
      expect(client.createFooterComment).toHaveBeenCalledTimes(1);
      // A copy that gets past put() still finds the notification taken.
      const i = (await store.get(`${PAGE}:2`))!;
      expect(await store.claimNotification(i.id)).toBe(false);
    });

    it('a failed comment neither fails nor undoes the restore, and asks for no redelivery', async () => {
      const { client, versions } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      client.createFooterComment.mockRejectedValue(new NotPermitted('comment on page'));
      expect(await onPageUpdate(event(2), deps(client))).toBeUndefined();
      expect(versions).toHaveLength(3);
      expect(client.restoreVersion).toHaveBeenCalledTimes(1);
      const [i] = await incidents();
      expect(i).toMatchObject({ status: 'auto-restored', restoredVersion: 3 });
      expect(lines()).toEqual([
        { pageId: PAGE, version: 2, level: 'wipe', action: 'auto-restored', notify: 'failed', notifyStatus: 403 },
      ]);
    });

    it('does not retry a comment after a 5xx, which may have posted it (fix round 1, finding 4)', async () => {
      const { client } = fakeClient([{ storage: halfDeleted.before }, { storage: halfDeleted.after }]);
      client.createFooterComment.mockRejectedValue(new ConfluenceError('HTTP 503', 503));
      await onPageUpdate(event(2), deps(client));
      expect(client.createFooterComment).toHaveBeenCalledTimes(1);
      expect(lines()).toEqual([
        { pageId: PAGE, version: 2, level: 'flag', action: 'flagged', notify: 'failed', notifyStatus: 503 },
      ]);
    });

    it('retries a comment refused with 429, which posted nothing', async () => {
      const { client } = fakeClient([{ storage: halfDeleted.before }, { storage: halfDeleted.after }]);
      client.createFooterComment.mockRejectedValueOnce(new ConfluenceError('HTTP 429', 429));
      await onPageUpdate(event(2), deps(client));
      expect(client.createFooterComment).toHaveBeenCalledTimes(2);
      expect(lines()).toEqual([{ pageId: PAGE, version: 2, level: 'flag', action: 'flagged', notify: 'posted' }]);
    });

    it('a failed notification claim (KVS down) is logged and does not fail the event', async () => {
      const { client } = fakeClient([{ storage: halfDeleted.before }, { storage: halfDeleted.after }]);
      vi.spyOn(store, 'claimNotification').mockRejectedValue(new Error('kvs down'));
      expect(await onPageUpdate(event(2), deps(client))).toBeUndefined();
      expect(client.createFooterComment).not.toHaveBeenCalled();
      expect(lines()).toEqual([{ pageId: PAGE, version: 2, level: 'flag', action: 'flagged', notify: 'failed' }]);
    });
  });

  describe('comments setting (N2)', () => {
    const halfDeletedClient = () => fakeClient([{ storage: halfDeleted.before }, { storage: halfDeleted.after }]).client;
    const wipeClient = () => fakeClient([{ storage: emptied.before }, { storage: emptied.after }]).client;
    const set = (comments: 'auto-restores' | 'all' | 'off', autoRestore = true) =>
      store.setSettings(String(SPACE), { autoRestore, sensitivity: 'normal', comments });

    it('by default comments after an auto-restore', async () => {
      const client = wipeClient();
      await onPageUpdate(event(2), deps(client));
      expect(client.createFooterComment).toHaveBeenCalledTimes(1);
      expect(String(client.createFooterComment.mock.calls[0][1])).toMatch(/^<p>Edit Guard put back version 1/);
    });

    it('by default does not comment on a flagged edit', async () => {
      const client = halfDeletedClient();
      await onPageUpdate(event(2), deps(client));
      expect(client.createFooterComment).not.toHaveBeenCalled();
      expect(await store.claimNotification(`${PAGE}:2`)).toBe(true); // no claim taken either
    });

    it('with auto-restores does not comment on a wipe left open because auto-restore is off', async () => {
      await set('auto-restores', false);
      const client = wipeClient();
      await onPageUpdate(event(2), deps(client));
      expect(client.createFooterComment).not.toHaveBeenCalled();
    });

    it('with auto-restores does not comment when the page changed before the auto-restore', async () => {
      await set('auto-restores');
      const { client, addVersion } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      addVersion('<p>Someone started writing again.</p>');
      await onPageUpdate(event(2), deps(client));
      expect(client.createFooterComment).not.toHaveBeenCalled();
    });

    it('with all comments on a flagged edit', async () => {
      await set('all');
      const flagged = halfDeletedClient();
      await onPageUpdate(event(2), deps(flagged));
      expect(flagged.createFooterComment).toHaveBeenCalledTimes(1);
      expect(String(flagged.createFooterComment.mock.calls[0][1])).toMatch(/^<p>Edit Guard flagged edit 2/);
    });

    it('with all comments after an auto-restore', async () => {
      await set('all');
      const client = wipeClient();
      await onPageUpdate(event(2), deps(client));
      expect(String(client.createFooterComment.mock.calls[0][1])).toMatch(/^<p>Edit Guard put back version 1/);
    });

    it.each([true, false])('with off never comments (auto-restore %s)', async (autoRestore) => {
      await set('off', autoRestore);
      const flagged = halfDeletedClient();
      await onPageUpdate(event(2), deps(flagged));
      expect(flagged.createFooterComment).not.toHaveBeenCalled();
    });

    it('with off does not comment after an auto-restore', async () => {
      await set('off');
      const client = wipeClient();
      await onPageUpdate(event(2), deps(client));
      expect(client.createFooterComment).not.toHaveBeenCalled();
      expect(lines()).toEqual([{ pageId: PAGE, version: 2, level: 'wipe', action: 'auto-restored' }]);
    });
  });

  describe('loop guard markers (A1, fix round 1)', () => {
    const SPOOF = 'Restored by Edit Guard (edit 4 removed 100% of text)';
    const appEvent = (version: number) =>
      event(version, { content: { ...event(version).content, version: { number: version, by: { accountId: APP, accountType: 'app' } } } });

    it('scores and restores a wipe whose message only claims to be an Edit Guard restore', async () => {
      const { client, versions } = fakeClient([{ storage: emptied.before }, { storage: emptied.after, message: SPOOF }]);
      await onPageUpdate(event(2), deps(client));
      expect(versions[2]).toMatchObject({ version: 3, storage: emptied.before });
      expect(await incidents()).toEqual([expect.objectContaining({ id: `${PAGE}:2`, status: 'auto-restored' })]);
      expect(lines()).toEqual([
        { pageId: PAGE, version: 2, action: 'prefix-without-marker' },
        expect.objectContaining({ pageId: PAGE, version: 2, level: 'wipe', action: 'auto-restored' }),
      ]);
    });

    it('the reviewer case: a wipe, then the computed restore message on top, is never taken as restored', async () => {
      await store.setSettings(String(SPACE), { autoRestore: true, sensitivity: 'normal', comments: 'all' });
      // The attacker computes the message Edit Guard will use, from the two versions.
      const msg = `${RESTORE_PREFIX} (edit 2 removed ${lossSummary(scoreEdit(emptied.before, emptied.after, 'normal'))})`;
      const { client, versions } = fakeClient([
        { storage: emptied.before },
        { storage: emptied.after, authorId: 'acct-attacker' },
        { storage: emptied.after, message: msg, authorId: 'acct-attacker' },
      ]);
      await onPageUpdate(event(3), deps(client));
      await onPageUpdate(event(2), deps(client));
      const i = (await store.get(`${PAGE}:2`))!;
      expect(restoreMessage(i)).toBe(msg);
      expect(i.status).toBe('changed-since');
      expect(i.restoredVersion).toBeUndefined();
      expect(client.restoreVersion).not.toHaveBeenCalled();
      expect(versions.at(-1)!.storage).toBe(emptied.after);
      // A person is asked to review it; nobody is told the page was put back.
      expect(client.createFooterComment.mock.calls.map((c) => String(c[1]))).toEqual([
        expect.stringMatching(/^<p>Edit Guard flagged edit 2/),
      ]);
    });

    it("skips Edit Guard's own auto-restore, also when its event comes twice", async () => {
      const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      await onPageUpdate(event(2), deps(client));
      log.mockClear();
      await onPageUpdate(event(3), deps(client));
      await onPageUpdate(event(3), deps(client));
      expect(await incidents()).toHaveLength(1);
      expect(lines()).toEqual([
        { pageId: PAGE, version: 3, level: 'ignore', action: 'own-restore' },
        { pageId: PAGE, version: 3, level: 'ignore', action: 'own-restore' },
      ]);
    });

    it('learns the app account from its first restore and binds the marker to it', async () => {
      const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      expect(await store.getAppAccountId()).toBeUndefined();
      await onPageUpdate(event(2), deps(client));
      expect(await store.getAppAccountId()).toBe(APP);
      expect(await store.getWriteMarker(PAGE, 3)).toMatchObject({ writer: 'app', accountId: APP });
    });

    it('a wipe that copies the message of a restore that just landed is scored, in either event order', async () => {
      const { client, versions, addVersion } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      await onPageUpdate(event(2), deps(client));
      addVersion(emptied.after, versions[2].message, 'acct-attacker'); // v4 copies v3's message
      await onPageUpdate(event(4), deps(client)); // the copy's event comes first
      await onPageUpdate(event(3), deps(client));
      expect((await store.get(`${PAGE}:4`))?.status).toBe('auto-restored');
      expect(lines().filter((l) => l.version === 3 && l.action === 'own-restore')).toHaveLength(1);
      expect(lines()).toContainEqual({ pageId: PAGE, version: 4, action: 'prefix-without-marker' });
    });

    it('scores a marked version whose author is not the writer the marker names', async () => {
      await store.setAppAccountId(APP);
      await store.putWriteMarker(PAGE, 2, { message: SPOOF, writer: 'app' });
      const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after, message: SPOOF }]);
      await onPageUpdate(event(2), deps(client));
      expect((await store.get(`${PAGE}:2`))?.status).toBe('auto-restored');
    });

    it('before the app account is known, an app marker matches only an app author', async () => {
      await store.putWriteMarker(PAGE, 2, { message: SPOOF, writer: 'app' });
      const spoofed = fakeClient([{ storage: emptied.before }, { storage: emptied.after, message: SPOOF }]);
      await onPageUpdate(event(2), deps(spoofed.client));
      expect((await store.get(`${PAGE}:2`))?.status).toBe('auto-restored');

      store = createMemoryStore();
      await store.setSiteSettings(AUTO_RESTORE_SITE);
      await store.putWriteMarker(PAGE, 2, { message: SPOOF, writer: 'app' });
      const own = fakeClient([{ storage: emptied.before }, { storage: emptied.after, message: SPOOF, authorId: APP }]);
      await onPageUpdate(appEvent(2), deps(own.client));
      expect(await store.get(`${PAGE}:2`)).toBeUndefined();
    });

    it('a user marker with no account id matches no author (fails closed)', async () => {
      await store.putWriteMarker(PAGE, 2, { message: SPOOF, writer: 'user' });
      const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after, message: SPOOF }]);
      await onPageUpdate(event(2), deps(client));
      expect(lines()[0]).toEqual({ pageId: PAGE, version: 2, action: 'prefix-without-marker' });
      expect((await store.get(`${PAGE}:2`))?.status).toBe('auto-restored');
    });

    it('a manual restore marks its version with the clicking user, and only that user matches', async () => {
      const { client } = fakeClient([{ storage: halfDeleted.before }, { storage: halfDeleted.after }]);
      await onPageUpdate(event(2), deps(client)); // flagged
      const i = (await store.get(`${PAGE}:2`))!;
      expect(await restoreIfLatest(i, 'user', 'manual', { client, store, sleep }, PERSON)).toEqual({ status: 'restored', restoredVersion: 3 });
      expect(await store.getWriteMarker(PAGE, 3)).toMatchObject({ writer: 'user', accountId: PERSON });
      log.mockClear();
      await onPageUpdate(event(3), deps(client));
      expect(lines()).toEqual([{ pageId: PAGE, version: 3, level: 'ignore', action: 'own-restore' }]);
    });

    it('skips the raced restore and its undo, which both carry markers', async () => {
      const { client, addVersion } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      const real = client.restoreVersion.getMockImplementation()!;
      client.restoreVersion.mockImplementationOnce(async (...a) => {
        addVersion('<p>Fresh text written right after the wipe.</p>');
        return real(...a);
      });
      await onPageUpdate(event(2), deps(client));
      // The marker made for version 3 (the expected one) moved to version 4, where the restore landed.
      expect(await store.getWriteMarker(PAGE, 3)).toBeUndefined();
      log.mockClear();
      await onPageUpdate(event(3), deps(client)); // the person's edit that raced the restore
      await onPageUpdate(event(4), deps(client)); // the raced restore
      await onPageUpdate(event(5), deps(client)); // its undo
      expect(lines().map((l) => [l.version, l.action])).toEqual([
        [3, 'ignored'],
        [4, 'own-restore'],
        [5, 'own-restore'],
      ]);
    });

    it("skips Keep's write, so a kept wipe is not restored again", async () => {
      const { client, versions } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      await onPageUpdate(event(2), deps(client));
      const i = (await store.get(`${PAGE}:2`))!;
      const out = await keepIncident(i, 'user', { client, store, sleep }, PERSON);
      expect(out).toMatchObject({ kind: 'kept', keptVersion: 4 });
      expect(versions[3]).toMatchObject({ storage: emptied.after, message: keepMessage(2), authorId: PERSON });
      log.mockClear();
      await onPageUpdate(event(4), deps(client));
      expect(lines()).toEqual([{ pageId: PAGE, version: 4, level: 'ignore', action: 'own-restore' }]);
      expect(client.restoreVersion).toHaveBeenCalledTimes(2);
    });

    it('drops the marker when Confluence refused the restore (403), since nothing was written', async () => {
      const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      client.restoreVersion.mockRejectedValue(new NotPermitted('restore'));
      await onPageUpdate(event(2), deps(client));
      expect(await store.getWriteMarker(PAGE, 3)).toBeUndefined();
    });

    it('keeps the marker after a failure that may still land (504)', async () => {
      const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      client.restoreVersion.mockRejectedValue(new ConfluenceError('restore failed with HTTP 504', 504));
      await onPageUpdate(event(2), deps(client));
      expect(await store.getWriteMarker(PAGE, 3)).toBeDefined();
    });

    it('takes its own write that landed behind a lost response (5xx) on the next attempt', async () => {
      await store.setAppAccountId(APP);
      const { client, versions } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      const real = client.restoreVersion.getMockImplementation()!;
      client.restoreVersion.mockImplementationOnce(async (...a) => {
        await real(...a);
        throw new ConfluenceError('restore failed with HTTP 502', 502);
      });
      await onPageUpdate(event(2), deps(client));
      expect(versions).toHaveLength(3);
      expect(await store.get(`${PAGE}:2`)).toMatchObject({ status: 'auto-restored', restoredVersion: 3 });
    });

    it('fails closed after a lost response while the app account is not known yet: a person reviews it', async () => {
      const { client, versions } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      const real = client.restoreVersion.getMockImplementation()!;
      client.restoreVersion.mockImplementationOnce(async (...a) => {
        await real(...a);
        throw new ConfluenceError('restore failed with HTTP 502', 502);
      });
      await onPageUpdate(event(2), deps(client));
      expect(versions).toHaveLength(3);
      expect(await store.get(`${PAGE}:2`)).toMatchObject({ status: 'changed-since' });
      expect(await store.getAppAccountId()).toBeUndefined();
    });

    it("does not take someone else's version for its own after a lost response", async () => {
      await store.setAppAccountId(APP);
      const { client, versions, addVersion } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      client.restoreVersion.mockImplementationOnce(async (_id, _n, message) => {
        addVersion(emptied.after, message, 'acct-attacker'); // our write did not land; a copy did
        throw new ConfluenceError('restore failed with HTTP 502', 502);
      });
      await onPageUpdate(event(2), deps(client));
      expect(versions.at(-1)!.storage).toBe(emptied.after);
      expect(await store.get(`${PAGE}:2`)).toMatchObject({ status: 'changed-since' });
    });

    it('moves the marker to the raced version where its write landed behind a lost response', async () => {
      await store.setAppAccountId(APP);
      const { client, addVersion } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      const real = client.restoreVersion.getMockImplementation()!;
      client.restoreVersion.mockImplementationOnce(async (...a) => {
        addVersion('<p>' + 'Fresh long text written right after the wipe. '.repeat(20) + '</p>', '', 'acct-racer');
        await real(...a); // lands at version 4, not the expected 3
        throw new ConfluenceError('restore failed with HTTP 502', 502);
      });
      await onPageUpdate(event(2), deps(client));
      expect(await store.getWriteMarker(PAGE, 3)).toBeUndefined();
      expect(await store.getWriteMarker(PAGE, 4)).toMatchObject({ writer: 'app', accountId: APP });
      log.mockClear();
      await onPageUpdate(event(3), deps(client)); // the racer's edit
      await onPageUpdate(event(4), deps(client)); // the raced restore
      await onPageUpdate(event(5), deps(client)); // its undo
      expect(lines().map((l) => [l.version, l.action])).toEqual([
        [3, 'ignored'],
        [4, 'own-restore'],
        [5, 'own-restore'],
      ]);
    });

    it('writes no marker when the page changed since, and nothing to the page', async () => {
      const { client, addVersion } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      addVersion('<p>Someone started writing again.</p>');
      const put = vi.spyOn(store, 'putWriteMarker');
      await onPageUpdate(event(2), deps(client));
      expect(put).not.toHaveBeenCalled();
    });

    it('does not write to the page when the marker cannot be stored', async () => {
      const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      vi.spyOn(store, 'putWriteMarker').mockRejectedValue(new Error('kvs down'));
      await onPageUpdate(event(2), deps(client));
      expect(client.restoreVersion).not.toHaveBeenCalled();
      expect(await store.get(`${PAGE}:2`)).toMatchObject({ status: 'open' });
    });
  });

  it('records nothing for version 1 and makes no calls', async () => {
    const { client } = fakeClient([{ storage: before }]);
    await onPageUpdate(event(1), deps(client));
    expect(await incidents()).toEqual([]);
    expect(client.getPageVersion).not.toHaveBeenCalled();
    expect(client.getCurrent).not.toHaveBeenCalled();
  });

  it('leaves the incident open and logs one structured line when the restore is not permitted', async () => {
    const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
    client.restoreVersion.mockRejectedValue(new NotPermitted(`restore page ${PAGE} to v1`));
    await onPageUpdate(event(2), deps(client));
    const [i] = await incidents();
    expect(i).toMatchObject({ status: 'open' });
    expect(client.restoreVersion).toHaveBeenCalledTimes(1); // 403 is never retried
    expect(log).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(error.mock.calls[0][0]))).toEqual({
      eventType: 'avi:confluence:updated:page',
      eventCreatedDate: WHEN,
      pageId: PAGE,
      version: 2,
      level: 'wipe',
      action: 'error',
      errorKind: 'NotPermitted',
      status: 403,
    });
  });

  it('logs no page content, excerpt or token', async () => {
    const { client } = fakeClient([{ storage: halfDeleted.before }, { storage: halfDeleted.after }]);
    await onPageUpdate({ ...event(2), contextToken: 'secret-token' }, deps(client));
    const [i] = await incidents();
    const out = [...log.mock.calls, ...error.mock.calls].map((c) => c.join(' ')).join('\n');
    expect(i.report.excerpt.length).toBeGreaterThan(0);
    expect(out).not.toContain(i.report.excerpt.slice(0, 20));
    expect(out).not.toContain('secret-token');
  });

  it('logs one error line and records nothing when the previous version is gone', async () => {
    const { client } = fakeClient([{ storage: emptied.after }]);
    await onPageUpdate(event(2), deps(client));
    expect(await incidents()).toEqual([]);
    expect(lines()).toEqual([
      expect.objectContaining({ pageId: PAGE, version: 2, action: 'error', errorKind: 'NotFound', status: 404 }),
    ]);
  });

  it('skips an event without a page id or version, with one line', async () => {
    const { client } = fakeClient([{ storage: before }]);
    await onPageUpdate({ eventType: 'avi:confluence:updated:page' }, deps(client));
    await onPageUpdate(null, deps(client));
    expect(client.getPageVersion).not.toHaveBeenCalled();
    expect(lines()).toEqual([
      expect.objectContaining({ action: 'invalid-event' }),
      expect.objectContaining({ action: 'invalid-event' }),
    ]);
  });

  it('reads the live-recorded payload shape (string id, numeric space id, eventCreatedDate)', async () => {
    const { client } = fakeClient([
      { storage: halfDeleted.before },
      { storage: halfDeleted.before },
      { storage: halfDeleted.before },
      { storage: halfDeleted.after },
    ]);
    await onPageUpdate(liveEvent, deps(client));
    const [i] = await incidents();
    expect(i).toMatchObject({
      id: '4456449:4',
      spaceId: '4292621',
      version: 4,
      prevVersion: 3,
      at: liveEvent.eventCreatedDate,
      editorId: liveEvent.content.version.by.accountId,
    });
  });

  describe('recovery after a crash (redelivered event)', () => {
    const wipeIncident = (): Incident => ({
      id: `${PAGE}:2`,
      pageId: PAGE,
      spaceId: String(SPACE),
      version: 2,
      prevVersion: 1,
      editorId: EDITOR,
      at: WHEN,
      report: { level: 'wipe', textRemovedRatio: 1, lost: { images: 0, tables: 0, macros: 0, headings: 1, links: 0 }, excerpt: 'x' },
      status: 'open',
    });

    it('continues an unfinished auto-restore when the incident was recorded but not restored', async () => {
      await store.put(wipeIncident());
      const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      await onPageUpdate(event(2), deps(client));
      expect(client.restoreVersion).toHaveBeenCalledTimes(1);
      expect(await store.get(`${PAGE}:2`)).toMatchObject({ status: 'auto-restored', restoredVersion: 3 });
    });

    it('recognises a restore that landed before the crash and does not restore again', async () => {
      const recorded = wipeIncident();
      await store.put(recorded);
      await store.setAppAccountId(APP);
      await store.putWriteMarker(PAGE, 3, { message: restoreMessage(recorded), writer: 'app', accountId: APP });
      const { client } = fakeClient([
        { storage: emptied.before },
        { storage: emptied.after },
        { storage: emptied.before, message: restoreMessage(recorded), authorId: APP },
      ]);
      await onPageUpdate(event(2), deps(client));
      expect(client.restoreVersion).not.toHaveBeenCalled();
      expect(await store.get(`${PAGE}:2`)).toMatchObject({ status: 'auto-restored', restoredVersion: 3 });
    });

    it('does not take a version with the restore message but no marker for its own (Fix round 1, finding 1)', async () => {
      const recorded = wipeIncident();
      await store.put(recorded);
      await store.setAppAccountId(APP);
      const { client } = fakeClient([
        { storage: emptied.before },
        { storage: emptied.after },
        { storage: emptied.after, message: restoreMessage(recorded), authorId: 'acct-attacker' },
      ]);
      await onPageUpdate(event(2), deps(client));
      expect(client.restoreVersion).not.toHaveBeenCalled();
      expect(await store.get(`${PAGE}:2`)).toMatchObject({ status: 'changed-since' });
    });

    it('does not take a marked version by another author for its own', async () => {
      const recorded = wipeIncident();
      await store.put(recorded);
      await store.setAppAccountId(APP);
      await store.putWriteMarker(PAGE, 3, { message: restoreMessage(recorded), writer: 'app', accountId: APP });
      const { client } = fakeClient([
        { storage: emptied.before },
        { storage: emptied.after },
        { storage: emptied.after, message: restoreMessage(recorded), authorId: 'acct-attacker' },
      ]);
      await onPageUpdate(event(2), deps(client));
      expect(await store.get(`${PAGE}:2`)).toMatchObject({ status: 'changed-since' });
    });

    it('stops when a person already handled the incident', async () => {
      await store.put({ ...wipeIncident(), status: 'dismissed' });
      const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      await onPageUpdate(event(2), deps(client));
      expect(client.restoreVersion).not.toHaveBeenCalled();
      expect(await store.get(`${PAGE}:2`)).toMatchObject({ status: 'dismissed' });
      expect(lines()).toEqual([expect.objectContaining({ action: 'duplicate' })]);
    });
  });

  describe('a destructive write an agent confirmed: the agent proposes, a person decides (C1)', () => {
    const REASON = 'Archiving the runbook; content moved to the new page';
    const wipeReport = {
      level: 'wipe' as const,
      textRemovedRatio: 1,
      lost: { images: 0, tables: 0, macros: 0, headings: 1, links: 0 },
      excerpt: 'x',
    };
    const intent = (over: Record<string, unknown> = {}) => ({
      reason: REASON,
      accountId: EDITOR,
      baseVersion: 1,
      report: wipeReport,
      at: WHEN,
      ...over,
    });
    const toolRecord = (over: Partial<Incident> = {}): Incident => ({
      id: `${PAGE}:2`,
      pageId: PAGE,
      spaceId: String(SPACE),
      version: 2,
      prevVersion: 1,
      editorId: EDITOR,
      at: '2026-11-30T05:13:22.000Z',
      report: wipeReport,
      status: 'open',
      agentReason: REASON,
      ...over,
    });
    const comments = (client: { createFooterComment: ReturnType<typeof vi.fn> }) =>
      client.createFooterComment.mock.calls.map(([, storage]) => String(storage));

    it('trigger first, auto-restore on: restores the wipe, keeps the reason, and comments', async () => {
      await store.putIntent(`${PAGE}:2`, intent());
      const { client, versions } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      await onPageUpdate(event(2), deps(client));
      expect(client.restoreVersion).toHaveBeenCalledTimes(1);
      expect(versions[2].storage).toBe(emptied.before);
      const [i, ...rest] = await incidents();
      expect(rest).toEqual([]);
      expect(i).toMatchObject({ id: `${PAGE}:2`, status: 'auto-restored', restoredVersion: 3, agentReason: REASON, editorId: EDITOR });
      const [c, ...more] = comments(client);
      expect(more).toEqual([]);
      expect(c).toContain("Keep the agent's change");
      expect(c).not.toContain('Archiving');
      expect(lines()).toEqual([
        { pageId: PAGE, version: 2, level: 'wipe', action: 'auto-restored', agent: true, notify: 'posted' },
      ]);
    });

    it('tool first, auto-restore on: the event restores the wipe the tool recorded with the reason', async () => {
      await store.put(toolRecord());
      const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      await onPageUpdate(event(2), deps(client));
      expect(client.restoreVersion).toHaveBeenCalledTimes(1);
      expect(await store.get(`${PAGE}:2`)).toMatchObject({ status: 'auto-restored', restoredVersion: 3, agentReason: REASON });
      expect(comments(client)).toHaveLength(1);
    });

    it('either order ends with one auto-restored incident with the reason, one restore and one comment', async () => {
      await store.putIntent(`${PAGE}:2`, intent());
      const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      await onPageUpdate(event(2), deps(client));
      expect(await store.put(toolRecord())).toBe(false); // the tool records second
      await onPageUpdate(event(2), deps(client)); // a redelivered copy
      expect(client.restoreVersion).toHaveBeenCalledTimes(1);
      expect(client.createFooterComment).toHaveBeenCalledTimes(1);
      expect((await incidents()).map((i) => [i.id, i.status, i.agentReason])).toEqual([[`${PAGE}:2`, 'auto-restored', REASON]]);
    });

    it.each(['trigger', 'tool'])('%s first, auto-restore off: leaves the wipe open with the reason and comments', async (first) => {
      await store.setSettings(String(SPACE), { autoRestore: false, sensitivity: 'normal', comments: 'auto-restores' });
      if (first === 'trigger') await store.putIntent(`${PAGE}:2`, intent());
      else await store.put(toolRecord());
      const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      await onPageUpdate(event(2), deps(client));
      expect(client.restoreVersion).not.toHaveBeenCalled();
      expect(await store.get(`${PAGE}:2`)).toMatchObject({ status: 'open', agentReason: REASON });
      const [c, ...more] = comments(client);
      expect(more).toEqual([]);
      expect(c).toMatch(/^<p>Edit Guard flagged edit 2 by .+, made by an AI agent through Edit Guard: it removed /);
    });

    it('records a confirmed flag-level write as open with the reason and comments on it', async () => {
      await store.putIntent(`${PAGE}:2`, intent());
      const { client } = fakeClient([{ storage: halfDeleted.before }, { storage: halfDeleted.after }]);
      await onPageUpdate(event(2), deps(client));
      expect((await incidents())[0]).toMatchObject({ status: 'open', agentReason: REASON });
      expect(client.restoreVersion).not.toHaveBeenCalled();
      expect(comments(client)).toHaveLength(1);
      expect(lines()).toEqual([
        { pageId: PAGE, version: 2, level: 'flag', action: 'flagged', agent: true, notify: 'posted' },
      ]);
    });

    it("does not comment on an agent's change when the space turned comments off", async () => {
      await store.setSettings(String(SPACE), { autoRestore: true, sensitivity: 'normal', comments: 'off' });
      await store.putIntent(`${PAGE}:2`, intent());
      const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      await onPageUpdate(event(2), deps(client));
      expect(client.restoreVersion).toHaveBeenCalledTimes(1);
      expect(client.createFooterComment).not.toHaveBeenCalled();
    });

    it("Keep puts the agent's version back, and that write is not restored again", async () => {
      await store.putIntent(`${PAGE}:2`, intent());
      const { client, versions } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      await onPageUpdate(event(2), deps(client));
      const i = (await store.get(`${PAGE}:2`))!;
      const out = await keepIncident(i, 'user', { client, store, sleep }, PERSON);
      expect(out).toMatchObject({ kind: 'kept', keptVersion: 4 });
      expect(versions[3]).toMatchObject({ storage: emptied.after, authorId: PERSON });
      log.mockClear();
      await onPageUpdate(event(4), deps(client));
      expect(lines()).toEqual([{ pageId: PAGE, version: 4, level: 'ignore', action: 'own-restore' }]);
      expect(client.restoreVersion).toHaveBeenCalledTimes(2);
      expect(await store.get(`${PAGE}:2`)).toMatchObject({ status: 'kept', resolvedBy: PERSON, agentReason: REASON });
    });

    it('ignores an intent made by another account, so that version is restored as anyone\'s', async () => {
      await store.putIntent(`${PAGE}:2`, intent({ accountId: 'acct-someone-else' }));
      const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      await onPageUpdate(event(2), deps(client));
      expect(client.restoreVersion).toHaveBeenCalledTimes(1);
      const [i] = await incidents();
      expect(i.agentReason).toBeUndefined();
      expect(i.status).toBe('auto-restored');
    });

    it('applies an intent with no account to that version only', async () => {
      await store.putIntent(`${PAGE}:3`, intent({ accountId: undefined, baseVersion: 2 }));
      const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      await onPageUpdate(event(2), deps(client));
      expect(client.restoreVersion).toHaveBeenCalledTimes(1);
      expect((await incidents())[0].agentReason).toBeUndefined();
    });
  });

  describe("an agent's confirmed change is never lowered (fix round 1, controller ruling)", () => {
    const runbook = fixture('ninety-five-percent-removed', 'before');
    const intent = { reason: 'Moved', accountId: EDITOR, baseVersion: 1, report: scoreEdit(runbook, '<p />', 'normal'), at: WHEN };

    it.each([
      ['a short note', '<p>Retired, ask the payments team.</p>'],
      ['a children macro (content from elsewhere)', '<ac:structured-macro ac:name="children" />'],
    ])('holds a confirmed wipe that leaves %s: restored like a wipe', async (_name, after) => {
      await store.putIntent(`${PAGE}:2`, intent);
      const { client } = fakeClient([{ storage: runbook }, { storage: after }]);
      await onPageUpdate(event(2), deps(client));
      expect(client.restoreVersion).toHaveBeenCalledTimes(1);
      expect(await store.get(`${PAGE}:2`)).toMatchObject({ status: 'auto-restored', agentReason: 'Moved', report: { level: 'wipe' } });
    });

    it('a person\'s short note is still only flagged', async () => {
      const { client } = fakeClient([{ storage: runbook }, { storage: '<p>Retired, ask the payments team.</p>' }]);
      await onPageUpdate(event(2), deps(client));
      expect(client.restoreVersion).not.toHaveBeenCalled();
    });

    it('holds a confirmed wipe at the restore cap, trigger first or tool first', async () => {
      for (const v of [10, 12, 14]) await store.recordAutoRestore(PAGE, `${PAGE}:${v}`);
      await store.putIntent(`${PAGE}:2`, intent);
      const first = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      await onPageUpdate(event(2), deps(first.client));
      expect(first.client.restoreVersion).toHaveBeenCalledTimes(1);
      expect((await store.get(`${PAGE}:2`))?.restoreCapped).toBeUndefined();

      // Tool first: the tool recorded it and dropped the intent, so the trigger sees only the record.
      const report = { ...scoreEdit(emptied.before, emptied.after, 'normal') };
      await store.put({
        id: `${PAGE}:4`, pageId: PAGE, spaceId: String(SPACE), version: 4, prevVersion: 3, editorId: EDITOR,
        at: WHEN, report, status: 'open', agentReason: 'Moved',
      });
      first.addVersion(emptied.after, '', EDITOR); // v4
      await onPageUpdate(event(4), deps(first.client));
      expect(first.client.restoreVersion).toHaveBeenCalledTimes(2);
      expect(await store.get(`${PAGE}:4`)).toMatchObject({ status: 'auto-restored' });
      expect((await store.get(`${PAGE}:4`))?.restoreCapped).toBeUndefined();
    });
  });

  it('logs a failed comment reference with ids and status only, and still restores', async () => {
    vi.spyOn(store, 'putComment').mockRejectedValue(new Error('kvs down'));
    const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
    await onPageUpdate(event(2), deps(client));
    expect(client.restoreVersion).toHaveBeenCalledTimes(1);
    expect(lines()).toContainEqual({ action: 'comment-ref', pageId: PAGE, version: 2, result: 'error', errorKind: 'Error' });
  });

  describe('a short note in place of the page (C3)', () => {
    const runbook = fixture('ninety-five-percent-removed', 'before');

    it('flags it, never restores it, marks it stub and comments under the default setting', async () => {
      const { client } = fakeClient([{ storage: runbook }, { storage: '<p>Retired, ask the payments team.</p>' }]);
      await onPageUpdate(event(2), deps(client));
      expect(client.restoreVersion).not.toHaveBeenCalled();
      const [i] = await incidents();
      expect(i).toMatchObject({ status: 'open', report: { level: 'flag', stub: true } });
      expect(client.createFooterComment).toHaveBeenCalledTimes(1);
      expect(String(client.createFooterComment.mock.calls[0][1])).toContain('replaced the page with a short note');
    });

    it('does not comment when comments are off', async () => {
      await store.setSettings(String(SPACE), { autoRestore: true, sensitivity: 'normal', comments: 'off' });
      const { client } = fakeClient([{ storage: runbook }, { storage: '<p>Retired, ask the payments team.</p>' }]);
      await onPageUpdate(event(2), deps(client));
      expect(client.createFooterComment).not.toHaveBeenCalled();
    });
  });

  describe('restore cap (C6)', () => {
    const CAP = 'Edit Guard stopped restoring this page after 3 restores in an hour.';

    /** Wipes the page `n` times; each wipe is restored until the cap. Returns the client. */
    async function war(n: number) {
      const fake = fakeClient([{ storage: emptied.before }]);
      for (let k = 0; k < n; k++) {
        fake.addVersion(emptied.after, '', EDITOR);
        await onPageUpdate(event(fake.versions.length), deps(fake.client));
      }
      return fake;
    }

    it('after 3 auto-restores within the hour, flags the next wipe with a note and one comment', async () => {
      const { client, versions } = await war(4);
      expect(client.restoreVersion).toHaveBeenCalledTimes(3);
      expect(versions[versions.length - 1].storage).toBe(emptied.after); // the 4th wipe stays for a person
      const capped = (await store.get(`${PAGE}:8`))!;
      expect(capped).toMatchObject({ status: 'open', restoreCapped: true, note: CAP, report: { level: 'wipe' } });
      const capComments = client.createFooterComment.mock.calls.filter(([, b]) => String(b).includes(CAP));
      expect(capComments).toHaveLength(1);
      expect(lines().at(-1)).toEqual({ pageId: PAGE, version: 8, level: 'wipe', action: 'flagged', capped: true, notify: 'posted' });
    });

    it('posts the cap comment once per page while the window lasts', async () => {
      const { client, addVersion, versions } = await war(4);
      addVersion(emptied.before, '', PERSON); // someone puts the page back by hand, as v9
      await onPageUpdate(event(9), deps(client));
      addVersion(emptied.after, '', EDITOR); // and it is wiped again, as v10
      await onPageUpdate(event(versions.length), deps(client));
      expect(client.restoreVersion).toHaveBeenCalledTimes(3);
      expect(await store.get(`${PAGE}:10`)).toMatchObject({ status: 'open', restoreCapped: true });
      expect(client.createFooterComment.mock.calls.filter(([, b]) => String(b).includes(CAP))).toHaveLength(1);
    });

    it('does not count restores older than an hour', async () => {
      const now = Date.now();
      const clock = vi.spyOn(Date, 'now').mockReturnValue(now - 2 * 3600_000);
      for (const v of [2, 4, 6]) await store.recordAutoRestore(PAGE, `${PAGE}:${v}`);
      clock.mockReturnValue(now);
      const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      await onPageUpdate(event(2), deps(client));
      expect(client.restoreVersion).toHaveBeenCalledTimes(1);
    });

    it('a redelivered event of a capped wipe does not restore it', async () => {
      for (const v of [10, 12, 14]) await store.recordAutoRestore(PAGE, `${PAGE}:${v}`);
      const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      await onPageUpdate(event(2), deps(client));
      await onPageUpdate(event(2), deps(client));
      expect(client.restoreVersion).not.toHaveBeenCalled();
      expect(await store.get(`${PAGE}:2`)).toMatchObject({ status: 'open', restoreCapped: true });
    });

    it('a failed count does not stop the restore', async () => {
      vi.spyOn(store, 'autoRestoresSince').mockRejectedValue(new Error('kvs down'));
      const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      await onPageUpdate(event(2), deps(client));
      expect(client.restoreVersion).toHaveBeenCalledTimes(1);
    });
  });

  describe('retries', () => {
    it('retries 5xx with growing backoff and then succeeds', async () => {
      const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      const real = client.getCurrent.getMockImplementation()!;
      client.getCurrent
        .mockRejectedValueOnce(new ConfluenceError('page failed with HTTP 503', 503))
        .mockRejectedValueOnce(new ConfluenceError('page failed with HTTP 502', 502))
        .mockImplementation(real);
      await onPageUpdate(event(2), deps(client));
      expect(client.restoreVersion).toHaveBeenCalledTimes(1);
      expect(sleep).toHaveBeenCalledTimes(2);
      const [d1, d2] = sleep.mock.calls.map((c) => c[0] as number);
      expect(d2).toBeGreaterThan(d1);
    });

    it('honours Retry-After on a 429', async () => {
      const { client } = fakeClient([{ storage: halfDeleted.before }, { storage: halfDeleted.after }]);
      const real = client.getPageVersion.getMockImplementation()!;
      client.getPageVersion.mockImplementationOnce(async () => {
        throw Object.assign(new ConfluenceError('rate limited', 429), { retryAfterMs: 2000 });
      });
      client.getPageVersion.mockImplementation(real);
      await onPageUpdate(event(2), deps(client));
      expect(sleep).toHaveBeenCalledWith(2000);
      expect(await incidents()).toHaveLength(1);
    });

    it('gives up after three attempts, leaving the incident open with one error line', async () => {
      const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      client.restoreVersion.mockRejectedValue(new ConfluenceError('restore failed with HTTP 500', 500));
      await onPageUpdate(event(2), deps(client));
      expect(client.restoreVersion).toHaveBeenCalledTimes(3);
      expect(sleep).toHaveBeenCalledTimes(2);
      expect(await store.get(`${PAGE}:2`)).toMatchObject({ status: 'open' });
      expect(lines()).toEqual([
        expect.objectContaining({ action: 'error', errorKind: 'ConfluenceError', status: 500 }),
      ]);
    });

    it('does not wait out a Retry-After longer than its budget, and asks Forge to redeliver after it', async () => {
      const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      client.getPageVersion.mockRejectedValue(
        Object.assign(new ConfluenceError('rate limited', 429), { retryAfterMs: 120_000 }),
      );
      const out = await onPageUpdate(event(2), deps(client));
      expect(sleep).not.toHaveBeenCalled();
      expect(out).toEqual({
        _retry: true,
        retryOptions: { retryAfter: 120, retryReason: 'FUNCTION_UPSTREAM_RATE_LIMITED' },
      });
      expect(lines()).toEqual([expect.objectContaining({ action: 'error', status: 429, redeliverInSeconds: 120 })]);
    });

    it('caps the redelivery delay at the 900 seconds Forge allows', async () => {
      const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      client.getPageVersion.mockRejectedValue(
        Object.assign(new ConfluenceError('rate limited', 429), { retryAfterMs: 3_600_000 }),
      );
      const out = await onPageUpdate(event(2), deps(client));
      expect(out).toMatchObject({ retryOptions: { retryAfter: 900 } });
    });

    it('retries a transient KVS failure like a Confluence one, and records the wipe', async () => {
      const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      const put = store.put.bind(store);
      vi.spyOn(store, 'getSettings').mockRejectedValueOnce(kvsError(503));
      vi.spyOn(store, 'put')
        .mockRejectedValueOnce(kvsError(429))
        .mockImplementation(put);
      const out = await onPageUpdate(event(2), deps(client));
      expect(out).toBeUndefined();
      expect(sleep).toHaveBeenCalledTimes(2);
      expect(await store.get(`${PAGE}:2`)).toMatchObject({ status: 'auto-restored' });
    });

    it('never retries a KVS validation error, and does not ask for redelivery', async () => {
      const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      vi.spyOn(store, 'put').mockRejectedValue(kvsError(400));
      const out = await onPageUpdate(event(2), deps(client));
      expect(sleep).not.toHaveBeenCalled();
      expect(out).toBeUndefined();
      expect(lines()).toEqual([expect.objectContaining({ action: 'error', errorKind: 'ForgeKvsError' })]);
    });

    it('asks Forge to redeliver when KVS stays down before anything was recorded, backing off per redelivery', async () => {
      const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      vi.spyOn(store, 'put').mockRejectedValue(kvsError(503));
      const first = await onPageUpdate(event(2), deps(client));
      expect(vi.mocked(store.put)).toHaveBeenCalledTimes(3);
      expect(first).toEqual({ _retry: true, retryOptions: { retryAfter: 30, retryReason: 'FUNCTION_RETRY_REQUEST' } });
      const third = await onPageUpdate(
        event(2, { retryContext: { retryCount: 2, retryReason: 'FUNCTION_RETRY_REQUEST' } }),
        deps(client),
      );
      expect(third).toMatchObject({ retryOptions: { retryAfter: 120 } });
      expect(lines()[1]).toMatchObject({ action: 'error', retryCount: 2, redeliverInSeconds: 120 });
      expect(client.restoreVersion).not.toHaveBeenCalled();
    });

    it('records the wipe and restores it on a redelivered event once KVS is back', async () => {
      const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      const put = store.put.bind(store);
      vi.spyOn(store, 'put').mockRejectedValueOnce(kvsError(503)).mockRejectedValueOnce(kvsError(503)).mockRejectedValueOnce(kvsError(503));
      expect(await onPageUpdate(event(2), deps(client))).toMatchObject({ _retry: true });
      vi.mocked(store.put).mockImplementation(put);
      const again = await onPageUpdate(event(2, { retryContext: { retryCount: 1 } }), deps(client));
      expect(again).toBeUndefined();
      expect(await store.get(`${PAGE}:2`)).toMatchObject({ status: 'auto-restored', at: WHEN });
    });

    it('stops asking after the four redeliveries Forge allows, with one error line', async () => {
      const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      vi.spyOn(store, 'put').mockRejectedValue(kvsError(503));
      const out = await onPageUpdate(event(2, { retryContext: { retryCount: 4 } }), deps(client));
      expect(out).toBeUndefined();
      expect(lines()).toEqual([expect.objectContaining({ action: 'error', retryCount: 4 })]);
      expect(lines()[0]).not.toHaveProperty('redeliverInSeconds');
    });

    it('does not ask for redelivery once the incident is recorded (a person restores it)', async () => {
      const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      client.restoreVersion.mockRejectedValue(new ConfluenceError('restore failed with HTTP 500', 500));
      expect(await onPageUpdate(event(2), deps(client))).toBeUndefined();
      expect(await store.get(`${PAGE}:2`)).toMatchObject({ status: 'open' });
    });

    it('does not ask for redelivery when Confluence gave a definite answer (404)', async () => {
      const { client } = fakeClient([{ storage: emptied.after }]);
      expect(await onPageUpdate(event(2), deps(client))).toBeUndefined();
    });

    it.each([401, 403, 404])('never retries %i', async (status) => {
      const { client } = fakeClient([{ storage: emptied.before }, { storage: emptied.after }]);
      client.getPageVersion.mockRejectedValue(new ConfluenceError('nope', status));
      await onPageUpdate(event(2), deps(client));
      expect(sleep).not.toHaveBeenCalled();
    });
  });
});

describe('restoreIfLatest', () => {
  const incident = (over: Partial<Incident> = {}): Incident => ({
    id: `${PAGE}:2`,
    pageId: PAGE,
    spaceId: String(SPACE),
    version: 2,
    prevVersion: 1,
    editorId: EDITOR,
    at: WHEN,
    report: { level: 'flag', textRemovedRatio: 0.6, lost: { images: 0, tables: 1, macros: 0, headings: 0, links: 0 }, excerpt: 'x' },
    status: 'open',
    ...over,
  });

  it('restores as the given identity and marks a manual restore as restored', async () => {
    await store.put(incident());
    const { client } = fakeClient([{ storage: halfDeleted.before }, { storage: halfDeleted.after }]);
    expect(await restoreIfLatest(incident(), 'user', 'manual', { client, store, sleep })).toMatchObject({ status: 'restored' });
    expect(client.restoreVersion.mock.calls[0][3]).toBe('user');
    expect(await store.get(`${PAGE}:2`)).toMatchObject({ status: 'restored', restoredVersion: 3 });
  });

  it('records who restored and when (A5)', async () => {
    await store.put(incident());
    const { client } = fakeClient([{ storage: halfDeleted.before }, { storage: halfDeleted.after }]);
    const t0 = Date.now();
    await restoreIfLatest(incident(), 'user', 'manual', { client, store, sleep }, 'acct-person');
    const i = (await store.get(`${PAGE}:2`))!;
    expect(i.resolvedBy).toBe('acct-person');
    expect(Date.parse(i.resolvedAt ?? '')).toBeGreaterThanOrEqual(t0 - 1000);
  });

  it('records no resolver on a changed-since outcome or an auto-restore', async () => {
    await store.put(incident());
    const { client, addVersion } = fakeClient([{ storage: halfDeleted.before }, { storage: halfDeleted.after }]);
    addVersion('<p>newer</p>');
    await restoreIfLatest(incident(), 'user', 'manual', { client, store, sleep }, 'acct-person');
    expect((await store.get(`${PAGE}:2`))?.resolvedBy).toBeUndefined();
  });

  it('undoes a manual restore that raced a newer edit and logs restore-raced', async () => {
    await store.put(incident());
    const { client, versions, addVersion } = fakeClient([{ storage: halfDeleted.before }, { storage: halfDeleted.after }]);
    const real = client.restoreVersion.getMockImplementation()!;
    client.restoreVersion.mockImplementationOnce(async (...a) => {
      addVersion('<p>newer</p>');
      return real(...a);
    });
    expect(await restoreIfLatest(incident(), 'user', 'manual', { client, store, sleep })).toEqual({ status: 'changed-since' });
    expect(client.restoreVersion.mock.calls[1].slice(1)).toEqual([3, undoMessage(4), 'user']);
    expect(versions.at(-1)!.storage).toBe('<p>newer</p>');
    expect(await store.get(`${PAGE}:2`)).toMatchObject({ status: 'changed-since' });
    expect(lines()).toEqual([
      { pageId: PAGE, version: 2, action: 'restore-raced', restoredVersion: 4, newerVersion: 3, undoVersion: 5 },
    ]);
  });

  it('returns changed-since without writing to the page when a newer version exists', async () => {
    await store.put(incident());
    const { client, addVersion } = fakeClient([{ storage: halfDeleted.before }, { storage: halfDeleted.after }]);
    addVersion('<p>newer</p>');
    expect(await restoreIfLatest(incident(), 'user', 'manual', { client, store, sleep })).toEqual({ status: 'changed-since' });
    expect(client.restoreVersion).not.toHaveBeenCalled();
    expect(await store.get(`${PAGE}:2`)).toMatchObject({ status: 'changed-since' });
  });
});

describe('restore message', () => {
  it('starts with the prefix and names the edit and what it removed in plain words', () => {
    const i = {
      version: 7,
      report: {
        level: 'flag' as const,
        textRemovedRatio: 0.923,
        lost: { images: 1, tables: 2, macros: 0, headings: 0, links: 3 },
        excerpt: '',
      },
    };
    expect(RESTORE_PREFIX).toBe('Restored by Edit Guard');
    expect(restoreMessage(i)).toBe('Restored by Edit Guard (edit 7 removed 92% of text, 2 tables, 1 image, 3 links)');
  });

  it('falls back to "content" when nothing countable was lost', () => {
    expect(
      lossSummary({ level: 'wipe', textRemovedRatio: 0.001, lost: { images: 0, tables: 0, macros: 0, headings: 0, links: 0 }, excerpt: '' }),
    ).toBe('content');
  });

  it('uses singular and plural forms', () => {
    expect(
      lossSummary({ level: 'flag', textRemovedRatio: 0, lost: { images: 2, tables: 1, macros: 1, headings: 2, links: 0 }, excerpt: '' }),
    ).toBe('1 table, 2 images, 1 macro, 2 headings');
  });
});
