import api, { assumeTrustedRoute, route, type Route } from '@forge/api';

/*
 * Thin Confluence Cloud REST client. Endpoint shapes come from the official OpenAPI specs:
 *  - v2 GET /wiki/api/v2/pages/{id}: query `version` (int) and `body-format`; response PageSingle with
 *    `id`, `spaceId`, `title`, `version { number, message, authorId, createdAt }`, `body.storage.value`.
 *  - v1 POST /wiki/rest/api/content/{id}/version: body VersionRestore
 *    `{ operationKey: 'restore', params: { versionNumber, message, restoreTitle } }`, responds with a
 *    Version whose `number` is the newly created version.
 *  - v2 PUT /wiki/api/v2/pages/{id}: body PageUpdate `{ id, status, title, body { representation, value },
 *    version { number, message } }` (all but the message required), responds with PageSingle.
 *  - v2 POST /wiki/api/v2/footer-comments: body CreateFooterCommentModel `{ pageId, body { representation,
 *    value } }`, responds 201 with FooterCommentModel (`id`, ...). Scope `write:comment:confluence`
 *    (`x-atlassian-oauth2-scopes` in openapi-v2.v3.json). Needs permission to view the page and to comment.
 *  - v2 PUT /wiki/api/v2/footer-comments/{comment-id}: body UpdateFooterCommentModel `{ version { number },
 *    body }`, same scope `write:comment:confluence`. Used to add how an incident ended to Edit Guard's comment.
 *  - v2 POST /wiki/api/v2/pages: body `{ spaceId, status, title, body { representation, value } }`, scope
 *    `write:page:confluence`; v2 GET /wiki/api/v2/spaces/{id}/pages?title=, scope `read:page:confluence`.
 *    Used by the demo pages button, as the user (scripts/seed-demo.ts makes the same two calls).
 *  - v2 GET /wiki/api/v2/pages/{id}/versions/{n}: one version's details (number, message, authorId), no body.
 *  - v2 GET /wiki/api/v2/spaces?ids=: comma-separated space ids, `limit`; results are SpaceBulk (`id`, `key`,
 *    `name`), only spaces the user can view. Scope `read:space:confluence`.
 */

export type PageVersion = {
  pageId: string;
  spaceId: string;
  title: string;
  version: number;
  message: string;
  authorId: string;
  storage: string;
};

type As = 'app' | 'user';

export class ConfluenceError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    /** From the `Retry-After` header (seconds or HTTP date), when the response had a readable one. */
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'ConfluenceError';
  }
}
export class NotPermitted extends ConfluenceError {
  constructor(what: string) {
    super(`Not permitted: ${what}`, 403);
    this.name = 'NotPermitted';
  }
}
export class NotFound extends ConfluenceError {
  constructor(what: string) {
    super(`Not found: ${what}`, 404);
    this.name = 'NotFound';
  }
}

/**
 * HTTP 409: nothing was written. For a page update the v2 spec documents it for spaces that require
 * approval before publishing; a stale version number may also answer 409 [unverified live].
 */
export class Conflict extends ConfluenceError {
  constructor(what: string) {
    super(`Conflict: ${what}`, 409);
    this.name = 'Conflict';
  }
}

/**
 * Confluence refused the request (403 or 404), so it wrote nothing. Any other failure (a timeout, a
 * 5xx) may still have landed, so a caller holding a restore claim must keep it until it expires.
 */
export const isRefusal = (e: unknown): boolean => e instanceof NotPermitted || e instanceof NotFound;

/**
 * Confluence answered 4xx, so a write did not land. After anything else it may still land, a 408 included:
 * the request timed out, so whether Confluence applied it is unknown, as after a 5xx.
 */
export const isNotWritten = (e: unknown): boolean =>
  e instanceof ConfluenceError && e.status !== undefined && e.status >= 400 && e.status < 500 && e.status !== 408;

type Res = {
  status: number;
  ok: boolean;
  headers?: { get(name: string): string | null };
  json(): Promise<unknown>;
};

type Init = { method?: string; headers?: Record<string, string>; body?: string };

const request = (as: As) => (url: Route, init?: Init) =>
  as === 'app' ? api.asApp().requestConfluence(url, init) : api.asUser().requestConfluence(url, init);

/** Parses `Retry-After` as delta seconds or an HTTP date. Undefined when absent or unreadable. */
function retryAfterMs(res: Res): number | undefined {
  const raw = res.headers?.get('retry-after')?.trim();
  if (!raw) return undefined;
  if (/^\d+$/.test(raw)) return Number(raw) * 1000;
  const at = Date.parse(raw);
  return Number.isNaN(at) ? undefined : Math.max(0, at - Date.now());
}

