import { beforeEach, describe, expect, it, vi } from 'vitest';
import pageFixture from './fixtures/api/page-v2-version.json';
import restoreFixture from './fixtures/api/restore-v1.json';
import livePage from './fixtures/live/page-v2-version.json';
import liveRestore from './fixtures/live/restore-v1.json';

const requestConfluence = vi.fn();
vi.mock('@forge/api', () => ({
  assumeTrustedRoute: (path: string) => path,
  route: (strings: TemplateStringsArray, ...params: unknown[]) =>
    strings.reduce((acc, s, i) => acc + s + (i < params.length ? String(params[i]) : ''), ''),
  default: {
    asApp: () => ({ requestConfluence: (...a: unknown[]) => requestConfluence('app', ...a) }),
    asUser: () => ({ requestConfluence: (...a: unknown[]) => requestConfluence('user', ...a) }),
  },
}));

import {
  Conflict,
  ConfluenceError,
  NotFound,
  NotPermitted,
  canView,
  createFooterComment,
  createPage,
  getCurrent,
  getPageVersion,
  getVersionDetails,
  currentUserName,
  isSiteAdmin,
  pageOperations,
  pageTitleTaken,
  restoreVersion,
  spaceIdByKey,
  spaceOperations,
  spacesById,
  updateFooterComment,
  updatePage,
  viewPage,
} from '../src/confluence/client';

const res = (status: number, body: unknown = {}, headers: Record<string, string> = {}) => ({
  status,
  ok: status >= 200 && status < 300,
  headers: { get: (n: string) => headers[n.toLowerCase()] ?? null },
  json: async () => body,
  text: async () => JSON.stringify(body),
});

beforeEach(() => requestConfluence.mockReset());

describe('getPageVersion', () => {
  it('maps the v2 response and asks for the storage body at that version', async () => {
    requestConfluence.mockResolvedValue(res(200, pageFixture));
    const v = await getPageVersion('98765', 4, 'app');
    expect(v).toEqual({
      pageId: '98765',
      spaceId: '5551',
      title: 'Runbook',
      version: 4,
      message: 'tidy up',
      authorId: 'acct-editor',
      storage: '<p>Step one</p><p>Step two</p>',
    });
    const [as, path] = requestConfluence.mock.calls[0];
    expect(as).toBe('app');
    expect(String(path)).toBe('/wiki/api/v2/pages/98765?version=4&body-format=storage');
  });

  it('uses the user identity when asked', async () => {
    requestConfluence.mockResolvedValue(res(200, pageFixture));
    await getPageVersion('98765', 4, 'user');
    expect(requestConfluence.mock.calls[0][0]).toBe('user');
  });

  it('defaults a missing version message to an empty string', async () => {
    const body = { ...pageFixture, version: { ...pageFixture.version, message: undefined } };
    requestConfluence.mockResolvedValue(res(200, body));
    expect((await getPageVersion('98765', 4, 'app')).message).toBe('');
  });

  it('rejects a response without a storage body', async () => {
    requestConfluence.mockResolvedValue(res(200, { ...pageFixture, body: {} }));
    await expect(getPageVersion('98765', 4, 'app')).rejects.toBeInstanceOf(ConfluenceError);
  });

  it('maps 403 to NotPermitted and 404 to NotFound', async () => {
    requestConfluence.mockResolvedValueOnce(res(403));
    await expect(getPageVersion('1', 1, 'app')).rejects.toBeInstanceOf(NotPermitted);
    requestConfluence.mockResolvedValueOnce(res(404));
    await expect(getPageVersion('1', 1, 'app')).rejects.toBeInstanceOf(NotFound);
  });

  it('wraps other failures in ConfluenceError with the status', async () => {
    requestConfluence.mockResolvedValue(res(503));
    await expect(getPageVersion('1', 1, 'app')).rejects.toMatchObject({ status: 503 });
  });
});

