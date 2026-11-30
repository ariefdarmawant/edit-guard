import * as confluence from '../confluence/client';
import { Conflict, ConfluenceError, isNotWritten, isRefusal } from '../confluence/client';
import { lossSummary } from '../score/summary';
import { scoreEdit, type DamageReport } from '../score/damage';
import { realSleep, retrier, type Sleep } from '../guard/retry';
import { createKvsStore, type Incident, type IncidentStore } from '../store/incidents';
import { createUiHandlers, type UiClient } from '../ui/resolvers';

/*
 * The MCP tools (`rovo:mcp` module `edit-guard-mcp`): get-page, safe-update-page, list-flagged-edits,
 * restore-page. Every Confluence call runs as the calling user, so an agent can never read or change
 * more than its user can. Results are small JSON for the agent; errors are `{ status, message }`, and a
 * page the user cannot view is answered as not found, with no title, excerpt or note.
 */

export type McpClient = UiClient & Pick<typeof confluence, 'updatePage' | 'spaceIdByKey'>;

export type McpDeps = {
  client: McpClient;
  store: IncidentStore;
  sleep?: Sleep;
  now?: () => number;
};

/** Who called the tool, from the action's context. */
export type Caller = { accountId?: string };

/** get-page returns at most this many characters of storage, flagged `truncated`, instead of failing. */
export const MAX_STORAGE_CHARS = 200_000;
/** The agent's stated reason is kept up to this many characters. */
export const MAX_REASON_CHARS = 500;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
/** Tool calls are interactive: retry transient read failures briefly, then let the agent decide. */
const WAIT_BUDGET_MS = 3_000;
const VIEW_CHECKS_IN_PARALLEL = 10;
/** list-flagged-edits reads at most this many pages of `limit` incidents looking for visible ones. */
const MAX_LIST_READS = 5;

/** Version message of every write the tool makes. Not the restore prefix, so the trigger scores it. */
export const AGENT_EDIT_MESSAGE = 'Edited by an AI agent through Edit Guard';
export const AGENT_CONFIRMED_MESSAGE = `${AGENT_EDIT_MESSAGE} (destructive change confirmed by the agent)`;

type Failure = {
  status: 'invalid' | 'not-found' | 'not-permitted' | 'rejected' | 'rate-limited' | 'unauthorized' | 'error';
  message: string;
};

export type GetPageResult =
  | {
      pageId: string;
      spaceId: string;
      title: string;
      version: number;
      storage: string;
      truncated: boolean;
      note?: string;
    }
  | Failure;

export type SafeUpdateResult =
  | { status: 'written'; version: number }
  /** Written, but not as baseVersion + 1: another edit landed after the read, and this write replaced it. */
  | { status: 'written-over-newer-edit'; version: number; expectedVersion: number; message: string }
  | {
      status: 'refused';
      level: DamageReport['level'];
      lost: DamageReport['lost'];
      textRemovedRatio: number;
      excerpt: string;
      summary: string;
      hint: string;
    }
  | { status: 'conflict'; currentVersion?: number; message: string }
  /** Written, but Edit Guard restored it (or is restoring it): the trigger saw the write without the intent. */
  | { status: 'auto-restored'; version: number; restoredVersion?: number; message: string }
  | Failure;

/**
 * No removed text or section titles: a list reaches the agent's context and transcripts, which outlive
 * Edit Guard's 90-day record. People read those in Edit Guard on the page or the space page.
 */
export type FlaggedEdit = {
  incidentId: string;
  pageId: string;
  spaceId: string;
  title: string;
  version: number;
  prevVersion: number;
  level: DamageReport['level'];
  lost: string;
  textRemovedRatio: number;
  status: Incident['status'];
  at: string;
  editorId: string;
  agentReason?: string;
  restoredVersion?: number;
  note?: string;
};

/** `more` is true when the read cap stopped the list before `limit` rows the user can view were found. */
export type ListResult = { edits: FlaggedEdit[]; more?: true } | Failure;

