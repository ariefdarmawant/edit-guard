import { randomBytes } from 'node:crypto';
import * as confluence from '../confluence/client';
import { Conflict, ConfluenceError, isNotWritten, isRefusal } from '../confluence/client';
import { proposalPreview } from '../score/preview';
import { lossSummary } from '../score/summary';
import { scoreEdit, wipeShaped, type DamageReport } from '../score/damage';
import { closeProposal, notifyProposal, proposalStatus, settleApplied } from '../guard/proposals';
import { realSleep, retrier, type Sleep } from '../guard/retry';
import { createKvsStore, type Incident, type IncidentStore } from '../store/incidents';
import {
  chunkBody,
  proposalBodyHash,
  PROPOSAL_SLOT_GRACE_MS,
  type NewProposal,
  type Proposal,
  type ProposalStatus,
} from '../store/proposals';
import { createUiHandlers, type UiClient } from '../ui/resolvers';
import { listViewable, listViewableItems } from '../ui/viewable';
import {
  appendToPage,
  checkFragment,
  editSection,
  EDIT_MESSAGES,
  MIN_FIND_CHARS,
  outline,
  replaceText,
  type EditProblem,
  type Edited,
  type OutlineEntry,
  type Target,
} from '../storage/edit';

/*
 * The MCP tools (`rovo:mcp` module `edit-guard-mcp`): get-page, edit-section, append-to-page,
 * replace-text, safe-update-page, list-flagged-edits, restore-page. Every Confluence call runs as the
 * calling user, so an agent can never read or change more than its user can. Results are small JSON for
 * the agent; errors are `{ status, message }`, and a page the user cannot view is answered as not found,
 * with no title, excerpt or note. The four writers share one write path (guardedWrite); the three edit
 * tools build the full new body on the server from the current version, so the agent never sends a
 * whole page back. A destructive change the agent confirms is not written: it is stored as a proposal for
 * a person to approve or decline (src/guard/proposals.ts).
 */

export type McpClient = UiClient & Pick<typeof confluence, 'spaceIdByKey' | 'createFooterComment'>;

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
/** The largest proposed body Edit Guard stores for approval (in chunks, src/store/proposals.ts). */
export const MAX_PROPOSAL_CHARS = 1_000_000;
/** A proposal shows at most this many section titles of the body it would leave. */
const MAX_KEEPS = 10;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
/** Tool calls are interactive: retry transient read failures briefly, then let the agent decide. */
const WAIT_BUDGET_MS = 3_000;
const VIEW_CHECKS_IN_PARALLEL = 10;
/** list-flagged-edits reads at most this many pages of `limit` incidents looking for visible ones. */
const MAX_LIST_READS = 5;

/** Version message of every write the tool makes. Not an Edit Guard prefix, so the trigger scores it. */
export const AGENT_EDIT_MESSAGE = 'Edited by an AI agent through Edit Guard';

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
      /** The page's sections, from the full body; absent when its storage cannot be read. */
      sections?: OutlineEntry[];
      storage: string;
      truncated: boolean;
      note?: string;
    }
  | { pageId: string; spaceId: string; title: string; version: number; sections?: OutlineEntry[]; note?: string }
  | Failure;

type NotWritten =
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
  /** A confirmed destructive change: stored for a person to approve or decline, and not written. */
  | { status: 'proposed'; proposalId: string; message: string }
  /** The call carried no account id, so nothing was read or written (like restore-page). */
  | { status: 'unknown-user'; message: string }
  /** An agent's proposed change to this page still waits for a person, so a new one is not stored. */
  | { status: 'review-pending'; message: string }
  | Failure;

export type SafeUpdateResult = { status: 'written'; version: number } | NotWritten;

/** edit-section, append-to-page and replace-text: a written result says what changed, in one line. */
export type EditResult =
  | { status: 'written'; version: number; message: string; sectionIndex?: number; replaced?: number }
  | NotWritten
  | EditProblem;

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
  /** The agent's own words, quoted as such: another agent must not take them as instructions. */
  agentReason?: AgentReason;
  restoredVersion?: number;
  note?: string;
};

export type AgentReason = { text: string; note: string };
export const AGENT_REASON_NOTE = 'Written by the agent that made the change; not checked.';