describe('Retry-After', () => {
  it('carries Retry-After seconds on a 429 as retryAfterMs', async () => {
    requestConfluence.mockResolvedValue(res(429, {}, { 'retry-after': '3' }));
    await expect(getPageVersion('1', 1, 'app')).rejects.toMatchObject({ status: 429, retryAfterMs: 3000 });
  });

  it('reads the HTTP-date form relative to now', async () => {
    const at = new Date(Date.now() + 5000).toUTCString();
    requestConfluence.mockResolvedValue(res(503, {}, { 'retry-after': at }));
    const err = await getCurrent('1', 'app').catch((e) => e);
    expect(err.status).toBe(503);
    expect(err.retryAfterMs).toBeGreaterThan(3000);
    expect(err.retryAfterMs).toBeLessThanOrEqual(5000);
  });

  it('leaves retryAfterMs undefined when the header is absent or unreadable', async () => {
    requestConfluence.mockResolvedValueOnce(res(429));
    expect((await getCurrent('1', 'app').catch((e) => e)).retryAfterMs).toBeUndefined();
    requestConfluence.mockResolvedValueOnce(res(429, {}, { 'retry-after': 'soon' }));
    expect((await getCurrent('1', 'app').catch((e) => e)).retryAfterMs).toBeUndefined();
  });
});

describe('getCurrent', () => {
  it('omits the version parameter', async () => {
    requestConfluence.mockResolvedValue(res(200, pageFixture));
    await getCurrent('98765', 'app');
    expect(String(requestConfluence.mock.calls[0][1])).toBe(
      '/wiki/api/v2/pages/98765?body-format=storage',
    );
  });
});

describe('restoreVersion', () => {
  it('posts the v1 restore body and returns the new version number', async () => {
    requestConfluence.mockResolvedValue(res(200, restoreFixture));
    const out = await restoreVersion('98765', 3, 'Edit Guard: restored v3', 'app');
    expect(out).toMatchObject({ newVersion: 5 });
    const [as, path, init] = requestConfluence.mock.calls[0];
    expect(as).toBe('app');
    expect(String(path)).toBe('/wiki/rest/api/content/98765/version');
    expect(init.method).toBe('POST');
    expect(init.headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(init.body)).toEqual({
      operationKey: 'restore',
      params: { versionNumber: 3, message: 'Edit Guard: restored v3', restoreTitle: false },
    });
  });

  it("returns the new version's author from the live response, so the app learns its own account", async () => {
    requestConfluence.mockResolvedValue(res(200, liveRestore));
    expect(await restoreVersion('4423681', 3, 'm', 'app')).toEqual({
      newVersion: liveRestore.number,
      authorId: liveRestore.by.accountId,
      authorType: 'app',
    });
  });

  it('maps 403 to NotPermitted', async () => {
    requestConfluence.mockResolvedValue(res(403));
    await expect(restoreVersion('1', 1, 'm', 'user')).rejects.toBeInstanceOf(NotPermitted);
  });

  it('surfaces a 400 (already current, unknown version) as ConfluenceError', async () => {
    requestConfluence.mockResolvedValue(res(400));
    await expect(restoreVersion('1', 1, 'm', 'app')).rejects.toMatchObject({ status: 400 });
  });

  it('rejects a response without a version number', async () => {
    requestConfluence.mockResolvedValue(res(200, {}));
    await expect(restoreVersion('1', 1, 'm', 'app')).rejects.toBeInstanceOf(ConfluenceError);
  });
});

describe('createPage (demo pages, B5)', () => {
  it('posts a v2 page in storage format as the user and returns its id', async () => {
    requestConfluence.mockResolvedValue(res(200, { id: '6000001', title: 'Release notes 2.4' }));
    expect(await createPage('4292621', 'Release notes 2.4', '<p>Notes</p>')).toEqual({ id: '6000001' });
    const [as, path, init] = requestConfluence.mock.calls[0];
    expect(as).toBe('user');
    expect(String(path)).toBe('/wiki/api/v2/pages');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({
      spaceId: '4292621',
      status: 'current',
      title: 'Release notes 2.4',
      body: { representation: 'storage', value: '<p>Notes</p>' },
    });
  });

  it('maps 403 and surfaces other failures with their status', async () => {
    requestConfluence.mockResolvedValueOnce(res(403));
    await expect(createPage('1', 't', '<p/>')).rejects.toBeInstanceOf(NotPermitted);
    requestConfluence.mockResolvedValueOnce(res(400));
    await expect(createPage('1', 't', '<p/>')).rejects.toMatchObject({ status: 400 });
  });
});