export type RestoreResult =
  | { status: 'restored'; message: string; restoredVersion?: number }
  | {
      status:
        | 'changed-since'
        | 'busy'
        | 'not-allowed'
        | 'not-found'
        | 'not-permitted'
        | 'conflict'
        | 'unknown-user'
        | 'error';
      message: string;
    };

export const MESSAGES = {
  badPageId: 'pageId must be the numeric id of a Confluence page.',
  badUpdate: 'Pass pageId, storage (the full new body in storage format) and baseVersion (the version number get-page returned).',
  notFound: 'No such page, or you cannot view it.',
  noEditRight: 'You do not have permission to edit this page.',
  truncated: `The body is longer than ${MAX_STORAGE_CHARS} characters and was cut. Do not write it back with safe-update-page.`,
  conflict: 'The page changed since you read it. Read it again with get-page and redo your change on the new version.',
  rejected: 'Confluence rejected the new body. Check that storage is valid Confluence storage format.',
  needsApproval:
    'Confluence refused the write (HTTP 409). This space may require approval before publishing, which an agent cannot do here.',
  uncertain:
    'Confluence did not confirm the write. It may or may not have landed: read the page with get-page before trying again.',
  error: 'Edit Guard could not reach Confluence. Try again in a moment.',
  rateLimited: 'Confluence is rate limiting requests. Wait a minute, then read the page with get-page and try again.',
  unauthorized:
    'Confluence did not accept the sign-in for this call. Re-authenticate the Edit Guard MCP connection (for example with /mcp in Claude Code), then try again.',
  autoRestored: (version: number, restoredVersion?: number) =>
    restoredVersion === undefined
      ? `The change was written as version ${version}, but Edit Guard recorded it without your reason and is restoring the page to the version before it. Check the page with get-page, and ask a person to review it in the space's Edit Guard list.`
      : `The change was written as version ${version}, but Edit Guard restored the page to the version before it (version ${restoredVersion}). Ask a person to review it in the space's Edit Guard list.`,
  writtenOverNewerEdit: (version: number, expected: number) =>
    `The change was written as version ${version}, not ${expected}: someone else edited the page after you read it, ` +
    'and your body replaced their edit. Read the page with get-page, and compare the versions in the page history ' +
    'to check nothing from that edit was lost.',
  noSpace: 'No such space, or you cannot view it.',
  noIncident: 'Edit Guard has no record of that edit, or you cannot view its page.',
  noUser:
    'Edit Guard could not tell which user is calling, so nothing was changed. Sign in to the Edit Guard MCP connection again, then retry.',
  hint: (summary: string) =>
    `This change would remove ${summary}, so it was not written. If that is intended, call safe-update-page again ` +
    'with confirm_destructive: true and a reason saying why; the reason is recorded in the space review list for ' +
    'people to check. Otherwise read the page again with get-page and make a smaller change.',
} as const;

const str = (v: unknown): string | undefined =>
  typeof v === 'string' && v !== '' ? v : typeof v === 'number' ? String(v) : undefined;
const pageIdOf = (v: unknown): string | undefined => {
  const s = str(v)?.trim();
  return s && /^\d{1,20}$/.test(s) ? s : undefined;
};
const versionOf = (v: unknown): number | undefined => {
  const n = typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v) : v;
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 ? n : undefined;
};
const clampLimit = (v: unknown): number => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n > 0 ? Math.min(n, MAX_LIMIT) : DEFAULT_LIMIT;
};

/** One structured line per tool call: ids and outcomes only, never bodies, excerpts, reasons or tokens. */
const logLine = (line: Record<string, unknown>) => console.log(JSON.stringify(line));
function logError(action: string, pageId: string | undefined, err: unknown) {
  console.error(
    JSON.stringify({
      action,
      pageId,
      result: 'error',
      errorKind: err instanceof Error ? err.name : typeof err,
      status: err instanceof ConfluenceError ? err.status : undefined,
    }),
  );
}