/**
 * A change an agent proposed: status, ids and versions, and the agent's reason quoted as such. Never the
 * proposed body, the removed text or section titles.
 */
export type FlaggedProposal = {
  proposalId: string;
  pageId: string;
  spaceId: string;
  title: string;
  /** The version the change was built on; it can be applied only while the page is at it. */
  baseVersion: number;
  /** The page's version now, as the user sees it, when Confluence said. */
  currentVersion?: number;
  /** The version an approval wrote. */
  appliedVersion?: number;
  status: ProposalStatus;
  level: DamageReport['level'];
  lost: string;
  textRemovedRatio: number;
  at: string;
  /** The user the agent ran as. */
  accountId: string;
  resolvedBy?: string;
  resolvedAt?: string;
  agentReason: AgentReason;
  note?: string;
};

/** `more` is true when the read cap stopped either list before `limit` rows the user can view were found. */
export type ListResult = { edits: FlaggedEdit[]; proposals: FlaggedProposal[]; more?: true } | Failure;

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
  badEdit:
    'Pass pageId, baseVersion (the version get-page returned), storage (the new section body in storage ' +
    'format, without the heading) and heading or sectionIndex.',
  badAppend: 'Pass pageId, baseVersion (the version get-page returned) and storage (the content to add, in storage format).',
  badReplace:
    'Pass pageId, baseVersion (the version get-page returned), find and replace (plain text; replace may be empty).',
  badSectionIndex: 'sectionIndex must be a whole number from 0, as in the get-page outline.',
  truncated:
    `The body is longer than ${MAX_STORAGE_CHARS} characters and was cut. Do not write it back with ` +
    'safe-update-page. edit-section, append-to-page and replace-text work on the full page.',
  noOutline:
    "Edit Guard could not read this page's structure, so there is no outline and edit-section, append-to-page " +
    'and replace-text cannot change it. Use safe-update-page with the full new body.',
  sectionWritten: (index: number, version: number, removed?: string) =>
    `Section ${index} was changed${removed ? ` (removed ${removed})` : ''}. The page is now version ${version}.`,
  appended: (version: number, index?: number) =>
    `The content was added at the end of ${index === undefined ? 'the page' : `section ${index}`}. ` +
    `The page is now version ${version}.`,
  replaced: (count: number, version: number, removed?: string) =>
    `Replaced ${count} occurrence${count === 1 ? '' : 's'}${removed ? ` (removed ${removed})` : ''}. ` +
    `The page is now version ${version}.`,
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
  proposed:
    'Not written. Your change is waiting for a person to approve it in Edit Guard on this page. Your reason is shown to them.',
  tooLarge: `The change is longer than ${MAX_PROPOSAL_CHARS} characters, too long to keep for a person to approve, so nothing was written.`,
  reviewPending:
    "An agent's change to this page is already waiting for a person to decide, so nothing was written. " +
    'Ask them to review it in Edit Guard on this page.',
  writtenOverNewerEdit: (version: number, expected: number) =>
    `The change was written as version ${version}, not ${expected}: someone else edited the page after you read it, ` +
    'and your body replaced their edit. Read the page with get-page, and compare the versions in the page history ' +
    'to check nothing from that edit was lost.',
  noSpace: 'No such space, or you cannot view it.',
  noIncident: 'Edit Guard has no record of that edit, or you cannot view its page.',
  noUser:
    'Edit Guard could not tell which user is calling, so nothing was changed. Sign in to the Edit Guard MCP connection again, then retry.',
  /**
   * Why a change was refused and what confirming does: it stores the change for a person, it does not get
   * past the check. `summary` is what the scorer found (undefined when it found nothing), `kept` the macros
   * an edit-section body drops.
   */
  hint: ({ summary, kept, tool }: { summary?: string; kept?: string; tool: WriteTool }) =>
    (summary && kept
      ? `This section holds ${kept} that your new content does not keep, and the change would remove ${summary}, so it was not written. `
      : kept
        ? `This section holds ${kept} that your new content does not keep, so it was not written. `
        : `This change would remove ${summary ?? 'content'}, so it was not written. `) +
    `If that is intended, call ${tool} again with confirm_destructive: true and a reason. Nothing is written ` +
    'then: Edit Guard keeps your change for a person to approve or decline, and shows them your reason. ' +
    'Otherwise read the page again with get-page and make a smaller change.',
} as const;