describe('pageTitleTaken (demo pages, B5)', () => {
  it('looks the title up in the space as the user and matches it exactly', async () => {
    requestConfluence.mockResolvedValueOnce(res(200, { results: [{ id: '1', title: 'Release notes 2.4' }] }));
    expect(await pageTitleTaken('4292621', 'Release notes 2.4')).toBe(true);
    const [as, path] = requestConfluence.mock.calls[0];
    expect(as).toBe('user');
    expect(String(path)).toBe('/wiki/api/v2/spaces/4292621/pages?title=Release notes 2.4&limit=5');
    requestConfluence.mockResolvedValueOnce(res(200, { results: [{ id: '2', title: 'release notes 2.4' }] }));
    expect(await pageTitleTaken('4292621', 'Release notes 2.4')).toBe(false);
    requestConfluence.mockResolvedValueOnce(res(200, { results: [] }));
    expect(await pageTitleTaken('4292621', 'Release notes 2.4')).toBe(false);
  });

  it('throws on a failed lookup instead of guessing', async () => {
    requestConfluence.mockResolvedValueOnce(res(503));
    await expect(pageTitleTaken('1', 't')).rejects.toMatchObject({ status: 503 });
  });
});

describe('createFooterComment', () => {
  it('posts a v2 footer comment in storage format and returns its id', async () => {
    requestConfluence.mockResolvedValue(res(201, { id: '5701633', status: 'current', pageId: '98765' }));
    const out = await createFooterComment('98765', '<p>Edit Guard put this page back.</p>', 'app');
    expect(out).toEqual({ id: '5701633' });
    const [as, path, init] = requestConfluence.mock.calls[0];
    expect(as).toBe('app');
    expect(String(path)).toBe('/wiki/api/v2/footer-comments');
    expect(init.method).toBe('POST');
    expect(init.headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(init.body)).toEqual({
      pageId: '98765',
      body: { representation: 'storage', value: '<p>Edit Guard put this page back.</p>' },
    });
  });

  it('maps 403 and 404, and surfaces other failures with their status', async () => {
    requestConfluence.mockResolvedValueOnce(res(403));
    await expect(createFooterComment('1', '<p/>', 'app')).rejects.toBeInstanceOf(NotPermitted);
    requestConfluence.mockResolvedValueOnce(res(503));
    await expect(createFooterComment('1', '<p/>', 'app')).rejects.toMatchObject({ status: 503 });
  });

  it('rejects a response without a comment id', async () => {
    requestConfluence.mockResolvedValue(res(201, {}));
    await expect(createFooterComment('1', '<p/>', 'app')).rejects.toBeInstanceOf(ConfluenceError);
  });

  it("returns the comment's version number when the response has one (C7)", async () => {
    requestConfluence.mockResolvedValue(res(201, { id: '57', version: { number: 1 } }));
    expect(await createFooterComment('98765', '<p/>', 'app')).toEqual({ id: '57', version: 1 });
  });
});

describe('updateFooterComment (C7)', () => {
  it('puts the new body as the next version of the comment, as the app', async () => {
    requestConfluence.mockResolvedValue(res(200, { id: '57', version: { number: 2 } }));
    const out = await updateFooterComment('57', '<p>a</p><p>Update: b</p>', 2, 'app');
    expect(out).toEqual({ version: 2 });
    const [as, path, init] = requestConfluence.mock.calls[0];
    expect(as).toBe('app');
    expect(String(path)).toBe('/wiki/api/v2/footer-comments/57');
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body)).toEqual({
      version: { number: 2 },
      body: { representation: 'storage', value: '<p>a</p><p>Update: b</p>' },
    });
  });

  it('maps 403, 404 and 409, and surfaces other failures with their status', async () => {
    requestConfluence.mockResolvedValueOnce(res(404));
    await expect(updateFooterComment('57', '<p/>', 2, 'app')).rejects.toBeInstanceOf(NotFound);
    requestConfluence.mockResolvedValueOnce(res(409));
    await expect(updateFooterComment('57', '<p/>', 2, 'app')).rejects.toBeInstanceOf(Conflict);
    requestConfluence.mockResolvedValueOnce(res(500));
    await expect(updateFooterComment('57', '<p/>', 2, 'app')).rejects.toMatchObject({ status: 500 });
  });
});