/** A read or write failure the agent can act on: rate limited, signed out, or anything else. */
function failureOf(e: unknown, otherwise: string): Failure {
  const status = e instanceof ConfluenceError ? e.status : undefined;
  if (status === 429) return { status: 'rate-limited', message: MESSAGES.rateLimited };
  if (status === 401) return { status: 'unauthorized', message: MESSAGES.unauthorized };
  return { status: 'error', message: otherwise };
}

const notWritten = isNotWritten;

function toFlaggedEdit(i: Incident, title: string): FlaggedEdit {
  return {
    incidentId: i.id,
    pageId: i.pageId,
    spaceId: i.spaceId,
    title,
    version: i.version,
    prevVersion: i.prevVersion,
    level: i.report.level,
    lost: lossSummary(i.report),
    textRemovedRatio: Math.round(i.report.textRemovedRatio * 1000) / 1000,
    status: i.status,
    at: i.at,
    editorId: i.editorId,
    ...(i.agentReason !== undefined ? { agentReason: i.agentReason } : {}),
    ...(i.restoredVersion !== undefined ? { restoredVersion: i.restoredVersion } : {}),
    ...(i.note !== undefined ? { note: i.note } : {}),
  };
}

async function mapInBatches<T, R>(items: T[], size: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) out.push(...(await Promise.all(items.slice(i, i + size).map(fn))));
  return out;
}

export type GetPageInput = { pageId?: unknown };
export type SafeUpdateInput = {
  pageId?: unknown;
  storage?: unknown;
  baseVersion?: unknown;
  confirm_destructive?: unknown;
  reason?: unknown;
};
export type ListInput = { spaceId?: unknown; limit?: unknown };
export type RestoreInput = { incidentId?: unknown };