function check(res: Res, what: string): void {
  if (res.status === 403) throw new NotPermitted(what);
  if (res.status === 404) throw new NotFound(what);
  if (res.status === 409) throw new Conflict(what);
  if (!res.ok) {
    throw new ConfluenceError(`${what} failed with HTTP ${res.status}`, res.status, retryAfterMs(res));
  }
}

type PageResponse = {
  id: string;
  spaceId: string;
  title: string;
  version?: { number?: number; message?: string; authorId?: string };
  body?: { storage?: { value?: string } };
};

function toPageVersion(pageId: string, p: PageResponse): PageVersion {
  const storage = p.body?.storage?.value;
  if (typeof storage !== 'string' || typeof p.version?.number !== 'number') {
    throw new ConfluenceError(`page ${pageId}: response has no storage body or version number`);
  }
  return {
    pageId: String(p.id ?? pageId),
    spaceId: String(p.spaceId),
    title: p.title,
    version: p.version.number,
    message: p.version.message ?? '',
    authorId: p.version.authorId ?? '',
    storage,
  };
}

export async function getPageVersion(
  pageId: string,
  version: number,
  as: As,
): Promise<PageVersion> {
  const res = await request(as)(
    route`/wiki/api/v2/pages/${pageId}?version=${version}&body-format=storage`,
    { headers: { Accept: 'application/json' } },
  );
  check(res, `page ${pageId} v${version}`);
  return toPageVersion(pageId, (await res.json()) as PageResponse);
}

/**
 * One version's number, message and author, without the body: v2 GET /pages/{page-id}/versions/{version-number}
 * (operationId getPageVersionDetails, scope `read:page:confluence`, response DetailedVersion with `number`,
 * `authorId`, `message`; openapi-v2.v3.json, read 2026-12-01) [unverified live]. A 404 throws NotFound.
 */
export async function getVersionDetails(
  pageId: string,
  version: number,
  as: As,
): Promise<{ version: number; message: string; authorId: string }> {
  const res = await request(as)(route`/wiki/api/v2/pages/${pageId}/versions/${version}`, {
    headers: { Accept: 'application/json' },
  });
  check(res, `page ${pageId} version ${version} details`);
  const v = (await res.json()) as { number?: unknown; message?: unknown; authorId?: unknown };
  if (typeof v?.number !== 'number') {
    throw new ConfluenceError(`page ${pageId} version ${version} details: response has no version number`);
  }
  return {
    version: v.number,
    message: typeof v.message === 'string' ? v.message : '',
    authorId: typeof v.authorId === 'string' ? v.authorId : '',
  };
}

export async function getCurrent(pageId: string, as: As): Promise<PageVersion> {
  const res = await request(as)(route`/wiki/api/v2/pages/${pageId}?body-format=storage`, {
    headers: { Accept: 'application/json' },
  });
  check(res, `page ${pageId}`);
  return toPageVersion(pageId, (await res.json()) as PageResponse);
}

/**
 * Restores `version` as a new latest version. Keeps the current title (`restoreTitle: false`). Returns
 * the new version's number and its author from the response's `by` (docs/spikes.md S2): for an app
 * restore that is the app's own account, `authorType: 'app'`.
 */
export async function restoreVersion(
  pageId: string,
  version: number,
  message: string,
  as: As,
): Promise<{ newVersion: number; authorId?: string; authorType?: string }> {
  const res = await request(as)(route`/wiki/rest/api/content/${pageId}/version`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      operationKey: 'restore',
      params: { versionNumber: version, message, restoreTitle: false },
    }),
  });
  check(res, `restore page ${pageId} to v${version}`);
  const body = (await res.json()) as { number?: number; by?: { accountId?: unknown; accountType?: unknown } };
  if (typeof body?.number !== 'number') {
    throw new ConfluenceError(`restore page ${pageId}: response has no version number`);
  }
  const authorId = typeof body.by?.accountId === 'string' && body.by.accountId ? body.by.accountId : undefined;
  const authorType = typeof body.by?.accountType === 'string' ? body.by.accountType : undefined;
  return { newVersion: body.number, ...(authorId ? { authorId } : {}), ...(authorType ? { authorType } : {}) };
}

/**
 * Writes `storage` as version `baseVersion + 1`, so a write based on a stale version cannot land as a
 * newer one. A 409 is thrown as `Conflict`. PageUpdate requires the title, so the caller passes the
 * current one to keep it.
 */