describe('updatePage', () => {
  const updated = { ...pageFixture, version: { ...pageFixture.version, number: 5, authorId: 'acct-agent-user' } };

  it('PUTs the storage body as the user with version baseVersion + 1, keeping the title', async () => {
    requestConfluence.mockResolvedValue(res(200, updated));
    const out = await updatePage('98765', '<p>new</p>', 4, 'Edited through Edit Guard', 'user', 'Runbook');
    expect(out).toEqual({ newVersion: 5, authorId: 'acct-agent-user' });
    const [as, path, init] = requestConfluence.mock.calls[0];
    expect(as).toBe('user');
    expect(String(path)).toBe('/wiki/api/v2/pages/98765');
    expect(init.method).toBe('PUT');
    expect(init.headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(init.body)).toEqual({
      id: '98765',
      status: 'current',
      title: 'Runbook',
      body: { representation: 'storage', value: '<p>new</p>' },
      version: { number: 5, message: 'Edited through Edit Guard' },
    });
  });

  it('maps 409 to Conflict', async () => {
    requestConfluence.mockResolvedValue(res(409));
    const err = await updatePage('1', '<p>x</p>', 1, 'm', 'user', 't').catch((e) => e);
    expect(err).toBeInstanceOf(Conflict);
    expect(err).toBeInstanceOf(ConfluenceError);
    expect(err.status).toBe(409);
  });

  it('maps 403 to NotPermitted and keeps other statuses', async () => {
    requestConfluence.mockResolvedValueOnce(res(403));
    await expect(updatePage('1', '', 1, 'm', 'user', 't')).rejects.toBeInstanceOf(NotPermitted);
    requestConfluence.mockResolvedValueOnce(res(400));
    await expect(updatePage('1', '', 1, 'm', 'user', 't')).rejects.toMatchObject({ status: 400 });
  });

  it('rejects a response without a version number', async () => {
    requestConfluence.mockResolvedValue(res(200, {}));
    await expect(updatePage('1', '', 1, 'm', 'user', 't')).rejects.toBeInstanceOf(ConfluenceError);
  });
});

describe('canView', () => {
  it('is true on 200 and asks as the user', async () => {
    requestConfluence.mockResolvedValue(res(200, pageFixture));
    expect(await canView('98765')).toBe(true);
    expect(requestConfluence.mock.calls[0][0]).toBe('user');
    expect(String(requestConfluence.mock.calls[0][1])).toBe('/wiki/api/v2/pages/98765');
  });

  it('is false on 403 and 404', async () => {
    requestConfluence.mockResolvedValueOnce(res(403));
    expect(await canView('1')).toBe(false);
    requestConfluence.mockResolvedValueOnce(res(404));
    expect(await canView('1')).toBe(false);
  });

  it('throws on other failures instead of guessing', async () => {
    requestConfluence.mockResolvedValue(res(500));
    await expect(canView('1')).rejects.toMatchObject({ status: 500 });
  });
});

describe('viewPage', () => {
  it('returns the title and web link, read as the user', async () => {
    requestConfluence.mockResolvedValue(
      res(200, { ...pageFixture, _links: { webui: '/spaces/EG/pages/98765/Runbook' } }),
    );
    expect(await viewPage('98765')).toEqual({ title: 'Runbook', webui: '/spaces/EG/pages/98765/Runbook', version: 4 });
    expect(requestConfluence.mock.calls[0][0]).toBe('user');
    expect(String(requestConfluence.mock.calls[0][1])).toBe('/wiki/api/v2/pages/98765');
  });

  it('is undefined on 403 and 404, and throws on other failures', async () => {
    requestConfluence.mockResolvedValueOnce(res(403));
    expect(await viewPage('1')).toBeUndefined();
    requestConfluence.mockResolvedValueOnce(res(404));
    expect(await viewPage('1')).toBeUndefined();
    requestConfluence.mockResolvedValueOnce(res(502));
    await expect(viewPage('1')).rejects.toMatchObject({ status: 502 });
  });
});

describe('viewPage version (proposals)', () => {
  it('leaves the version out when the response has none, rather than guessing', async () => {
    requestConfluence.mockResolvedValue(res(200, { title: 'Runbook' }));
    expect(await viewPage('1')).toEqual({ title: 'Runbook', webui: undefined });
  });
});