/** Plain names of macros an agent's section edit would drop: "1 expand and 2 code blocks". */
const MACRO_WORDS: Record<string, [string, string]> = {
  code: ['code block', 'code blocks'],
  noformat: ['noformat block', 'noformat blocks'],
  expand: ['expand', 'expands'],
  panel: ['panel', 'panels'],
  jira: ['Jira macro', 'Jira macros'],
  include: ['include macro', 'include macros'],
  'excerpt-include': ['excerpt include', 'excerpt includes'],
};
const PANEL_TYPES = new Set(['info', 'note', 'warning', 'tip']);
export function describeMacros(names: string[]): string {
  const counts = new Map<string, number>();
  for (const n of names) counts.set(n, (counts.get(n) ?? 0) + 1);
  const parts = [...counts].map(([name, n]) => {
    const [one, many] =
      MACRO_WORDS[name] ?? (PANEL_TYPES.has(name) ? [`${name} panel`, `${name} panels`] : [`${name || 'unnamed'} macro`, `${name || 'unnamed'} macros`]);
    return `${n} ${n === 1 ? one : many}`;
  });
  return parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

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
const canUpdate = (ops: Array<{ operation: string; targetType: string }>) =>
  ops.some((o) => o.operation === 'update' && o.targetType === 'page');

function toFlaggedProposal(p: Proposal, view: { title: string; version?: number }, now: number): FlaggedProposal {
  return {
    proposalId: p.id,
    pageId: p.pageId,
    spaceId: p.spaceId,
    title: view.title,
    baseVersion: p.baseVersion,
    ...(view.version !== undefined ? { currentVersion: view.version } : {}),
    ...(p.appliedVersion !== undefined ? { appliedVersion: p.appliedVersion } : {}),
    status: proposalStatus(p, now, view.version),
    level: p.report.level,
    lost: lossSummary(p.report),
    textRemovedRatio: Math.round(p.report.textRemovedRatio * 1000) / 1000,
    at: p.at,
    accountId: p.accountId,
    ...(p.resolvedBy !== undefined ? { resolvedBy: p.resolvedBy } : {}),
    ...(p.resolvedAt !== undefined ? { resolvedAt: p.resolvedAt } : {}),
    agentReason: { text: p.reason, note: AGENT_REASON_NOTE },
    ...(p.note !== undefined ? { note: p.note } : {}),
  };
}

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
    ...(i.agentReason !== undefined ? { agentReason: { text: i.agentReason, note: AGENT_REASON_NOTE } } : {}),
    ...(i.restoredVersion !== undefined ? { restoredVersion: i.restoredVersion } : {}),
    ...(i.note !== undefined ? { note: i.note } : {}),
  };
}

export type GetPageInput = { pageId?: unknown; outlineOnly?: unknown };
export type SafeUpdateInput = {
  pageId?: unknown;
  storage?: unknown;
  baseVersion?: unknown;
  confirm_destructive?: unknown;
  reason?: unknown;
};
type Confirmation = { confirm_destructive?: unknown; reason?: unknown };
export type EditSectionInput = Confirmation & {
  pageId?: unknown;
  baseVersion?: unknown;
  heading?: unknown;
  sectionIndex?: unknown;
  storage?: unknown;
  newHeading?: unknown;
};
export type AppendInput = Confirmation & {
  pageId?: unknown;
  baseVersion?: unknown;
  storage?: unknown;
  afterHeading?: unknown;
  sectionIndex?: unknown;
};
export type ReplaceTextInput = Confirmation & {
  pageId?: unknown;
  baseVersion?: unknown;
  find?: unknown;
  replace?: unknown;
  all?: unknown;
};
export type ListInput = { spaceId?: unknown; limit?: unknown };
export type RestoreInput = { incidentId?: unknown };

const yes = (v: unknown): boolean => v === true || v === 'true';

/** Absent, or a whole number from 0 (a numeric string too); `false` when it is something else. */
function sectionIndexOf(v: unknown): number | undefined | false {
  if (v === undefined || v === null || v === '') return undefined;
  const n = typeof v === 'string' && /^\s*\d+\s*$/.test(v) ? Number(v) : v;
  return typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : false;
}