export async function updatePage(
  pageId: string,
  storage: string,
  baseVersion: number,
  message: string,
  as: 'user',
  title: string,
): Promise<{ newVersion: number; authorId?: string }> {
  const res = await request(as)(route`/wiki/api/v2/pages/${pageId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      id: pageId,
      status: 'current',
      title,
      body: { representation: 'storage', value: storage },
      version: { number: baseVersion + 1, message },
    }),
  });
  check(res, `update page ${pageId} from v${baseVersion}`);
  const v = ((await res.json()) as PageResponse)?.version;
  if (typeof v?.number !== 'number') {
    throw new ConfluenceError(`update page ${pageId}: response has no version number`);
  }
  return { newVersion: v.number, authorId: v.authorId };
}

/**
 * Adds a top-level footer comment to a page. `storage` is the comment body in storage format. Returns its
 * id, and its version number when the response carries one (FooterCommentModel `version.number`).
 */
export async function createFooterComment(
  pageId: string,
  storage: string,
  as: 'app',
): Promise<{ id: string; version?: number }> {
  const res = await request(as)(route`/wiki/api/v2/footer-comments`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ pageId, body: { representation: 'storage', value: storage } }),
  });
  check(res, `comment on page ${pageId}`);
  const body = (await res.json()) as { id?: unknown; version?: { number?: unknown } };
  const id = body?.id;
  if (typeof id !== 'string' && typeof id !== 'number') {
    throw new ConfluenceError(`comment on page ${pageId}: response has no comment id`);
  }
  const version = body.version?.number;
  return { id: String(id), ...(typeof version === 'number' ? { version } : {}) };
}

/**
 * Replaces the body of a footer comment: v2 PUT /wiki/api/v2/footer-comments/{comment-id}, body
 * UpdateFooterCommentModel `{ version { number }, body { representation, value } }`, where the number is one
 * higher than the comment's current version. Scope `write:comment:confluence`, the one creating it needs
 * (`x-atlassian-oauth2-scopes` in openapi-v2.v3.json); no read scope, so the caller passes the version it
 * knows. A stale version answers 409 [doc says a mismatch is refused; unverified live].
 */
export async function updateFooterComment(
  commentId: string,
  storage: string,
  version: number,
  as: 'app',
): Promise<{ version: number }> {
  const res = await request(as)(route`/wiki/api/v2/footer-comments/${commentId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ version: { number: version }, body: { representation: 'storage', value: storage } }),
  });
  check(res, `update comment ${commentId}`);
  const n = ((await res.json()) as { version?: { number?: unknown } })?.version?.number;
  return { version: typeof n === 'number' ? n : version };
}