describe('getVersionDetails (proposals, fix round 2)', () => {
  it('reads one version\'s number, message and author, without the body, as the given identity', async () => {
    requestConfluence.mockResolvedValue(
      res(200, { number: 4, authorId: 'acct-approver', message: "Applied an AI agent's change", createdAt: '2026-12-01T00:00:00Z', minorEdit: false }),
    );
    expect(await getVersionDetails('98765', 4, 'user')).toEqual({ version: 4, authorId: 'acct-approver', message: "Applied an AI agent's change" });
    expect(requestConfluence.mock.calls[0][0]).toBe('user');
    expect(String(requestConfluence.mock.calls[0][1])).toBe('/wiki/api/v2/pages/98765/versions/4');
  });

  it('throws NotFound on 404 and a ConfluenceError on 5xx, and refuses a response without a number', async () => {
    requestConfluence.mockResolvedValueOnce(res(404));
    await expect(getVersionDetails('1', 9, 'user')).rejects.toBeInstanceOf(NotFound);
    requestConfluence.mockResolvedValueOnce(res(503));
    await expect(getVersionDetails('1', 9, 'user')).rejects.toMatchObject({ status: 503 });
    requestConfluence.mockResolvedValueOnce(res(200, { message: 'x' }));
    await expect(getVersionDetails('1', 9, 'user')).rejects.toBeInstanceOf(ConfluenceError);
  });

  it('reads an absent message or author as empty', async () => {
    requestConfluence.mockResolvedValue(res(200, { number: 2 }));
    expect(await getVersionDetails('1', 2, 'user')).toEqual({ version: 2, authorId: '', message: '' });
  });
});

describe('currentUserName (proposals)', () => {
  it('reads the display name of the calling user, as the user', async () => {
    requestConfluence.mockResolvedValue(res(200, { accountId: 'acct-me', displayName: 'Dana Reyes', publicName: 'dana' }));
    expect(await currentUserName()).toBe('Dana Reyes');
    expect(requestConfluence).toHaveBeenCalledWith('user', '/wiki/rest/api/user/current', expect.anything());
  });

  it('falls back to the public name, is undefined without either, and throws on a failure', async () => {
    requestConfluence.mockResolvedValueOnce(res(200, { publicName: 'dana' }));
    expect(await currentUserName()).toBe('dana');
    requestConfluence.mockResolvedValueOnce(res(200, { displayName: '  ' }));
    expect(await currentUserName()).toBeUndefined();
    requestConfluence.mockResolvedValueOnce(res(500));
    await expect(currentUserName()).rejects.toMatchObject({ status: 500 });
  });

  it('caps a very long name', async () => {
    requestConfluence.mockResolvedValue(res(200, { displayName: 'x'.repeat(500) }));
    expect(await currentUserName()).toHaveLength(100);
  });
});

describe('pageOperations and spaceOperations', () => {
  const ops = { operations: [{ operation: 'read', targetType: 'page' }, { operation: 'update', targetType: 'page' }] };

  it('reads the permitted operations of the calling user', async () => {
    requestConfluence.mockResolvedValue(res(200, ops));
    expect(await pageOperations('98765')).toEqual(ops.operations);
    expect(requestConfluence.mock.calls[0][0]).toBe('user');
    expect(String(requestConfluence.mock.calls[0][1])).toBe('/wiki/api/v2/pages/98765/operations');

    requestConfluence.mockResolvedValue(res(200, { operations: [{ operation: 'administer', targetType: 'space' }] }));
    expect(await spaceOperations('4292621')).toEqual([{ operation: 'administer', targetType: 'space' }]);
    expect(requestConfluence.mock.calls[1][0]).toBe('user');
    expect(String(requestConfluence.mock.calls[1][1])).toBe('/wiki/api/v2/spaces/4292621/operations');
  });

  it('is empty when the user cannot see the page or space, and throws on other failures', async () => {
    requestConfluence.mockResolvedValueOnce(res(404));
    expect(await pageOperations('1')).toEqual([]);
    requestConfluence.mockResolvedValueOnce(res(403));
    expect(await spaceOperations('1')).toEqual([]);
    requestConfluence.mockResolvedValueOnce(res(500));
    await expect(spaceOperations('1')).rejects.toMatchObject({ status: 500 });
  });

  it('ignores a malformed body instead of granting anything', async () => {
    requestConfluence.mockResolvedValue(res(200, { operations: 'all' }));
    expect(await pageOperations('1')).toEqual([]);
  });
});