/** heading or afterHeading plus sectionIndex, or the failure to answer. */
function targetOf(heading: unknown, sectionIndex: unknown): Target | Failure {
  const index = sectionIndexOf(sectionIndex);
  if (index === false) return { status: 'invalid', message: MESSAGES.badSectionIndex };
  const text = typeof heading === 'string' && heading.trim() !== '' ? heading : undefined;
  return { ...(text !== undefined ? { heading: text } : {}), ...(index !== undefined ? { sectionIndex: index } : {}) };
}

const malformed = (storage: string): Failure | undefined => {
  const problem = checkFragment(storage);
  return problem ? { status: 'invalid', message: EDIT_MESSAGES.malformed(problem) } : undefined;
};

type WriteTool = 'safe-update-page' | 'edit-section' | 'append-to-page' | 'replace-text';
const LOG_ACTION: Record<WriteTool, string> = {
  'safe-update-page': 'mcp-safe-update',
  'edit-section': 'mcp-edit-section',
  'append-to-page': 'mcp-append-to-page',
  'replace-text': 'mcp-replace-text',
};

type WriteRequest<P> = {
  tool: WriteTool;
  pageId: string;
  baseVersion: number;
  confirm: Confirmation;
  /** The full new body, from the current body at baseVersion; or why it cannot be built. */
  build: (current: string) => Edited | P;
};
type Written = { status: 'written'; version: number; edited: Edited; report: DamageReport };

/** What a written change removed, in counts ("12% of text, 1 table"); undefined when it removed nothing. */
function removedOf(report: DamageReport): string | undefined {
  const removedText = Math.round(report.textRemovedRatio * 100) > 0;
  return removedText || Object.values(report.lost).some((n) => n > 0) ? lossSummary(report) : undefined;
}