/** Creates a page in a space, as the invoking user. With no parent given it lands under the space home page (live, 5.2.0). */
export async function createPage(spaceId: string, title: string, storage: string): Promise<{ id: string }> {
  const res = await api.asUser().requestConfluence(route`/wiki/api/v2/pages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ spaceId, status: 'current', title, body: { representation: 'storage', value: storage } }),
  });
  check(res, `create page in space ${spaceId}`);
  const id = ((await res.json()) as { id?: unknown })?.id;
  if (typeof id !== 'string' && typeof id !== 'number') {
    throw new ConfluenceError(`create page in space ${spaceId}: response has no page id`);
  }
  return { id: String(id) };
}

/** Whether the space holds a page with exactly this title that the invoking user can see. */
export async function pageTitleTaken(spaceId: string, title: string): Promise<boolean> {
  const res = await api.asUser().requestConfluence(route`/wiki/api/v2/spaces/${spaceId}/pages?title=${title}&limit=5`, {
    headers: { Accept: 'application/json' },
  });
  check(res, `pages of space ${spaceId}`);
  const results = ((await res.json()) as { results?: Array<{ title?: unknown }> })?.results;
  return Array.isArray(results) && results.some((p) => p?.title === title);
}

/**
 * Title, web link and current version of a page as the invoking user sees it (v2 GET /pages/{id}, whose
 * response carries `version.number`, docs/spikes.md S1 bodies). Undefined when they cannot see it. The
 * version is left out when the response has none.
 */
export async function viewPage(
  pageId: string,
): Promise<{ title: string; webui?: string; version?: number } | undefined> {
  const res = await api.asUser().requestConfluence(route`/wiki/api/v2/pages/${pageId}`, {
    headers: { Accept: 'application/json' },
  });
  if (res.status === 403 || res.status === 404) return undefined;
  if (!res.ok) throw new ConfluenceError(`view check for page ${pageId} failed with HTTP ${res.status}`, res.status);
  const p = (await res.json()) as { title?: string; _links?: { webui?: string }; version?: { number?: unknown } };
  const version = p.version?.number;
  return {
    title: String(p.title ?? ''),
    webui: p._links?.webui,
    ...(typeof version === 'number' && Number.isInteger(version) ? { version } : {}),
  };
}

/** Longest name put in a version message. */
const MAX_NAME_CHARS = 100;

/**
 * The calling user's display name (public name when there is none): v1 GET /wiki/rest/api/user/current,
 * scope `read:confluence-user`, the call isSiteAdmin makes. Undefined when the response names no one; a
 * failure throws. Used in the version message of an approved proposal.
 */
export async function currentUserName(): Promise<string | undefined> {
  const res = await api.asUser().requestConfluence(route`/wiki/rest/api/user/current`, {
    headers: { Accept: 'application/json' },
  });
  check(res, 'current user');
  const u = (await res.json()) as { displayName?: unknown; publicName?: unknown };
  for (const n of [u?.displayName, u?.publicName]) {
    if (typeof n === 'string' && n.trim() !== '') return n.trim().slice(0, MAX_NAME_CHARS);
  }
  return undefined;
}

/** Whether the invoking user can see the page. 403 and 404 both mean no; anything else is an error. */
export async function canView(pageId: string): Promise<boolean> {
  return (await viewPage(pageId)) !== undefined;
}

export type Operation = { operation: string; targetType: string };

/**
 * The invoking user's permitted operations (v2 "Get permitted operations"). Empty when the user cannot
 * see the target (the API answers 404, or 403), and when the body is malformed: never grant by guess.
 */
async function operations(url: Route, what: string): Promise<Operation[]> {
  const res = await api.asUser().requestConfluence(url, { headers: { Accept: 'application/json' } });
  if (res.status === 403 || res.status === 404) return [];
  if (!res.ok) throw new ConfluenceError(`${what} failed with HTTP ${res.status}`, res.status);
  const ops = ((await res.json()) as { operations?: unknown })?.operations;
  if (!Array.isArray(ops)) return [];
  return ops
    .filter((o): o is Operation => typeof o?.operation === 'string' && typeof o?.targetType === 'string')
    .map(({ operation, targetType }) => ({ operation, targetType }));
}

export const pageOperations = (pageId: string) =>
  operations(route`/wiki/api/v2/pages/${pageId}/operations`, `operations of page ${pageId}`);

export const spaceOperations = (spaceId: string) =>
  operations(route`/wiki/api/v2/spaces/${spaceId}/operations`, `operations of space ${spaceId}`);

/**
 * Whether the invoking user is a Confluence admin of the site: v1 current user with `expand=operations`
 * lists `administer` on `application` for them (needs `read:confluence-user`). The Cloud reference shows
 * the operations field but not that targetType; developers report it on the Atlassian developer
 * community [unverified live on this site]. Any failure throws, so a missing scope or an outage never
 * reads as yes or no.
 */
export async function isSiteAdmin(): Promise<boolean> {
  const res = await api.asUser().requestConfluence(route`/wiki/rest/api/user/current?expand=operations`, {
    headers: { Accept: 'application/json' },
  });
  check(res, 'current user');
  const ops = ((await res.json()) as { operations?: unknown })?.operations;
  return (
    Array.isArray(ops) &&
    ops.some((o) => o?.operation === 'administer' && o?.targetType === 'application')
  );
}

/** The numeric id (as a string) of a space key, looked up as the invoking user. */
export async function spaceIdByKey(key: string): Promise<string | undefined> {
  const res = await api.asUser().requestConfluence(route`/wiki/api/v2/spaces?keys=${key}`, {
    headers: { Accept: 'application/json' },
  });
  check(res, `space ${key}`);
  const id = ((await res.json()) as { results?: Array<{ id?: unknown }> })?.results?.[0]?.id;
  return id === undefined || id === null ? undefined : String(id);
}

/** Space ids per spaces call: well under the endpoint's page size, so one call answers a batch. */
const SPACES_PER_CALL = 100;

/**
 * Key and name of each space, by id, as the invoking user sees them. Spaces they cannot view, and ids that
 * are not numeric (never sent), are left out. One call per SPACES_PER_CALL ids; a failed call throws.
 */
export async function spacesById(ids: string[]): Promise<Map<string, { key: string; name: string }>> {
  const wanted = [...new Set(ids)].filter((id) => /^\d{1,20}$/.test(id));
  const out = new Map<string, { key: string; name: string }>();
  for (let i = 0; i < wanted.length; i += SPACES_PER_CALL) {
    const batch = wanted.slice(i, i + SPACES_PER_CALL);
    // The ids are digits only (checked above), so the path needs no encoding; `route` would encode the commas.
    const res = await api
      .asUser()
      .requestConfluence(assumeTrustedRoute(`/wiki/api/v2/spaces?ids=${batch.join(',')}&limit=${batch.length}`), {
        headers: { Accept: 'application/json' },
      });
    check(res, 'spaces by id');
    const results = ((await res.json()) as { results?: unknown })?.results;
    if (!Array.isArray(results)) continue;
    for (const r of results as Array<{ id?: unknown; key?: unknown; name?: unknown } | null>) {
      const id = r?.id;
      if ((typeof id !== 'string' && typeof id !== 'number') || typeof r?.key !== 'string' || r.key === '') continue;
      out.set(String(id), { key: r.key, name: typeof r.name === 'string' ? r.name : r.key });
    }
  }
  return out;
}