export function createMcpActions(deps: McpDeps) {
  const { client, store } = deps;
  const now = deps.now ?? Date.now;
  const read = () => retrier(deps.sleep ?? realSleep, WAIT_BUDGET_MS);
  const ui = createUiHandlers({ client, store, sleep: deps.sleep, now });

  /** The page as the user sees it now; undefined when they cannot view it. Other failures throw. */
  async function current(pageId: string) {
    try {
      return await read()(() => client.getCurrent(pageId, 'user'));
    } catch (e) {
      if (isRefusal(e)) return undefined;
      throw e;
    }
  }

  async function get_page(input: GetPageInput): Promise<GetPageResult> {
    const pageId = pageIdOf(input?.pageId);
    if (!pageId) return { status: 'invalid', message: MESSAGES.badPageId };
    let page;
    try {
      page = await current(pageId);
    } catch (e) {
      logError('mcp-get-page', pageId, e);
      return failureOf(e, MESSAGES.error);
    }
    if (!page) {
      logLine({ action: 'mcp-get-page', pageId, result: 'not-found' });
      return { status: 'not-found', message: MESSAGES.notFound };
    }
    const truncated = page.storage.length > MAX_STORAGE_CHARS;
    logLine({ action: 'mcp-get-page', pageId, version: page.version, result: 'ok', truncated });
    return {
      pageId: page.pageId,
      spaceId: page.spaceId,
      title: page.title,
      version: page.version,
      storage: truncated ? page.storage.slice(0, MAX_STORAGE_CHARS) : page.storage,
      truncated,
      ...(truncated ? { note: MESSAGES.truncated } : {}),
    };
  }

  /**
   * Writes the new body only if it scores "ignore" against the current version, or the agent confirms a
   * destructive change with a reason. A confirmed write stores its intent before the PUT, so the trigger
   * records it with the reason and never auto-restores it, whichever of the two records it first.
   */
  async function safe_update_page(input: SafeUpdateInput, caller: Caller = {}): Promise<SafeUpdateResult> {
    const pageId = pageIdOf(input?.pageId);
    const baseVersion = versionOf(input?.baseVersion);
    const storage = input?.storage;
    if (!pageId || baseVersion === undefined || typeof storage !== 'string') {
      return { status: 'invalid', message: MESSAGES.badUpdate };
    }
    const confirm = input.confirm_destructive === true || input.confirm_destructive === 'true';
    const reason = typeof input.reason === 'string' ? input.reason.trim().slice(0, MAX_REASON_CHARS) : '';
    const line = (result: string, extra: Record<string, unknown> = {}) =>
      logLine({ action: 'mcp-safe-update', pageId, baseVersion, result, caller: caller.accountId ? 'known' : 'unknown', ...extra });

    let cur;
    try {
      cur = await current(pageId);
    } catch (e) {
      logError('mcp-safe-update', pageId, e);
      return failureOf(e, MESSAGES.error);
    }
    if (!cur) {
      line('not-found');
      return { status: 'not-found', message: MESSAGES.notFound };
    }
    if (cur.version !== baseVersion) {
      line('conflict', { currentVersion: cur.version });
      return { status: 'conflict', currentVersion: cur.version, message: MESSAGES.conflict };
    }

    let settings;
    try {
      settings = await store.getSettings(cur.spaceId);
    } catch (e) {
      logError('mcp-safe-update', pageId, e);
      return { status: 'error', message: MESSAGES.error };
    }
    const report = scoreEdit(cur.storage, storage, settings.sensitivity);
    const destructive = report.level !== 'ignore';
    if (destructive && !(confirm && reason)) {
      line('refused', { level: report.level, confirm });
      const summary = lossSummary(report);
      return {
        status: 'refused',
        level: report.level,
        lost: report.lost,
        textRemovedRatio: Math.round(report.textRemovedRatio * 1000) / 1000,
        excerpt: report.excerpt,
        summary,
        hint: MESSAGES.hint(summary),
      };
    }

    const id = `${pageId}:${baseVersion + 1}`;
    const intent = { reason, accountId: caller.accountId, baseVersion, report, at: new Date(now()).toISOString() };
    if (destructive) {
      // Before the write. Without it the trigger would auto-restore the write, so no intent, no write.
      try {
        await store.putIntent(id, intent);
      } catch (e) {
        logError('mcp-safe-update-intent', pageId, e);
        return { status: 'error', message: MESSAGES.error };
      }
    }
    const dropIntent = () => store.deleteIntent(id).catch(() => undefined);

    let written: { newVersion: number; authorId?: string };
    try {
      written = await client.updatePage(
        pageId,
        storage,
        baseVersion,
        destructive ? AGENT_CONFIRMED_MESSAGE : AGENT_EDIT_MESSAGE,
        'user',
        cur.title,
      );
    } catch (e) {
      // Keep the intent after a failure that may still land: the trigger then records it with the reason.
      if (destructive && notWritten(e)) await dropIntent();
      if (isRefusal(e)) {
        line('not-permitted');
        return { status: 'not-permitted', message: MESSAGES.noEditRight };
      }
      const status = e instanceof ConfluenceError ? e.status : undefined;
      if (status === 429 || status === 401) {
        line(status === 429 ? 'rate-limited' : 'unauthorized');
        return failureOf(e, MESSAGES.error);
      }
      if (notWritten(e)) {
        // The v2 spec documents 409 for spaces that need approval before publishing, not for a stale
        // version, so the status alone does not say which happened: the page's version does.
        const latest = await current(pageId).catch(() => undefined);
        if (latest && latest.version !== baseVersion) {
          line('conflict', { currentVersion: latest.version });
          return { status: 'conflict', currentVersion: latest.version, message: MESSAGES.conflict };
        }
        line('rejected', { status });
        return { status: 'rejected', message: e instanceof Conflict ? MESSAGES.needsApproval : MESSAGES.rejected };
      }
      logError('mcp-safe-update', pageId, e);
      return { status: 'error', message: MESSAGES.uncertain };
    }

    const version = written.newVersion;
    const overNewerEdit = version !== baseVersion + 1;
    if (overNewerEdit) {
      // A v2 PUT names its version, so this should not happen. If it does, the intent and the incident
      // must follow the version that was written, or the trigger would not find the reason.
      console.error(
        JSON.stringify({ action: 'mcp-safe-update', pageId, result: 'unexpected-version', expected: baseVersion + 1, got: version }),
      );
      if (destructive) {
        await store.putIntent(`${pageId}:${version}`, intent).catch((e) => logError('mcp-safe-update-intent', pageId, e));
        await dropIntent();
      }
    }
    const realId = `${pageId}:${version}`;
    let restored: { restoredVersion?: number } | undefined;
    if (destructive) {
      const incident: Incident = {
        id: realId,
        pageId,
        spaceId: cur.spaceId,
        version,
        // The version just before the write: restoring it never undoes an edit that landed in between.
        prevVersion: version - 1,
        editorId: caller.accountId ?? written.authorId ?? '',
        at: new Date(now()).toISOString(),
        report,
        status: 'open',
        agentReason: reason,
      };
      try {
        if (!(await store.put(incident))) {
          // The trigger recorded it first. It had the intent, so the reason is normally there already.
          // Without it, the trigger treated the write as anyone's: a wipe is then restored, or being restored.
          const existing = await store.get(incident.id);
          if (existing && existing.agentReason === undefined) {
            await store.update(incident.id, { agentReason: reason });
            const restoring =
              existing.status === 'open' && existing.report.level === 'wipe' && settings.autoRestore;
            if (existing.status === 'auto-restored' || existing.status === 'restored' || restoring) {
              restored = { restoredVersion: existing.restoredVersion };
            }
          }
        }
        await store.deleteIntent(realId).catch(() => undefined);
      } catch (e) {
        // The page is written; the intent stays, so the trigger still records the reason.
        logError('mcp-safe-update-record', pageId, e);
      }
    }
    if (restored) {
      line('auto-restored', { version, level: report.level, restoredVersion: restored.restoredVersion });
      return {
        status: 'auto-restored',
        version,
        ...(restored.restoredVersion !== undefined ? { restoredVersion: restored.restoredVersion } : {}),
        message: MESSAGES.autoRestored(version, restored.restoredVersion),
      };
    }
    if (overNewerEdit) {
      line('written-over-newer-edit', { version, level: report.level });
      return {
        status: 'written-over-newer-edit',
        version,
        expectedVersion: baseVersion + 1,
        message: MESSAGES.writtenOverNewerEdit(version, baseVersion + 1),
      };
    }
    line('written', { version, level: report.level });
    return { status: 'written', version };
  }

  /**
   * Newest first, only pages the user can view. Reads `limit` incidents at a time and checks each page
   * once, until `limit` visible rows are found, the incidents run out, or MAX_LIST_READS reads are done.
   */
  async function list_flagged_edits(input: ListInput): Promise<ListResult> {
    const limit = clampLimit(input?.limit);
    const raw = str(input?.spaceId)?.trim();
    let scope: { spaceId?: string } = {};
    try {
      if (raw) {
        const spaceId = /^\d+$/.test(raw) ? raw : await client.spaceIdByKey(raw);
        if (!spaceId) return { status: 'not-found', message: MESSAGES.noSpace };
        scope = { spaceId };
      }
    } catch (e) {
      if (isRefusal(e)) return { status: 'not-found', message: MESSAGES.noSpace };
      logError('mcp-list-flagged', undefined, e);
      return failureOf(e, MESSAGES.error);
    }

    const views = new Map<string, { title: string } | undefined>();
    const seen = new Set<string>();
    const edits: FlaggedEdit[] = [];
    let cursor: string | undefined;
    let reads = 0;
    try {
      do {
        const page = await store.listPage(scope, limit, cursor);
        cursor = page.cursor;
        reads++;
        const fresh = page.incidents.filter((i) => !seen.has(i.id));
        fresh.forEach((i) => seen.add(i.id));
        const unchecked = [...new Set(fresh.map((i) => i.pageId))].filter((id) => !views.has(id));
        for (const [id, view] of await mapInBatches(unchecked, VIEW_CHECKS_IN_PARALLEL, async (id) => {
          try {
            return [id, await client.viewPage(id)] as const;
          } catch (e) {
            // Fail closed: leave the page out rather than show what the user may not see.
            logError('mcp-list-view-check', id, e);
            return [id, undefined] as const;
          }
        })) {
          views.set(id, view);
        }
        for (const i of fresh) {
          const view = views.get(i.pageId);
          if (view && edits.length < limit) edits.push(toFlaggedEdit(i, view.title));
        }
      } while (edits.length < limit && cursor !== undefined && reads < MAX_LIST_READS);
    } catch (e) {
      logError('mcp-list-flagged', undefined, e);
      return failureOf(e, MESSAGES.error);
    }
    const more = edits.length < limit && cursor !== undefined;
    logLine({ action: 'mcp-list-flagged', space: raw ? 'given' : 'all', listed: edits.length, reads, more });
    return more ? { edits, more: true } : { edits };
  }

  /** The same restore as the Restore button (claim, latest-version check, status write), as the user. */
  async function restore_page(input: RestoreInput, caller: Caller = {}): Promise<RestoreResult> {
    const id = typeof input?.incidentId === 'string' ? input.incidentId.trim() : '';
    const notFound = { status: 'not-found', message: MESSAGES.noIncident } as const;
    let i: Incident | undefined;
    let out;
    try {
      i = id ? await store.get(id) : undefined;
      if (!i) return notFound;
      // Before anything about the incident is returned: a page the user cannot view is not found.
      if (!(await client.viewPage(i.pageId))) {
        logLine({ action: 'mcp-restore', result: 'not-found' });
        return notFound;
      }
      out = await ui.restore({ incidentId: i.id }, { pageId: i.pageId }, { accountId: caller.accountId });
      if (out.status === 'restored') {
        const restoredVersion = (await store.get(i.id))?.restoredVersion;
        return { status: 'restored', message: out.message, restoredVersion };
      }
    } catch (e) {
      logError('mcp-restore', i?.pageId, e);
      return { status: 'error', message: MESSAGES.error };
    }
    if (out.status === 'kept' || out.status === 'dismissed') return { status: 'error', message: MESSAGES.error };
    if (out.status === 'unknown-user') return { status: out.status, message: MESSAGES.noUser };
    return { status: out.status, message: out.message };
  }

  return { get_page, safe_update_page, list_flagged_edits, restore_page };
}

/* Forge wiring: one function per action. Only the declared inputs are read from the payload, which also
 * carries a contextToken (docs/spikes.md S4); the payload itself is never logged or stored. */

type ActionContext = { principal?: { accountId?: unknown } };
type Payload = Record<string, unknown> | undefined;

let actions: ReturnType<typeof createMcpActions> | undefined;
const live = () => (actions ??= createMcpActions({ client: confluence, store: createKvsStore() }));

export const mcpGetPage = (payload: Payload) => live().get_page({ pageId: payload?.pageId });

export const mcpSafeUpdatePage = (payload: Payload, context?: ActionContext) =>
  live().safe_update_page(
    {
      pageId: payload?.pageId,
      storage: payload?.storage,
      baseVersion: payload?.baseVersion,
      confirm_destructive: payload?.confirm_destructive,
      reason: payload?.reason,
    },
    { accountId: str(context?.principal?.accountId) },
  );

export const mcpListFlaggedEdits = (payload: Payload) =>
  live().list_flagged_edits({ spaceId: payload?.spaceId, limit: payload?.limit });

export const mcpRestorePage = (payload: Payload, context?: ActionContext) =>
  live().restore_page({ incidentId: payload?.incidentId }, { accountId: str(context?.principal?.accountId) });