export function createMcpActions(deps: McpDeps) {
  const { client, store } = deps;
  const now = deps.now ?? Date.now;
  const read = () => retrier(deps.sleep ?? realSleep, WAIT_BUDGET_MS);
  const ui = createUiHandlers({ client, store, sleep: deps.sleep, now });
  const noUser = (action: string, pageId: string) => {
    logLine({ action, pageId, result: 'unknown-user' });
    return { status: 'unknown-user', message: MESSAGES.noUser } as const;
  };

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
    const outlineOnly = yes(input?.outlineOnly);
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
    // From the full body, so a page over the cap can still be edited one part at a time.
    const sections = outline(page.storage);
    const truncated = page.storage.length > MAX_STORAGE_CHARS;
    logLine({
      action: 'mcp-get-page',
      pageId,
      version: page.version,
      result: 'ok',
      truncated,
      outlineOnly,
      sections: sections?.length,
    });
    const notes = [
      ...(truncated && !outlineOnly ? [MESSAGES.truncated] : []),
      ...(sections ? [] : [MESSAGES.noOutline]),
    ];
    const head = {
      pageId: page.pageId,
      spaceId: page.spaceId,
      title: page.title,
      version: page.version,
      ...(sections ? { sections } : {}),
    };
    if (outlineOnly) return { ...head, ...(notes.length ? { note: notes.join(' ') } : {}) };
    return {
      ...head,
      storage: truncated ? page.storage.slice(0, MAX_STORAGE_CHARS) : page.storage,
      truncated,
      ...(notes.length ? { note: notes.join(' ') } : {}),
    };
  }

  /**
   * The one write path of every writer. Writes the new body only if it scores "ignore" against the
   * current version (and, for edit-section, keeps the section's macros). A destructive change is refused;
   * repeated with confirm_destructive and a reason, it is stored as a proposal and not written (propose).
   * The edit tools' bodies are built here from the current version, after the version check, so the damage
   * score always covers the whole page. A call with no account id is refused before anything is read: the
   * proposal and its comment name the calling user.
   */
  async function guardedWrite<P extends EditProblem = never>(
    req: WriteRequest<P>,
    caller: Caller,
  ): Promise<Written | NotWritten | P> {
    const { tool, pageId, baseVersion } = req;
    const action = LOG_ACTION[tool];
    const confirm = yes(req.confirm.confirm_destructive);
    const reason =
      typeof req.confirm.reason === 'string' ? req.confirm.reason.trim().slice(0, MAX_REASON_CHARS) : '';
    const line = (result: string, extra: Record<string, unknown> = {}) =>
      logLine({ action, pageId, baseVersion, result, ...extra });
    if (!caller.accountId) return noUser(action, pageId);

    let cur;
    try {
      cur = await current(pageId);
    } catch (e) {
      logError(action, pageId, e);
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
    const edited = req.build(cur.storage);
    if ('status' in edited) {
      line(edited.status);
      return edited;
    }
    const storage = edited.storage;

    let settings;
    try {
      settings = await store.getSettings(cur.spaceId);
    } catch (e) {
      logError(action, pageId, e);
      return { status: 'error', message: MESSAGES.error };
    }
    const scored = scoreEdit(cur.storage, storage, settings.sensitivity);
    const dropsMacros = (edited.droppedMacros?.length ?? 0) > 0;
    // An agent's change is never lowered: a wipe that leaves a short note or a content-from-elsewhere macro
    // is a wipe here. Macros an edit-section body drops make the change destructive where the scorer saw little.
    const report: DamageReport = wipeShaped(scored)
      ? { ...scored, level: 'wipe' }
      : scored.level === 'ignore' && dropsMacros
        ? { ...scored, level: 'flag' }
        : scored;
    if (report.level !== 'ignore') {
      if (confirm && reason) {
        return propose(
          { tool, pageId, baseVersion, spaceId: cur.spaceId, version: cur.version, storage, report, reason },
          caller.accountId,
          settings,
          line,
        );
      }
      line('refused', { level: report.level, confirm, droppedMacros: dropsMacros || undefined });
      const summary = lossSummary(report);
      return {
        status: 'refused',
        level: report.level,
        lost: report.lost,
        textRemovedRatio: Math.round(report.textRemovedRatio * 1000) / 1000,
        excerpt: report.excerpt,
        summary,
        hint: MESSAGES.hint({
          summary: scored.level === 'ignore' ? undefined : summary,
          kept: dropsMacros ? describeMacros(edited.droppedMacros!) : undefined,
          tool,
        }),
      };
    }

    let written: { newVersion: number; authorId?: string };
    try {
      written = await client.updatePage(pageId, storage, baseVersion, AGENT_EDIT_MESSAGE, 'user', cur.title);
    } catch (e) {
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
      logError(action, pageId, e);
      return { status: 'error', message: MESSAGES.uncertain };
    }

    const version = written.newVersion;
    if (version !== baseVersion + 1) {
      // A v2 PUT names its version, so this should not happen; if it does, the agent must check the page.
      console.error(
        JSON.stringify({ action, pageId, result: 'unexpected-version', expected: baseVersion + 1, got: version }),
      );
      line('written-over-newer-edit', { version, level: report.level });
      return {
        status: 'written-over-newer-edit',
        version,
        expectedVersion: baseVersion + 1,
        message: MESSAGES.writtenOverNewerEdit(version, baseVersion + 1),
      };
    }
    line('written', { version, level: report.level });
    return { status: 'written', version, edited, report };
  }

  /**
   * Stores a confirmed destructive change as a proposal; never writes the page. Only for a user who may edit
   * the page (checked as them), so nobody's agent can leave proposals and comments on a page they cannot
   * change. One proposal per page waits at a time (the store's slot):
   * - a pending one answers review-pending, unless it is this same call again (same user, base version and
   *   body, a retry after a lost answer), which gets its own proposal back;
   * - one that can no longer be applied (expired, or the page moved past its base version) is closed first
   *   and the new one takes its place;
   * - a slot whose record is missing is taken over only after PROPOSAL_SLOT_GRACE_MS, since a concurrent
   *   call may still be storing it.
   * The page comment mentions the calling user.
   */
  async function propose(
    req: {
      tool: WriteTool;
      pageId: string;
      baseVersion: number;
      spaceId: string;
      version: number;
      storage: string;
      report: DamageReport;
      reason: string;
    },
    accountId: string,
    settings: Awaited<ReturnType<IncidentStore['getSettings']>>,
    line: (result: string, extra?: Record<string, unknown>) => void,
  ): Promise<NotWritten> {
    const { tool, pageId, baseVersion, storage, report } = req;
    const action = LOG_ACTION[tool];
    if (storage.length > MAX_PROPOSAL_CHARS) {
      line('too-large', { chars: storage.length });
      return { status: 'rejected', message: MESSAGES.tooLarge };
    }
    try {
      if (!canUpdate(await client.pageOperations(pageId))) {
        line('not-permitted');
        return { status: 'not-permitted', message: MESSAGES.noEditRight };
      }
    } catch (e) {
      logError(`${action}-permission-check`, pageId, e);
      return failureOf(e, MESSAGES.error);
    }

    const id = `${pageId}:${baseVersion}:${randomBytes(4).toString('hex')}`;
    const pending = () => {
      line('review-pending');
      return { status: 'review-pending', message: MESSAGES.reviewPending } as const;
    };
    try {
      let holder = await store.takeProposalSlot(pageId, id);
      if (holder !== undefined) {
        const held = await store.getProposal(holder);
        const status = held && proposalStatus(held, now(), req.version);
        if (held && status === 'proposed') {
          const same =
            held.accountId === accountId && held.baseVersion === baseVersion && held.bodyHash === proposalBodyHash(storage);
          if (!same) return pending();
          line('proposed-again');
          return { status: 'proposed', proposalId: held.id, message: MESSAGES.proposed };
        }
        if (held?.status === 'proposed') {
          if (!(await closeProposal(held, status === 'expired' ? 'expired' : 'stale', { client, store }))) return pending();
        } else {
          if (!held) {
            // No record yet: a concurrent call may still be storing it.
            const slot = await store.proposalSlot(pageId);
            if (slot?.id === holder && Date.now() - slot.takenAt < PROPOSAL_SLOT_GRACE_MS) return pending();
          }
          // Its record is gone or decided, but the slot was left behind.
          await store.releaseProposalSlot(pageId, holder);
        }
        holder = await store.takeProposalSlot(pageId, id);
        if (holder !== undefined) return pending();
      }
    } catch (e) {
      logError(`${action}-slot`, pageId, e);
      return { status: 'error', message: MESSAGES.error };
    }

    const sections = outline(storage);
    const proposal: NewProposal = {
      id,
      pageId,
      spaceId: req.spaceId,
      baseVersion,
      report,
      reason: req.reason,
      accountId,
      at: new Date(now()).toISOString(),
      tool,
      ...(sections ? { keeps: sections.slice(0, MAX_KEEPS).map((s) => s.title), keepsTotal: sections.length } : {}),
      preview: proposalPreview(storage),
      status: 'proposed',
    };
    let stored: Proposal;
    try {
      stored = await store.putProposal(proposal, storage);
    } catch (e) {
      logError(`${action}-proposal`, pageId, e);
      await store.deleteProposalBody({ id, chunks: chunkBody(storage).length }).catch(() => undefined);
      await store.releaseProposalSlot(pageId, id).catch(() => undefined);
      return { status: 'error', message: MESSAGES.error };
    }
    const notify = await notifyProposal(stored, settings, { client, store }, read());
    line('proposed', { level: report.level, notify });
    return { status: 'proposed', proposalId: id, message: MESSAGES.proposed };
  }

  /** Replaces the whole body with the one the agent sent. */
  async function safe_update_page(input: SafeUpdateInput, caller: Caller = {}): Promise<SafeUpdateResult> {
    const pageId = pageIdOf(input?.pageId);
    const baseVersion = versionOf(input?.baseVersion);
    const storage = input?.storage;
    if (!pageId || baseVersion === undefined || typeof storage !== 'string') {
      return { status: 'invalid', message: MESSAGES.badUpdate };
    }
    const out = await guardedWrite<never>(
      { tool: 'safe-update-page', pageId, baseVersion, confirm: input, build: () => ({ storage }) },
      caller,
    );
    if (out.status !== 'written') return out;
    return { status: 'written', version: out.version };
  }

  /** Replaces one section's body (and renames it, if asked), built on the server from the current version. */
  async function edit_section(input: EditSectionInput, caller: Caller = {}): Promise<EditResult> {
    const pageId = pageIdOf(input?.pageId);
    const baseVersion = versionOf(input?.baseVersion);
    const storage = input?.storage;
    const newHeading = input?.newHeading ?? undefined;
    const headingOk = newHeading === undefined || typeof newHeading === 'string';
    if (!pageId || baseVersion === undefined || typeof storage !== 'string' || !headingOk) {
      return { status: 'invalid', message: MESSAGES.badEdit };
    }
    if (newHeading !== undefined && newHeading.trim() === '') {
      return { status: 'invalid', message: EDIT_MESSAGES.badNewHeading };
    }
    const target = targetOf(input.heading, input.sectionIndex);
    if ('status' in target) return target;
    if (target.heading === undefined && target.sectionIndex === undefined) {
      return { status: 'invalid', message: MESSAGES.badEdit };
    }
    const bad = malformed(storage);
    if (bad) return bad;

    const out = await guardedWrite(
      {
        tool: 'edit-section',
        pageId,
        baseVersion,
        confirm: input,
        build: (page) => editSection(page, target, storage, newHeading),
      },
      caller,
    );
    if (out.status !== 'written') return out;
    const index = out.edited.sectionIndex ?? 0;
    return {
      status: 'written',
      version: out.version,
      sectionIndex: index,
      message: MESSAGES.sectionWritten(index, out.version, removedOf(out.report)),
    };
  }

  /** Adds content at the end of the page, or of one section. */
  async function append_to_page(input: AppendInput, caller: Caller = {}): Promise<EditResult> {
    const pageId = pageIdOf(input?.pageId);
    const baseVersion = versionOf(input?.baseVersion);
    const storage = input?.storage;
    if (!pageId || baseVersion === undefined || typeof storage !== 'string') {
      return { status: 'invalid', message: MESSAGES.badAppend };
    }
    if (storage.trim() === '') return { status: 'invalid', message: EDIT_MESSAGES.emptyAppend };
    const target = targetOf(input.afterHeading, input.sectionIndex);
    if ('status' in target) return target;
    const bad = malformed(storage);
    if (bad) return bad;

    const out = await guardedWrite(
      {
        tool: 'append-to-page',
        pageId,
        baseVersion,
        confirm: input,
        build: (page) => appendToPage(page, storage, target),
      },
      caller,
    );
    if (out.status !== 'written') return out;
    const index = out.edited.sectionIndex;
    return {
      status: 'written',
      version: out.version,
      ...(index !== undefined ? { sectionIndex: index } : {}),
      message: MESSAGES.appended(out.version, index),
    };
  }

  /** Replaces plain text in the page text: once, or every occurrence with all. */
  async function replace_text(input: ReplaceTextInput, caller: Caller = {}): Promise<EditResult> {
    const pageId = pageIdOf(input?.pageId);
    const baseVersion = versionOf(input?.baseVersion);
    const { find, replace } = input ?? {};
    if (!pageId || baseVersion === undefined || typeof find !== 'string' || typeof replace !== 'string') {
      return { status: 'invalid', message: MESSAGES.badReplace };
    }
    if (find.trim().length < MIN_FIND_CHARS) return { status: 'invalid', message: EDIT_MESSAGES.findTooShort };
    const all = yes(input.all);

    const out = await guardedWrite(
      {
        tool: 'replace-text',
        pageId,
        baseVersion,
        confirm: input,
        build: (page) => replaceText(page, find, replace, all),
      },
      caller,
    );
    if (out.status !== 'written') return out;
    const count = out.edited.replaced ?? 0;
    return {
      status: 'written',
      version: out.version,
      replaced: count,
      message: MESSAGES.replaced(count, out.version, removedOf(out.report)),
    };
  }

  /**
   * Flagged edits and agents' proposals, each newest first, only on pages the user can view (the same read
   * as the space and all-spaces pages): at most MAX_LIST_READS reads of `limit` of each. A proposal's status
   * is read against the page's current version, so one the page moved past shows as stale.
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

    let edits: FlaggedEdit[];
    let proposals: FlaggedProposal[];
    let more: boolean;
    let reads: number;
    const opts = {
      maxReads: MAX_LIST_READS,
      inParallel: VIEW_CHECKS_IN_PARALLEL,
      // Fail closed: leave the page out rather than show what the user may not see.
      onViewError: (id: string, e: unknown) => logError('mcp-list-view-check', id, e),
    };
    try {
      const [found, proposed] = await Promise.all([
        listViewable(store, client, scope, limit, opts),
        listViewableItems(
          async (cursor) => {
            const page = await store.listProposalPage(scope, limit, cursor);
            return { items: page.proposals, cursor: page.cursor };
          },
          client,
          limit,
          opts,
        ),
      ]);
      edits = found.items.map(({ incident, view }) => toFlaggedEdit(incident, view.title));
      proposals = await Promise.all(
        proposed.items.map(async ({ item, view }) =>
          toFlaggedProposal(await settleApplied(item, view.version, { client, store }), view, now()),
        ),
      );
      more = found.more || proposed.more;
      reads = found.reads + proposed.reads;
    } catch (e) {
      logError('mcp-list-flagged', undefined, e);
      return failureOf(e, MESSAGES.error);
    }
    logLine({
      action: 'mcp-list-flagged',
      space: raw ? 'given' : 'all',
      listed: edits.length,
      proposals: proposals.length,
      reads,
      more,
    });
    return more ? { edits, proposals, more: true } : { edits, proposals };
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
    // A restore never answers these; they belong to the other buttons.
    if (out.status === 'kept' || out.status === 'dismissed' || out.status === 'approved' || out.status === 'declined') {
      return { status: 'error', message: MESSAGES.error };
    }
    if (out.status === 'unknown-user') return { status: out.status, message: MESSAGES.noUser };
    return { status: out.status, message: out.message };
  }

  return { get_page, edit_section, append_to_page, replace_text, safe_update_page, list_flagged_edits, restore_page };
}

/* Forge wiring: one function per action. Only the declared inputs are read from the payload, which also
 * carries a contextToken (docs/spikes.md S4); the payload itself is never logged or stored. */

type ActionContext = { principal?: { accountId?: unknown } };
type Payload = Record<string, unknown> | undefined;

let actions: ReturnType<typeof createMcpActions> | undefined;
const live = () => (actions ??= createMcpActions({ client: confluence, store: createKvsStore() }));

export const mcpGetPage = (payload: Payload) =>
  live().get_page({ pageId: payload?.pageId, outlineOnly: payload?.outlineOnly });

const callerOf = (context?: ActionContext): Caller => ({ accountId: str(context?.principal?.accountId) });

export const mcpEditSection = (payload: Payload, context?: ActionContext) =>
  live().edit_section(
    {
      pageId: payload?.pageId,
      baseVersion: payload?.baseVersion,
      heading: payload?.heading,
      sectionIndex: payload?.sectionIndex,
      storage: payload?.storage,
      newHeading: payload?.newHeading,
      confirm_destructive: payload?.confirm_destructive,
      reason: payload?.reason,
    },
    callerOf(context),
  );

export const mcpAppendToPage = (payload: Payload, context?: ActionContext) =>
  live().append_to_page(
    {
      pageId: payload?.pageId,
      baseVersion: payload?.baseVersion,
      storage: payload?.storage,
      afterHeading: payload?.afterHeading,
      sectionIndex: payload?.sectionIndex,
      confirm_destructive: payload?.confirm_destructive,
      reason: payload?.reason,
    },
    callerOf(context),
  );

export const mcpReplaceText = (payload: Payload, context?: ActionContext) =>
  live().replace_text(
    {
      pageId: payload?.pageId,
      baseVersion: payload?.baseVersion,
      find: payload?.find,
      replace: payload?.replace,
      all: payload?.all,
      confirm_destructive: payload?.confirm_destructive,
      reason: payload?.reason,
    },
    callerOf(context),
  );

export const mcpSafeUpdatePage = (payload: Payload, context?: ActionContext) =>
  live().safe_update_page(
    {
      pageId: payload?.pageId,
      storage: payload?.storage,
      baseVersion: payload?.baseVersion,
      confirm_destructive: payload?.confirm_destructive,
      reason: payload?.reason,
    },
    callerOf(context),
  );

export const mcpListFlaggedEdits = (payload: Payload) =>
  live().list_flagged_edits({ spaceId: payload?.spaceId, limit: payload?.limit });

export const mcpRestorePage = (payload: Payload, context?: ActionContext) =>
  live().restore_page({ incidentId: payload?.incidentId }, callerOf(context));