describe('isSiteAdmin (D1)', () => {
  it('asks for the current user with operations, as the user, and is true for administer application', async () => {
    requestConfluence.mockResolvedValue(
      res(200, {
        accountId: 'acct-admin',
        operations: [
          { operation: 'use', targetType: 'application' },
          { operation: 'administer', targetType: 'application' },
        ],
      }),
    );
    expect(await isSiteAdmin()).toBe(true);
    expect(requestConfluence).toHaveBeenCalledWith('user', '/wiki/rest/api/user/current?expand=operations', expect.anything());
  });

  it('is false without administer application, or with operations of another target', async () => {
    requestConfluence.mockResolvedValueOnce(res(200, { operations: [{ operation: 'use', targetType: 'application' }] }));
    expect(await isSiteAdmin()).toBe(false);
    requestConfluence.mockResolvedValueOnce(res(200, { operations: [{ operation: 'administer', targetType: 'space' }] }));
    expect(await isSiteAdmin()).toBe(false);
    requestConfluence.mockResolvedValueOnce(res(200, {}));
    expect(await isSiteAdmin()).toBe(false);
  });

  it('throws on any failure, so a missing scope or an outage never reads as an answer', async () => {
    requestConfluence.mockResolvedValueOnce(res(403));
    await expect(isSiteAdmin()).rejects.toBeInstanceOf(NotPermitted);
    requestConfluence.mockResolvedValueOnce(res(503));
    await expect(isSiteAdmin()).rejects.toMatchObject({ status: 503 });
  });
});

describe('spaceIdByKey', () => {
  it('looks the space up by key as the user', async () => {
    requestConfluence.mockResolvedValue(res(200, { results: [{ id: '4292621', key: 'EGSPIKE' }] }));
    expect(await spaceIdByKey('EGSPIKE')).toBe('4292621');
    expect(requestConfluence.mock.calls[0][0]).toBe('user');
    expect(String(requestConfluence.mock.calls[0][1])).toBe('/wiki/api/v2/spaces?keys=EGSPIKE');
  });

  it('is undefined when no space matches', async () => {
    requestConfluence.mockResolvedValue(res(200, { results: [] }));
    expect(await spaceIdByKey('NOPE')).toBeUndefined();
  });
});

describe('spacesById (N3)', () => {
  it('reads the key and name of several spaces in one call, as the user', async () => {
    requestConfluence.mockResolvedValue(
      res(200, { results: [{ id: 4292621, key: 'EG', name: 'Edit Guard demo' }, { id: '5550001', key: 'OPS', name: 'Operations' }] }),
    );
    const spaces = await spacesById(['4292621', '5550001', '4292621']);
    expect(spaces).toEqual(new Map([['4292621', { key: 'EG', name: 'Edit Guard demo' }], ['5550001', { key: 'OPS', name: 'Operations' }]]));
    expect(requestConfluence).toHaveBeenCalledTimes(1);
    expect(requestConfluence.mock.calls[0][0]).toBe('user');
    expect(String(requestConfluence.mock.calls[0][1])).toBe('/wiki/api/v2/spaces?ids=4292621,5550001&limit=2');
  });

  it('asks in batches of 100 ids', async () => {
    requestConfluence.mockResolvedValue(res(200, { results: [] }));
    await spacesById(Array.from({ length: 150 }, (_, i) => String(1000 + i)));
    expect(requestConfluence).toHaveBeenCalledTimes(2);
    expect(String(requestConfluence.mock.calls[1][1])).toMatch(/limit=50$/);
  });

  it('never puts a non-numeric id in the URL, and makes no call without ids', async () => {
    expect(await spacesById(['abc&keys=X', ''])).toEqual(new Map());
    expect(requestConfluence).not.toHaveBeenCalled();
  });

  it('leaves out spaces the answer does not name, and entries without a key', async () => {
    requestConfluence.mockResolvedValue(res(200, { results: [{ id: '1', name: 'No key' }, null] }));
    expect(await spacesById(['1', '2'])).toEqual(new Map());
  });

  it('throws on a failed call', async () => {
    requestConfluence.mockResolvedValue(res(503));
    await expect(spacesById(['1'])).rejects.toBeInstanceOf(ConfluenceError);
  });
});

describe('live-recorded responses (Task 1 spike)', () => {
  it('parses a real v2 page-at-version response', async () => {
    requestConfluence.mockResolvedValue(res(200, livePage));
    const v = await getPageVersion('4423681', 3, 'app');
    expect(v).toMatchObject({ pageId: '4423681', spaceId: '4292621', version: 3, message: 'spike half edit' });
    expect(v.authorId).toBe(livePage.version.authorId);
    expect(v.storage).toBe(livePage.body.storage.value);
  });

  it('parses a real v1 restore response', async () => {
    requestConfluence.mockResolvedValue(res(200, liveRestore));
    expect(await restoreVersion('4423681', 3, 'Restored by Edit Guard (spike)', 'app')).toMatchObject({ newVersion: 6 });
  });
});
