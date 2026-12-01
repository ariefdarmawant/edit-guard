import Resolver from '@forge/resolver';
import * as confluence from '../confluence/client';
import { Conflict, ConfluenceError, isNotWritten, isRefusal, type Operation } from '../confluence/client';
import { appendToComment, FOLLOW_UP_TIMEOUT_MS } from '../guard/comment-update';
import { followUpLine, type FollowUp, type ProposalFollowUp } from '../guard/notify';
import {
  APPROVE_MARKER_TTL_SECONDS,
  approveMessage,
  closeProposal,
  followUpProposal,
  landedApproval,
  PROPOSAL_ID,
  proposalKey,
  proposalStatus,
  recordApproved,
  releaseProposal,
  settleApplied,
} from '../guard/proposals';
import { keepIncident, keepMessage, lossSummary, restoreIfLatest } from '../guard/restore';
import { realSleep, retrier, type Retry, type Sleep } from '../guard/retry';
import type { Level } from '../score/damage';
import type { ProposalPreview } from '../score/preview';
import {
  createKvsStore,
  type Incident,
  type IncidentStatus,
  type IncidentStore,
  messageHash,
  type ResolvedSettings,
  type SpaceSettings,
} from '../store/incidents';
import type { Proposal, ProposalStatus } from '../store/proposals';
// Bundled into the function: the same four pages scripts/seed-demo.ts creates.
import demoData from '../../scripts/demo-pages.json';
import { listViewable, listViewableItems, type PageView } from './viewable';

export { keepMessage, FOLLOW_UP_TIMEOUT_MS };

/*
 * Resolvers for the page byline item, the space page and the all-spaces page. Every Confluence call is
 * made as the person using the UI (docs/spikes.md, Task 5 carry-over: no app-side read before an as-user
 * restore). Which page or space a call may touch comes from the Forge context, never from the payload:
 * `Scope`.
 */

/** Module key of the all-spaces page (`confluence:globalPage` in manifest.yml). */
export const ALL_SPACES_PAGE_KEY = 'edit-guard-all-spaces';

export type UiClient = Pick<
  typeof confluence,
  | 'getCurrent'
  | 'restoreVersion'
  | 'viewPage'
  | 'pageOperations'
  | 'spaceOperations'
  | 'isSiteAdmin'
  | 'pageTitleTaken'
  | 'createPage'
  | 'spacesById'
  | 'updateFooterComment'
  | 'createFooterComment'
  | 'updatePage'
  | 'currentUserName'
  | 'getVersionDetails'
>;

export type DemoPage = { title: string; body: string };

export type UiDeps = {
  client: UiClient;
  store: IncidentStore;
  now?: () => number;
  sleep?: Sleep;
  /** The demo pages to add; the bundled scripts/demo-pages.json by default. */
  demoPages?: readonly DemoPage[];
  /** How long a button waits for the comment update after its action (FOLLOW_UP_TIMEOUT_MS by default). */
  followUpTimeoutMs?: number;
};

/**
 * Where the call comes from: the byline of one page, the space page of one space, or the all-spaces page,
 * which may act on any incident whose page the user can view (checked as the user on every action).
 */
export type Scope = { pageId?: string; spaceId?: string; allSpaces?: true };

/** Who makes the call: the signed-in user (or the user behind an agent). Recorded for the audit trail. */
export type Actor = { accountId?: string };

export type PageStatus = {
  /** Incidents that still need a decision, newest first. */
  open: Incident[];
  /** The page's latest incident, when Edit Guard restored it automatically less than a day ago. */
  lastAuto?: Incident;
  /** What people restored, kept or dismissed on this page in the last day, newest decision first (at most 3). */
  recent?: Incident[];
  /** Agents' changes waiting for a person (or that the page moved past, `stale`), newest first. */
  proposals?: ProposalRow[];
  /** Proposals approved, declined or found stale in the last day, newest first (at most 3). */
  recentProposals?: ProposalRow[];
};

/**
 * A proposal as the UI shows it, on a page the user can view. `status` is read against the page's current
 * version (src/guard/proposals.ts proposalStatus). `canDecide` is the user's edit right on the page, checked
 * as them, for a proposal still waiting; absent for a decided one.
 */
export type ProposalRow = {
  id: string;
  pageId: string;
  spaceId: string;
  title: string;
  url?: string;
  /** The user the agent ran as. */
  accountId: string;
  at: string;
  baseVersion: number;
  appliedVersion?: number;
  status: ProposalStatus;
  level: Level;
  lost: string;
  removedHeadings: string[];
  excerpt: string;
  keeps?: string[];
  keepsTotal?: number;
  /** What the proposed page would say; absent once decided and on proposals stored before it existed. */
  preview?: ProposalPreview;
  reason: string;
  resolvedBy?: string;
  resolvedAt?: string;
  note?: string;
  canDecide?: boolean;
  spaceKey?: string;
  spaceName?: string;
};

export type ActionStatus =
  | 'restored'
  | 'kept'
  | 'dismissed'
  | 'approved'
  | 'declined'
  | 'changed-since'
  | 'busy'
  | 'not-found'
  | 'not-permitted'
  | 'not-allowed'
  | 'conflict'
  /** The call carried no account id, so a write could not be bound to its author (src/guard/markers.ts). */
  | 'unknown-user'
  | 'error';

/**
 * Outcome of a button, with the sentence the UI shows for it. Deliberately no incident: the caller may
 * not be able to view the page, and the record holds its removed text. The UI reloads its own view.
 */
export type ActionResult = { status: ActionStatus; message: string };

/** One row of the space list. Only pages the person can view are listed at all. */
export type SpaceRow = {
  id: string;
  pageId: string;
  title: string;
  url?: string;
  excerpt: string;
  /** Titles of the sections the edit removed (at most 5); empty once resolved or for older records. */
  removedHeadings: string[];
  editorId: string;
  at: string;
  version: number;
  prevVersion: number;
  /** The version a restore created, for "Put back version 4 as version 6". */
  restoredVersion?: number;
  level: Level;
  lost: string;
  status: IncidentStatus;
  note?: string;
  /** Why an AI agent made this change on purpose (safe-update-page). */
  agentReason?: string;
  /** The edit replaced the page with a short note (src/score/damage.ts). */
  stub?: true;
  /** The edit replaced the page with a macro that shows content from elsewhere (src/score/damage.ts). */
  elsewhere?: true;
  /** Account id of who restored, kept or dismissed the edit, and when. */
  resolvedBy?: string;
  resolvedAt?: string;
};

/** One row of the all-spaces list: a space list row, and the space it belongs to. */
export type AllSpacesRow = SpaceRow & {
  spaceId: string;
  /** Key and name of the space as the user sees it; absent when the lookup failed. */
  spaceKey?: string;
  spaceName?: string;
};

/** `more` is true when the read cap stopped the list before `limit` rows the user can view were found. */
export type AllSpacesList = { rows: AllSpacesRow[]; more?: true };

/** A space's settings in force, where they come from, the site default, and whether the user may change them. */
export type SettingsView = ResolvedSettings & { canEdit: boolean };
export type SaveResult = { ok: true; settings: SpaceSettings; message: string } | { ok: false; message: string };
/** "Use the site default" on the space page. */
export type ClearResult = { ok: boolean; message: string };
/** The site default for the Confluence admin page: `saved` false means the built-in default is in force. */
export type SiteSettingsView = { settings: SpaceSettings; saved: boolean; canEdit: boolean };

/** What "Add demo pages and turn on automatic restore" did. Titles are the demo pages' own, never page content. */
export type DemoResult = {
  status: 'done' | 'partial' | 'not-permitted' | 'error';
  message: string;
  created: string[];
  skipped: string[];
  failed: string[];
  /** What the button did to the space's auto-restore setting; absent when it was refused before that. */
  autoRestore?: 'turned-on' | 'already-on' | 'failed';
};

const AUTO_WINDOW_MS = 24 * 3_600_000;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
/** Parallel view checks per space list, so one list does not burst the user's rate limit. */
const VIEW_CHECKS_IN_PARALLEL = 10;
/** The all-spaces list reads at most this many pages of `limit` incidents looking for visible ones. */
const MAX_LIST_READS = 5;
const RECENT_DECISIONS = 3;
const NEEDS_DECISION: ReadonlySet<IncidentStatus> = new Set(['open', 'changed-since']);
const DECIDED: ReadonlySet<IncidentStatus> = new Set(['restored', 'kept', 'dismissed']);
const RESTORED: ReadonlySet<IncidentStatus> = new Set(['restored', 'auto-restored']);

export const MESSAGES = {
  busy: 'Edit Guard is restoring this page right now. Try again in a moment.',
  notFound: 'Edit Guard has no record of this edit here. Refresh to see the current list.',
  noEditRight: 'You need permission to edit this page to do that.',
  conflict: 'Someone else handled this edit a moment ago. Refresh to see what they chose.',
  error: 'Edit Guard could not reach Confluence. Try again in a moment.',
  noUser: 'Edit Guard could not tell who you are, so nothing was changed. Reload the page and try again.',
  restored: (i: Incident, restoredVersion: number) =>
    `Put back version ${i.prevVersion} as version ${restoredVersion}, so the page is as it was before edit ${i.version}. Reload the page to see it.`,
  restoreChanged:
    'The page has changed since this edit, so Edit Guard did not restore it. Compare the versions in the page history and restore by hand if needed.',
  restoreNotAllowed: 'This edit was already handled, so there is nothing to restore.',
  /** Same words as restoreChanged: Restore is never offered for such an edit, but a stale view may send it. */
  restoreChangedSince:
    'The page has changed since this edit, so Edit Guard cannot restore it. Compare the versions in the page history and restore by hand if needed.',
  kept: (i: Incident, keptVersion: number) =>
    `Edit ${i.version} is back on the page as version ${keptVersion}. Reload the page to see it.`,
  keepChanged:
    'The page has changed since Edit Guard restored it, so the edit was not put back. Use the page history if you still want it.',
  keepRaced:
    'Someone edited the page while Edit Guard was putting the edit back, so Edit Guard left their newer edit in place.',
  keepNotAllowed: 'Only an edit that Edit Guard restored can be kept.',
  dismissed: 'Dismissed. The page stays as it is.',
  dismissNotAllowed: 'This edit was already handled, so there is nothing to dismiss.',
  notAdmin: 'Only space admins can change Edit Guard settings.',
  notSiteAdmin: 'Only Confluence admins can change the site default.',
  siteSaved: 'Site default saved. Spaces without their own settings use it.',
  usingSiteDefault: 'This space now uses the site default.',
  permissionCheckFailed: 'Edit Guard could not check your permissions. Try again in a moment.',
  badSettings: 'Choose auto-restore on or off, when Edit Guard comments on the page, and a sensitivity of normal or strict.',
  saved: 'Settings saved.',
  demoNotAdmin: 'Only space admins can add the demo pages.',
  demoAdded: (titles: string[]) => `Added ${plural(titles.length, 'demo page')} to this space: ${titles.join(', ')}.`,
  demoAllThere: (n: number) => `The ${n} demo pages are already in this space, so nothing was added.`,
  demoSkipped: (titles: string[]) => `Already here, left as they are: ${titles.join(', ')}.`,
  demoFailed: (titles: string[]) => `Could not add: ${titles.join(', ')}. Try again in a moment.`,
  demoAutoRestoreOn: 'Edit Guard also turned on automatic restore in this space, so a wiped page is put back at once.',
  demoAutoRestoreAlreadyOn: 'Automatic restore is on in this space.',
  demoAutoRestoreFailed: 'Edit Guard could not turn on automatic restore. Turn it on in the settings below.',
  proposalNotFound: 'Edit Guard has no record of this proposal here. Refresh to see the current list.',
  approved: (version: number) => `Applied the agent's change as version ${version}. Reload the page to see it.`,
  declined: 'Declined. Nothing was written, and the page stays as it is.',
  proposalStale:
    'The page changed after the agent proposed this, so it cannot be applied. Ask the agent to read the page again.',
  proposalExpired: 'This proposal expired after 7 days, so it cannot be applied. Ask the agent to propose it again.',
  proposalBodyGone:
    'Edit Guard can no longer read the proposed change, so nothing was written. Ask the agent to propose it again.',
  proposalDecided: 'This proposal was already decided, so there is nothing to do.',
  alreadyApplied: (version: number) =>
    `The agent's change was already applied as version ${version}, so there is nothing to decline.`,
  approveRejected:
    'Confluence refused the change, so nothing was written. Ask the agent to read the page again and propose it again.',
  approveNeedsApproval:
    'Confluence refused the write (HTTP 409). This space may require approval before publishing, so nothing was written.',
} as const;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The byline item's title: risky edits and proposed changes waiting for a person, else the latest auto-restore. */
export function bylineTitle(s: Pick<PageStatus, 'open' | 'lastAuto' | 'proposals'>): string {
  const proposed = s.proposals?.length ?? 0;
  const parts = [
    ...(s.open.length ? [plural(s.open.length, 'risky edit')] : []),
    ...(proposed ? [plural(proposed, 'proposed change')] : []),
  ];
  if (parts.length) return `Edit Guard: ${parts.join(', ')}`;
  if (s.lastAuto) return 'Restored automatically';
  return 'Edit Guard';
}

/** A proposal row for a page the user can view. */
function toProposalRow(p: Proposal, view: PageView, now: number): ProposalRow {
  return {
    id: p.id,
    pageId: p.pageId,
    spaceId: p.spaceId,
    title: view.title,
    url: view.webui ? `/wiki${view.webui}` : undefined,
    accountId: p.accountId,
    at: p.at,
    baseVersion: p.baseVersion,
    ...(p.appliedVersion !== undefined ? { appliedVersion: p.appliedVersion } : {}),
    status: proposalStatus(p, now, view.version),
    level: p.report.level,
    lost: lossSummary(p.report),
    removedHeadings: p.report.removedHeadings ?? [],
    excerpt: p.report.excerpt,
    ...(p.keeps !== undefined ? { keeps: p.keeps, keepsTotal: p.keepsTotal } : {}),
    ...(p.preview !== undefined ? { preview: p.preview } : {}),
    reason: p.reason,
    ...(p.resolvedBy !== undefined ? { resolvedBy: p.resolvedBy } : {}),
    ...(p.resolvedAt !== undefined ? { resolvedAt: p.resolvedAt } : {}),
    ...(p.note !== undefined ? { note: p.note } : {}),
  };
}

/**
 * Statuses of a proposal a person can still act on, when its record is still `proposed`: waiting, or one
 * the page moved past (Decline only).
 */
const OPEN_PROPOSAL: ReadonlySet<ProposalStatus> = new Set(['proposed', 'stale']);
/** Ends shown under "Recent decisions". */
const ENDED_PROPOSAL: ReadonlySet<ProposalStatus> = new Set(['approved', 'declined', 'stale']);

const inScope = (i: Pick<Incident, 'pageId' | 'spaceId'>, s: Scope) =>
  (s.pageId !== undefined && i.pageId === s.pageId) || (s.spaceId !== undefined && i.spaceId === s.spaceId);

/** A row of the review lists, for a page the user can view. */
function toRow(i: Incident, view: PageView): SpaceRow {
  return {
    id: i.id,
    pageId: i.pageId,
    title: view.title,
    url: view.webui ? `/wiki${view.webui}` : undefined,
    excerpt: i.report.excerpt,
    removedHeadings: i.report.removedHeadings ?? [],
    editorId: i.editorId,
    at: i.at,
    version: i.version,
    prevVersion: i.prevVersion,
    restoredVersion: i.restoredVersion,
    level: i.report.level,
    lost: lossSummary(i.report),
    status: i.status,
    note: i.note,
    agentReason: i.agentReason,
    resolvedBy: i.resolvedBy,
    resolvedAt: i.resolvedAt,
    ...(i.report.stub ? { stub: true as const } : {}),
    ...(i.report.elsewhere ? { elsewhere: true as const } : {}),
  };
}

const can = (ops: Operation[], operation: string, targetType: string) =>
  ops.some((o) => o.operation === operation && o.targetType === targetType);

/** One structured line per button press. Ids and outcomes only: no titles, excerpts or e-mails. */
const logAction = (line: Record<string, unknown>) => console.log(JSON.stringify(line));

function logError(action: string, i: { pageId: string; version?: number } | undefined, err: unknown) {
  console.error(
    JSON.stringify({
      action,
      pageId: i?.pageId,
      version: i?.version,
      result: 'error',
      errorKind: err instanceof Error ? err.name : typeof err,
      status: err instanceof ConfluenceError ? err.status : undefined,
    }),
  );
}

function clampLimit(limit: unknown): number {
  const n = Math.floor(Number(limit));
  return Number.isFinite(n) && n > 0 ? Math.min(n, MAX_LIMIT) : DEFAULT_LIMIT;
}

async function mapInBatches<T, R>(items: T[], size: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) out.push(...(await Promise.all(items.slice(i, i + size).map(fn))));
  return out;
}

export function createUiHandlers(deps: UiDeps) {
  const { client, store } = deps;
  const now = deps.now ?? Date.now;

  /**
   * The incident when it exists, the caller's page or space covers it (any space from the all-spaces
   * page), and its page passes the as-user view check, like the rows of the lists: an incident on a page
   * the user cannot view is answered as not found, so not even its status or existence reaches them (a
   * restricted page in a space they can see included). A failed check throws (the UI says it could not
   * complete), so a Confluence outage never reads as "no record".
   */
  async function load(id: unknown, scope: Scope): Promise<Incident | undefined> {
    if (typeof id !== 'string' || id === '') return undefined;
    const i = await store.get(id);
    if (!i || !(scope.allSpaces || inScope(i, scope))) return undefined;
    try {
      return (await client.viewPage(i.pageId)) ? i : undefined;
    } catch (e) {
      logError('view-check', i, e);
      throw e;
    }
  }

  /**
   * Adds how the incident ended to the comment Edit Guard posted about it, as the app, in one line. Only
   * after a decision was recorded and its claim given back, and only when there is such a comment. Never
   * throws and never waits longer than the timeout (appendToComment).
   */
  async function followUp(i: Incident, f: FollowUp | undefined): Promise<void> {
    if (!f) return;
    await appendToComment(i.id, followUpLine(f), { client, store }, { pageId: i.pageId, version: i.version }, deps.followUpTimeoutMs);
  }

  const proposalFollowUp = async (p: Proposal, f: ProposalFollowUp | undefined) => {
    if (f) await followUpProposal(p, f, { client, store }, deps.followUpTimeoutMs);
  };

  /**
   * Runs an action under the incident's restore claim, shared with the trigger, so a person's click and
   * an auto-restore never act on the page at the same time. The claim goes back once `fn` returned or
   * Confluence refused (403/404). After any other failure a page write may still land, so the claim
   * stays until its TTL ends and a second click meanwhile answers busy instead of writing again. An
   * action that writes no page (`writesPage: false`) has nothing that can still land, so it always
   * gives the claim back.
   */
  async function underClaim(
    action: string,
    i: { id: string; pageId: string; version?: number },
    fn: () => Promise<ActionResult>,
    { writesPage }: { writesPage: boolean } = { writesPage: true },
  ): Promise<ActionResult> {
    const line = (result: string) => logAction({ action, pageId: i.pageId, version: i.version, result });
    if (!(await store.claimRestore(i.id))) {
      line('busy');
      return { status: 'busy', message: MESSAGES.busy };
    }
    const release = () => store.releaseRestore(i.id).catch(() => undefined);
    let r: ActionResult;
    try {
      r = await fn();
    } catch (e) {
      if (isRefusal(e)) {
        await release();
        line('not-permitted');
        return { status: 'not-permitted', message: MESSAGES.noEditRight };
      }
      if (!writesPage) await release();
      logError(action, i, e);
      return { status: 'error', message: MESSAGES.error };
    }
    await release();
    line(r.status);
    return r;
  }

  const noteOf = async (i: Incident) => (await store.get(i.id))?.note;

  const unknownUser = (action: string): ActionResult => {
    logAction({ action, result: 'unknown-user' });
    return { status: 'unknown-user', message: MESSAGES.noUser };
  };

  /**
   * The proposal when it exists, the caller's page or space covers it (any space from the all-spaces page),
   * and its page passes the as-user view check, like load(): otherwise not found, so nothing about it
   * reaches the user. A failed check throws.
   */
  async function loadProposal(id: unknown, scope: Scope): Promise<{ p: Proposal; view: PageView } | undefined> {
    if (typeof id !== 'string' || !PROPOSAL_ID.test(id)) return undefined;
    const p = await store.getProposal(id);
    if (!p || !(scope.allSpaces || inScope(p, scope))) return undefined;
    try {
      const view = await client.viewPage(p.pageId);
      return view ? { p, view } : undefined;
    } catch (e) {
      logError('view-check', { pageId: p.pageId, version: p.baseVersion }, e);
      throw e;
    }
  }

  /** Whether the user may edit the page, checked as them. A failed check reads as no (logged). */
  async function mayEdit(pageId: string, action: string): Promise<boolean> {
    try {
      return can(await client.pageOperations(pageId), 'update', 'page');
    } catch (e) {
      logError(action, { pageId }, e);
      return false;
    }
  }

  /** Proposal rows of pages the user can view, with their edit right on those still open. */
  async function proposalRows(listed: Array<{ item: Proposal; view: PageView }>): Promise<ProposalRow[]> {
    const items = await Promise.all(
      listed.map(async ({ item, view }) => ({ item: await settle(item, view.version), view })),
    );
    const rows = items.map(({ item, view }) => toProposalRow(item, view, now()));
    const isOpen = (k: number) => items[k].item.status === 'proposed' && OPEN_PROPOSAL.has(rows[k].status);
    const open = [...new Set(rows.filter((_r, k) => isOpen(k)).map((r) => r.pageId))];
    const rights = new Map(
      await mapInBatches(open, VIEW_CHECKS_IN_PARALLEL, async (id) => [id, await mayEdit(id, 'proposal-permission-check')] as const),
    );
    return rows.map((r, k) => (isOpen(k) ? { ...r, canDecide: rights.get(r.pageId) ?? false } : r));
  }

  /** Whether the page has a proposal waiting for a person, from Edit Guard's records only. */
  async function hasPendingProposal(pageId: string): Promise<boolean> {
    const id = await store.pendingProposalId(pageId);
    const p = id ? await store.getProposal(id) : undefined;
    return p !== undefined && proposalStatus(p, now()) === 'proposed';
  }

  /**
   * Answers a click on a proposal past its 7 days, closing it as expired (or approved, when its approval
   * landed). A failed read in that check answers a plain error: closeProposal gives its claim back.
   */
  async function expire(p: Proposal): Promise<ActionResult> {
    if (p.status === 'proposed') {
      try {
        await closeProposal(p, 'expired', { client, store }, { timeoutMs: deps.followUpTimeoutMs });
      } catch (e) {
        logError('proposal-expire', { pageId: p.pageId, version: p.baseVersion }, e);
        return { status: 'error', message: MESSAGES.error };
      }
    }
    return { status: 'not-allowed', message: MESSAGES.proposalExpired };
  }

  /** A pending proposal the page moved past, recorded approved when the newer version is its approval. */
  const settle = (p: Proposal, currentVersion?: number) =>
    settleApplied(p, currentVersion, { client, store }, deps.followUpTimeoutMs);

  /** Incidents of a page for the panel, and the byline title, from Edit Guard's records only. */
  async function statusOf(pageId: string): Promise<PageStatus> {
    const all = await store.forPage(pageId);
    const open = all.filter((i) => NEEDS_DECISION.has(i.status));
    const latest = all[0];
    const recentAuto =
      latest?.status === 'auto-restored' && now() - Date.parse(latest.at) < AUTO_WINDOW_MS ? latest : undefined;
    const recent = all
      .filter((i) => DECIDED.has(i.status) && i.resolvedAt && now() - Date.parse(i.resolvedAt) < AUTO_WINDOW_MS)
      .sort((a, b) => Date.parse(b.resolvedAt!) - Date.parse(a.resolvedAt!))
      .slice(0, RECENT_DECISIONS);
    return { open, ...(recentAuto ? { lastAuto: recentAuto } : {}), ...(recent.length ? { recent } : {}) };
  }

  /**
   * Whether the user administers the space, checked as the user with the space's permitted operations.
   * Undefined when the check itself failed (logged as `action`), so the caller can say so.
   */
  async function spaceAdmin(spaceId: string, action: string): Promise<boolean | undefined> {
    let ops: Operation[];
    try {
      ops = await client.spaceOperations(spaceId);
    } catch (e) {
      console.error(
        JSON.stringify({
          action,
          spaceId,
          result: 'error',
          errorKind: e instanceof Error ? e.name : typeof e,
          status: e instanceof ConfluenceError ? e.status : undefined,
        }),
      );
      return undefined;
    }
    if (can(ops, 'administer', 'space')) return true;
    // Operation names only, to check live which ones a non-admin gets.
    logAction({ action, spaceId, result: 'not-permitted', operations: ops.map((o) => `${o.operation}:${o.targetType}`) });
    return false;
  }

  /**
   * The demo button's second half: auto-restore on as the space's own setting, with the sensitivity and
   * comments in force (its own, or the site default it used), saved by the user. Only a space whose own
   * saved settings already restore counts as already on, and is not written, so who last changed them
   * stays true. Auto-restore inherited from the site default is saved as the space's own, so turning the
   * site default off later does not switch the demo space to flag only.
   */
  async function turnOnAutoRestore(spaceId: string, actor: Actor): Promise<'turned-on' | 'already-on' | 'failed'> {
    try {
      const { settings: current, source } = await store.resolveSettings(spaceId);
      if (source === 'space' && current.autoRestore) return 'already-on';
      const { sensitivity, comments } = current;
      await store.setSettings(spaceId, { autoRestore: true, sensitivity, comments }, actor.accountId);
      return 'turned-on';
    } catch (e) {
      logError('demo-pages-auto-restore', undefined, e);
      return 'failed';
    }
  }

  /**
   * Adds one demo page unless its title is taken. A failed lookup fails the page rather than risk a
   * duplicate. Transient failures are retried; a create that may have landed (5xx, timeout) and is then
   * refused counts as created when the title is there afterwards. A 4xx wrote nothing: a title that is
   * there afterwards was created by someone else meanwhile (Confluence keeps titles unique in a space).
   */
  async function addDemoPage(spaceId: string, page: DemoPage, retry: Retry): Promise<'created' | 'skipped' | 'failed'> {
    const taken = () => retry(() => client.pageTitleTaken(spaceId, page.title));
    try {
      if (await taken()) return 'skipped';
    } catch (e) {
      logError('demo-pages-lookup', undefined, e);
      return 'failed';
    }
    let mayHaveLanded = false;
    try {
      await retry(async () => {
        try {
          return await client.createPage(spaceId, page.title, page.body);
        } catch (e) {
          if (!isNotWritten(e)) mayHaveLanded = true;
          throw e;
        }
      });
      return 'created';
    } catch (e) {
      try {
        if (await taken()) return mayHaveLanded ? 'created' : 'skipped';
      } catch {
        // Unknown either way: report it as not added, so the person tries again and it is skipped then.
      }
      logError('demo-pages-create', undefined, e);
      return 'failed';
    }
  }

  return {
    /**
     * The panel's content. The page comes from the byline's context; the as-user view check on top is
     * defence in depth, once per panel open, so the removed text never reaches someone who cannot view
     * the page. A failed check throws (the panel offers Try again) rather than showing "no edits".
     */
    async pageStatus({ pageId }: { pageId: string }): Promise<PageStatus> {
      const view = await client.viewPage(pageId);
      if (!view) return { open: [] };
      const [status, listed] = await Promise.all([statusOf(pageId), store.proposalsForPage(pageId)]);
      const all = await Promise.all(listed.map((p) => settle(p, view.version)));
      const rows = all.map((p) => toProposalRow(p, view, now()));
      // Still waiting in the records: a stale one here is one the page moved past, which only Decline closes.
      const open = rows.filter((r, k) => all[k].status === 'proposed' && OPEN_PROPOSAL.has(r.status));
      const recentProposals = rows
        .filter((r) => ENDED_PROPOSAL.has(r.status) && r.resolvedAt && now() - Date.parse(r.resolvedAt) < AUTO_WINDOW_MS)
        .sort((a, b) => Date.parse(b.resolvedAt!) - Date.parse(a.resolvedAt!))
        .slice(0, RECENT_DECISIONS);
      const canDecide = open.length ? await mayEdit(pageId, 'proposal-permission-check') : false;
      return {
        ...status,
        ...(open.length ? { proposals: open.map((r) => ({ ...r, canDecide })) } : {}),
        ...(recentProposals.length ? { recentProposals } : {}),
      };
    },

    /** The byline's title and tooltip: counts only, no content, no Confluence call (runs per page view). */
    async pageTitle({ pageId }: { pageId: string }): Promise<{ title: string; tooltip: string }> {
      const [status, pending] = await Promise.all([statusOf(pageId), hasPendingProposal(pageId)]);
      const tooltip = pending
        ? 'An AI agent proposed a change to this page. Open to approve or decline it.'
        : status.open.length
          ? 'Edits that removed a lot of this page. Open to restore or dismiss.'
          : status.lastAuto
            ? 'Edit Guard put this page back after an edit emptied it. Open to keep the edit instead.'
            : 'No risky edits recorded on this page.';
      // Only the count is used: one entry stands for the one proposal a page can have waiting.
      const proposals = pending ? [{} as ProposalRow] : undefined;
      return { title: bylineTitle({ ...status, proposals }), tooltip };
    },

    /**
     * Approve: writes the stored body as the user, only while the page is still at the proposal's base
     * version (v2 PUT names baseVersion + 1, so a newer edit makes Confluence refuse it). A write marker for
     * that version, bound to the message and the user, is stored before the PUT, so the trigger skips the
     * write instead of scoring or restoring it. A page that moved on marks the proposal stale. A write that
     * may have landed (5xx, timeout) keeps the claim and the marker; the next click then finds that version
     * by its marker and records it. Refused without the user's account id, which the marker needs.
     */
    async approveProposal({ proposalId }: { proposalId: string }, scope: Scope, actor: Actor = {}): Promise<ActionResult> {
      if (!actor.accountId) return unknownUser('approve-proposal');
      const by = actor.accountId;
      const found = await loadProposal(proposalId, scope);
      if (!found) return { status: 'not-found', message: MESSAGES.proposalNotFound };
      const { p } = found;
      const status = proposalStatus(p, now());
      if (status === 'expired') return expire(p);
      if (status !== 'proposed') return { status: 'not-allowed', message: MESSAGES.proposalDecided };
      let decided: ProposalFollowUp | undefined;
      const claim = { id: proposalKey(p.id), pageId: p.pageId, version: p.baseVersion };
      const result = await underClaim('approve-proposal', claim, async () => {
        // True from the page write until Confluence said it did not land: only then may a failure leave the
        // claim held. A failure while only reading answers an error, so underClaim gives the claim back.
        let sent = false;
        try {
          const fresh = await store.getProposal(p.id);
          if (!fresh || fresh.status !== 'proposed') return { status: 'conflict', message: MESSAGES.conflict };
          const cur = await client.getCurrent(p.pageId, 'user');
          if (cur.version !== p.baseVersion) {
            // An earlier approval that landed behind a lost answer is recorded approved (closeProposal).
            const landed = await landedApproval(fresh, client);
            if (landed !== undefined && fresh.applying) {
              if (await recordApproved(fresh, landed, fresh.applying.by, store)) {
                decided = { kind: 'approved', by: fresh.applying.by, version: landed };
              }
              return { status: 'approved', message: MESSAGES.approved(landed) };
            }
            await closeProposal(fresh, 'stale', { client, store }, { claimed: true, timeoutMs: deps.followUpTimeoutMs });
            return { status: 'changed-since', message: MESSAGES.proposalStale };
          }
          const body = await store.getProposalBody(fresh);
          if (body === undefined) {
            await closeProposal(fresh, 'expired', { client, store }, { claimed: true, note: MESSAGES.proposalBodyGone });
            return { status: 'not-allowed', message: MESSAGES.proposalBodyGone };
          }
          const name = await client.currentUserName().catch(() => undefined);
          const message = approveMessage(name);
          const expected = p.baseVersion + 1;
          // On the record before the write, so whatever closes the proposal later can tell that this write
          // landed even after a lost answer, with no time limit (landedApproval).
          const marked = await store.updateProposal(
            p.id,
            { applying: { version: expected, messageHash: messageHash(message), by, at: new Date().toISOString() } },
            { expect: 'proposed' },
          );
          if (!marked) return { status: 'conflict', message: MESSAGES.conflict };
          await store.putWriteMarker(p.pageId, expected, { message, writer: 'user', accountId: by }, APPROVE_MARKER_TTL_SECONDS);
          let written: { newVersion: number };
          try {
            sent = true;
            written = await client.updatePage(p.pageId, body, p.baseVersion, message, 'user', cur.title);
          } catch (e) {
            if (!isNotWritten(e)) throw e; // may have landed: the claim and the marker stay
            sent = false;
            await store.deleteWriteMarker(p.pageId, expected).catch(() => undefined);
            if (isRefusal(e)) throw e;
            // The page's version says whether an edit landed in between (Confluence answers 409 or 400).
            const latest = await client.getCurrent(p.pageId, 'user').catch(() => undefined);
            if (latest && latest.version !== p.baseVersion) {
              await closeProposal(fresh, 'stale', { client, store }, { claimed: true, timeoutMs: deps.followUpTimeoutMs });
              return { status: 'changed-since', message: MESSAGES.proposalStale };
            }
            logError('approve-proposal', claim, e);
            return { status: 'error', message: e instanceof Conflict ? MESSAGES.approveNeedsApproval : MESSAGES.approveRejected };
          }
          const version = written.newVersion;
          if (version !== expected) {
            // A v2 PUT names its version, so this should not happen; keep the marker on the version written.
            await store
              .putWriteMarker(p.pageId, version, { message, writer: 'user', accountId: by }, APPROVE_MARKER_TTL_SECONDS)
              .then(() => store.deleteWriteMarker(p.pageId, expected))
              .catch(() => undefined);
          }
          if (await recordApproved(fresh, version, by, store)) decided = { kind: 'approved', by, version };
          return { status: 'approved', message: MESSAGES.approved(version) };
        } catch (e) {
          if (sent || isRefusal(e)) throw e;
          logError('approve-proposal', claim, e);
          return { status: 'error', message: MESSAGES.error };
        }
      });
      await proposalFollowUp(p, decided);
      return result;
    },

    /**
     * Decline: writes nothing, records who and when, and frees the page for a new proposal. Needs the right
     * to edit the page and the caller's account id, like Dismiss. Also closes a proposal the page moved past.
     */
    async declineProposal({ proposalId }: { proposalId: string }, scope: Scope, actor: Actor = {}): Promise<ActionResult> {
      if (!actor.accountId) return unknownUser('decline-proposal');
      const by = actor.accountId;
      const found = await loadProposal(proposalId, scope);
      if (!found) return { status: 'not-found', message: MESSAGES.proposalNotFound };
      const { p } = found;
      const status = proposalStatus(p, now());
      if (status === 'expired') return expire(p);
      if (status !== 'proposed') return { status: 'not-allowed', message: MESSAGES.proposalDecided };
      let decided: ProposalFollowUp | undefined;
      const claim = { id: proposalKey(p.id), pageId: p.pageId, version: p.baseVersion };
      const result = await underClaim(
        'decline-proposal',
        claim,
        async () => {
          let allowed: boolean;
          try {
            allowed = can(await client.pageOperations(p.pageId), 'update', 'page');
          } catch (e) {
            logError('decline-permission-check', claim, e);
            return { status: 'error', message: MESSAGES.error };
          }
          if (!allowed) return { status: 'not-permitted', message: MESSAGES.noEditRight };
          // An approval that landed behind a lost answer: the page holds the agent's change, so it is
          // recorded approved, never declined.
          const fresh = await store.getProposal(p.id);
          if (!fresh || fresh.status !== 'proposed') return { status: 'conflict', message: MESSAGES.conflict };
          const landed = await landedApproval(fresh, client);
          if (landed !== undefined && fresh.applying) {
            if (await recordApproved(fresh, landed, fresh.applying.by, store)) {
              decided = { kind: 'approved', by: fresh.applying.by, version: landed };
            }
            return { status: 'approved', message: MESSAGES.alreadyApplied(landed) };
          }
          const updated = await store.updateProposal(
            p.id,
            { status: 'declined', resolvedBy: by, resolvedAt: new Date().toISOString() },
            { expect: 'proposed' },
          );
          if (!updated) return { status: 'conflict', message: MESSAGES.conflict };
          await releaseProposal(p, store);
          decided = { kind: 'declined', by };
          return { status: 'declined', message: MESSAGES.declined };
        },
        { writesPage: false },
      );
      await proposalFollowUp(p, decided);
      return result;
    },

    /** The space's proposals on pages the user can view, newest first, with the user's edit right on open ones. */
    async spaceProposals({ spaceId, limit }: { spaceId: string; limit?: number }): Promise<ProposalRow[]> {
      const n = clampLimit(limit);
      const { items } = await listViewableItems(
        async (cursor) => {
          const page = await store.listProposalPage({ spaceId }, n, cursor);
          return { items: page.proposals, cursor: page.cursor };
        },
        client,
        n,
        {
          maxReads: MAX_LIST_READS,
          inParallel: VIEW_CHECKS_IN_PARALLEL,
          onViewError: (pageId, e) => logError('space-proposals-view-check', { pageId }, e),
        },
      );
      return proposalRows(items);
    },

    /** Proposals of every space on pages the user can view, with space keys and names like allSpacesList. */
    async allSpacesProposals({ limit }: { limit?: number }): Promise<{ rows: ProposalRow[]; more?: true }> {
      const n = clampLimit(limit);
      const { items, more } = await listViewableItems(
        async (cursor) => {
          const page = await store.listProposalPage({}, n, cursor);
          return { items: page.proposals, cursor: page.cursor };
        },
        client,
        n,
        {
          maxReads: MAX_LIST_READS,
          inParallel: VIEW_CHECKS_IN_PARALLEL,
          onViewError: (pageId, e) => logError('all-spaces-proposals-view-check', { pageId }, e),
        },
      );
      let spaces = new Map<string, { key: string; name: string }>();
      if (items.length) {
        try {
          spaces = await client.spacesById([...new Set(items.map(({ item }) => item.spaceId))]);
        } catch (e) {
          logError('all-spaces-proposals-space-names', undefined, e);
        }
      }
      const rows = (await proposalRows(items)).map((r) => {
        const space = spaces.get(r.spaceId);
        return space ? { ...r, spaceKey: space.key, spaceName: space.name } : r;
      });
      return more ? { rows, more: true } : { rows };
    },

    /**
     * Restore from the panel or the list: the version before the edit, as the user. Refused without the
     * user's account id: the write marker needs it, and a marker without one matches no author, so the
     * restore would be scored as anyone's edit.
     */
    async restore({ incidentId }: { incidentId: string }, scope: Scope, actor: Actor = {}): Promise<ActionResult> {
      if (!actor.accountId) return unknownUser('manual-restore');
      const i = await load(incidentId, scope);
      if (!i) return { status: 'not-found', message: MESSAGES.notFound };
      if (i.status !== 'open') {
        const message = i.status === 'changed-since' ? MESSAGES.restoreChangedSince : MESSAGES.restoreNotAllowed;
        return { status: 'not-allowed', message };
      }
      let decided: FollowUp | undefined;
      const result = await underClaim('manual-restore', i, async () => {
        const out = await restoreIfLatest(i, 'user', 'manual', { client, store, sleep: deps.sleep }, actor.accountId);
        // Here the user's restore went through Confluence as them, so they can view the page.
        if (out.status !== 'restored') {
          return { status: 'changed-since', message: (await noteOf(i)) ?? MESSAGES.restoreChanged };
        }
        const by = actor.accountId!;
        decided = { kind: 'restored', version: i.version, by, restoredVersion: out.restoredVersion };
        return { status: 'restored', message: MESSAGES.restored(i, out.restoredVersion) };
      });
      await followUp(i, decided);
      return result;
    },

    /**
     * "Keep the edit instead": put the damaging edit back over Edit Guard's restore, as the user. Refused
     * without the user's account id, like restore: an unbound Keep would be scored and restored again.
     */
    async keepEdit({ incidentId }: { incidentId: string }, scope: Scope, actor: Actor = {}): Promise<ActionResult> {
      if (!actor.accountId) return unknownUser('keep-edit');
      const i = await load(incidentId, scope);
      if (!i) return { status: 'not-found', message: MESSAGES.notFound };
      if (!RESTORED.has(i.status) || i.restoredVersion === undefined) {
        return { status: 'not-allowed', message: MESSAGES.keepNotAllowed };
      }
      let decided: FollowUp | undefined;
      const result = await underClaim('keep-edit', i, async () => {
        const retry = retrier(deps.sleep ?? realSleep);
        const out = await keepIncident(i, 'user', { client, store, retry }, actor.accountId);
        switch (out.kind) {
          case 'kept':
            if (!out.recorded) {
              logAction({ action: 'keep-not-recorded', pageId: i.pageId, version: i.version, keptVersion: out.keptVersion });
            }
            decided = { kind: 'kept', version: i.version, by: actor.accountId! };
            return { status: 'kept', message: MESSAGES.kept(i, out.keptVersion) };
          case 'changed-since':
            return { status: 'changed-since', message: MESSAGES.keepChanged };
          case 'raced':
            logAction({
              action: 'keep-raced',
              pageId: i.pageId,
              version: i.version,
              keptVersion: out.keptVersion,
              newerVersion: out.newerVersion,
              undoVersion: out.undoVersion,
            });
            return { status: 'changed-since', message: MESSAGES.keepRaced };
        }
      });
      await followUp(i, decided);
      return result;
    },

    /**
     * Leaves the page as it is and closes the incident. Needs the right to edit the page, and the caller's
     * account id, which the audit trail and the comment's update name.
     */
    async dismiss({ incidentId }: { incidentId: string }, scope: Scope, actor: Actor = {}): Promise<ActionResult> {
      if (!actor.accountId) return unknownUser('dismiss');
      const i = await load(incidentId, scope);
      if (!i) return { status: 'not-found', message: MESSAGES.notFound };
      if (!NEEDS_DECISION.has(i.status)) {
        return { status: 'not-allowed', message: MESSAGES.dismissNotAllowed };
      }
      // Under the claim, so a dismiss never lands while an auto-restore of the same edit is in flight.
      // It writes no page, so the claim goes back whatever happens, a failed status write included.
      let decided: FollowUp | undefined;
      const result = await underClaim(
        'dismiss',
        i,
        async () => {
          let mayEdit: boolean;
          try {
            mayEdit = can(await client.pageOperations(i.pageId), 'update', 'page');
          } catch (e) {
            logError('dismiss-permission-check', i, e);
            return { status: 'error', message: MESSAGES.error };
          }
          if (!mayEdit) return { status: 'not-permitted', message: MESSAGES.noEditRight };
          const updated = await store.update(
            i.id,
            { status: 'dismissed', resolvedBy: actor.accountId, resolvedAt: new Date().toISOString() },
            { expect: i.status },
          );
          if (!updated) return { status: 'conflict', message: MESSAGES.conflict };
          decided = { kind: 'dismissed', version: i.version, by: actor.accountId! };
          return { status: 'dismissed', message: MESSAGES.dismissed };
        },
        { writesPage: false },
      );
      await followUp(i, decided);
      return result;
    },

    /**
     * The space review list, newest first, of pages the user can view: rows of other pages are left out
     * entirely, so not even their ids, editors or times reach the user. A failed view check counts as no
     * access. The list can therefore hold fewer rows than `limit`.
     */
    async spaceList({ spaceId, limit }: { spaceId: string; limit?: number }): Promise<SpaceRow[]> {
      const incidents = await store.listBySpace(spaceId, clampLimit(limit));
      const pageIds = [...new Set(incidents.map((i) => i.pageId))];
      const views = new Map(
        await mapInBatches(pageIds, VIEW_CHECKS_IN_PARALLEL, async (id) => {
          try {
            return [id, await client.viewPage(id)] as const;
          } catch (e) {
            // Fail closed: a row without a title beats a list that does not load.
            logError('space-list-view-check', { pageId: id }, e);
            return [id, undefined] as const;
          }
        }),
      );
      return incidents.flatMap((i): SpaceRow[] => {
        const view = views.get(i.pageId);
        return view ? [toRow(i, view)] : [];
      });
    },

    /**
     * The all-spaces review list: edits of every space, newest first, with the same as-user view check as
     * spaceList (and the same read as list-flagged-edits, listViewable). Rows of pages the user cannot view
     * are left out entirely. Space keys and names come from one as-user lookup; if it fails the rows are
     * still listed, without them.
     */
    async allSpacesList({ limit }: { limit?: number }): Promise<AllSpacesList> {
      const { items, more, reads } = await listViewable(store, client, {}, clampLimit(limit), {
        maxReads: MAX_LIST_READS,
        inParallel: VIEW_CHECKS_IN_PARALLEL,
        // Fail closed: a missing row beats a list that does not load.
        onViewError: (pageId, e) => logError('all-spaces-list-view-check', { pageId }, e),
      });
      let spaces = new Map<string, { key: string; name: string }>();
      if (items.length) {
        try {
          spaces = await client.spacesById([...new Set(items.map(({ incident }) => incident.spaceId))]);
        } catch (e) {
          logError('all-spaces-list-space-names', undefined, e);
        }
      }
      const rows = items.map(({ incident, view }): AllSpacesRow => {
        const space = spaces.get(incident.spaceId);
        return {
          ...toRow(incident, view),
          spaceId: incident.spaceId,
          ...(space ? { spaceKey: space.key, spaceName: space.name } : {}),
        };
      });
      logAction({ action: 'all-spaces-list', result: 'ok', listed: rows.length, reads, more });
      return more ? { rows, more: true } : { rows };
    },

    async getSettings({ spaceId }: { spaceId: string }): Promise<SettingsView> {
      const [resolved, canEdit] = await Promise.all([
        store.resolveSettings(spaceId),
        client.spaceOperations(spaceId).then(
          (ops) => can(ops, 'administer', 'space'),
          (e) => {
            logError('settings-permission-check', undefined, e);
            return false;
          },
        ),
      ]);
      return { ...resolved, canEdit };
    },

    /** "Use the site default": space admins only. Drops the space's own settings. */
    async useSiteDefault({ spaceId }: { spaceId: string }): Promise<ClearResult> {
      const admin = await spaceAdmin(spaceId, 'settings');
      if (admin === undefined) return { ok: false, message: MESSAGES.permissionCheckFailed };
      if (!admin) return { ok: false, message: MESSAGES.notAdmin };
      await store.clearSettings(spaceId);
      logAction({ action: 'settings', spaceId, result: 'site-default' });
      return { ok: true, message: MESSAGES.usingSiteDefault };
    },

    /** The site default, for the Confluence admin page. canEdit is the server's own admin check. */
    async getSiteSettings(): Promise<SiteSettingsView> {
      const [site, canEdit] = await Promise.all([
        store.getSiteSettings(),
        client.isSiteAdmin().catch((e) => {
          logError('site-settings-permission-check', undefined, e);
          return false;
        }),
      ]);
      return { ...site, canEdit };
    },

    /**
     * Confluence admins only, checked here as the user (administer application), whoever the module was
     * shown to: the global settings page is not the only way to call this resolver.
     */
    async setSiteSettings({ settings }: { settings: SpaceSettings }, actor: Actor = {}): Promise<SaveResult> {
      if (!actor.accountId) {
        logAction({ action: 'site-settings', result: 'unknown-user' });
        return { ok: false, message: MESSAGES.noUser };
      }
      let admin: boolean;
      try {
        admin = await client.isSiteAdmin();
      } catch (e) {
        logError('site-settings', undefined, e);
        return { ok: false, message: MESSAGES.permissionCheckFailed };
      }
      if (!admin) {
        logAction({ action: 'site-settings', result: 'not-permitted' });
        return { ok: false, message: MESSAGES.notSiteAdmin };
      }
      try {
        await store.setSiteSettings(settings, actor.accountId);
      } catch (e) {
        if (e instanceof TypeError) return { ok: false, message: MESSAGES.badSettings };
        throw e;
      }
      const { settings: saved } = await store.getSiteSettings();
      const { autoRestore, sensitivity, comments } = saved;
      logAction({ action: 'site-settings', result: 'saved', autoRestore, sensitivity, comments });
      return { ok: true, settings: saved, message: MESSAGES.siteSaved };
    },

    /** Space admins only, checked as the user with the space's permitted operations. */
    async setSettings(
      { spaceId, settings }: { spaceId: string; settings: SpaceSettings },
      actor: Actor = {},
    ): Promise<SaveResult> {
      const admin = await spaceAdmin(spaceId, 'settings');
      if (admin === undefined) return { ok: false, message: MESSAGES.permissionCheckFailed };
      if (!admin) return { ok: false, message: MESSAGES.notAdmin };
      try {
        await store.setSettings(spaceId, settings, actor.accountId);
      } catch (e) {
        if (e instanceof TypeError) return { ok: false, message: MESSAGES.badSettings };
        throw e;
      }
      const saved = await store.getSettings(spaceId);
      const { autoRestore, sensitivity, comments } = saved;
      logAction({ action: 'settings', spaceId, result: 'saved', autoRestore, sensitivity, comments });
      return { ok: true, settings: saved, message: MESSAGES.saved };
    },

    /**
     * "Add demo pages and turn on automatic restore": space admins only (the settings check). Creates the
     * bundled demo pages in this space as the user, one after another in the file's order, and skips any
     * title that is already there, then turns auto-restore on for the space (turnOnAutoRestore). Safe to
     * click twice. One log line with counts.
     */
    async addDemoPages({ spaceId }: { spaceId: string }, actor: Actor = {}): Promise<DemoResult> {
      const none = { created: [], skipped: [], failed: [] };
      const admin = await spaceAdmin(spaceId, 'demo-pages');
      if (admin === undefined) return { status: 'error', message: MESSAGES.permissionCheckFailed, ...none };
      if (!admin) return { status: 'not-permitted', message: MESSAGES.demoNotAdmin, ...none };

      const pages = deps.demoPages ?? demoData.pages;
      const retry = retrier(deps.sleep ?? realSleep);
      const out: Pick<DemoResult, 'created' | 'skipped' | 'failed'> = { created: [], skipped: [], failed: [] };
      for (const page of pages) out[await addDemoPage(spaceId, page, retry)].push(page.title);

      const autoRestore = await turnOnAutoRestore(spaceId, actor);

      const { created, skipped, failed } = out;
      const status = failed.length || autoRestore === 'failed' ? 'partial' : 'done';
      const message = [
        ...(!created.length && !failed.length
          ? [MESSAGES.demoAllThere(skipped.length)]
          : [
              created.length ? MESSAGES.demoAdded(created) : '',
              skipped.length ? MESSAGES.demoSkipped(skipped) : '',
              failed.length ? MESSAGES.demoFailed(failed) : '',
            ]),
        {
          'turned-on': MESSAGES.demoAutoRestoreOn,
          'already-on': MESSAGES.demoAutoRestoreAlreadyOn,
          failed: MESSAGES.demoAutoRestoreFailed,
        }[autoRestore],
      ]
        .filter(Boolean)
        .join(' ');
      logAction({
        action: 'demo-pages',
        spaceId,
        result: status,
        created: created.length,
        skipped: skipped.length,
        failed: failed.length,
        autoRestore,
      });
      return { status, message, ...out, autoRestore };
    },
  };
}

/* Forge wiring: the UI resolver (byline and space page share it) and the byline title function. */

type ForgeContext = {
  accountId?: unknown;
  moduleKey?: unknown;
  extension?: { content?: { id?: unknown }; space?: { id?: unknown; key?: unknown } };
};

const str = (v: unknown): string | undefined =>
  typeof v === 'string' && v !== '' ? v : typeof v === 'number' ? String(v) : undefined;

let handlers: ReturnType<typeof createUiHandlers> | undefined;
const live = () => (handlers ??= createUiHandlers({ client: confluence, store: createKvsStore() }));

/**
 * The byline is scoped to its page; the space page to its space (looked up by key if no id is given); the
 * all-spaces page, known by its module key, to every space (each action then checks the page as the user).
 */
export async function scopeOf(context: unknown): Promise<Scope> {
  if ((context as ForgeContext | undefined)?.moduleKey === ALL_SPACES_PAGE_KEY) return { allSpaces: true };
  const ext = (context as ForgeContext | undefined)?.extension;
  const pageId = str(ext?.content?.id);
  if (pageId) return { pageId };
  const key = str(ext?.space?.key);
  const spaceId = str(ext?.space?.id) ?? (key ? await confluence.spaceIdByKey(key) : undefined);
  return spaceId ? { spaceId } : {};
}

function need<T>(v: T | undefined, what: string): T {
  if (v === undefined) throw new Error(`Edit Guard needs ${what} here.`);
  return v;
}

type Req = { payload?: Record<string, unknown>; context?: unknown };
const resolver = new Resolver();
const define = (
  name: string,
  fn: (payload: Record<string, unknown>, scope: Scope, actor: Actor) => Promise<unknown>,
) =>
  resolver.define(name, async ({ payload, context }: Req) =>
    fn(payload ?? {}, await scopeOf(context), { accountId: str((context as ForgeContext | undefined)?.accountId) }),
  );

define('pageStatus', async (_p, s) => live().pageStatus({ pageId: need(s.pageId, 'a page') }));
define('restore', async (p, s, a) => live().restore({ incidentId: String(p.incidentId ?? '') }, s, a));
define('keepEdit', async (p, s, a) => live().keepEdit({ incidentId: String(p.incidentId ?? '') }, s, a));
define('dismiss', async (p, s, a) => live().dismiss({ incidentId: String(p.incidentId ?? '') }, s, a));
define('approveProposal', async (p, s, a) => live().approveProposal({ proposalId: String(p.proposalId ?? '') }, s, a));
define('declineProposal', async (p, s, a) => live().declineProposal({ proposalId: String(p.proposalId ?? '') }, s, a));
define('spaceProposals', async (p, s) =>
  live().spaceProposals({ spaceId: need(s.spaceId, 'a space'), limit: Number(p.limit ?? DEFAULT_LIMIT) }),
);
define('allSpacesProposals', async (p, s) => {
  if (!s.allSpaces) throw new Error('Edit Guard needs the all-spaces page here.');
  return live().allSpacesProposals({ limit: Number(p.limit ?? DEFAULT_LIMIT) });
});
define('spaceList', async (p, s) =>
  live().spaceList({ spaceId: need(s.spaceId, 'a space'), limit: Number(p.limit ?? DEFAULT_LIMIT) }),
);
define('allSpacesList', async (p, s) => {
  if (!s.allSpaces) throw new Error('Edit Guard needs the all-spaces page here.');
  return live().allSpacesList({ limit: Number(p.limit ?? DEFAULT_LIMIT) });
});
define('getSettings', async (_p, s) => live().getSettings({ spaceId: need(s.spaceId, 'a space') }));
define('setSettings', async (p, s, a) =>
  live().setSettings({ spaceId: need(s.spaceId, 'a space'), settings: p.settings as SpaceSettings }, a),
);
define('useSiteDefault', async (_p, s) => live().useSiteDefault({ spaceId: need(s.spaceId, 'a space') }));
define('addDemoPages', async (_p, s, a) => live().addDemoPages({ spaceId: need(s.spaceId, 'a space') }, a));
// The site default: any module may read it; saving checks Confluence admin as the user (setSiteSettings).
define('getSiteSettings', async () => live().getSiteSettings());
define('setSiteSettings', async (p, _s, a) => live().setSiteSettings({ settings: p.settings as SpaceSettings }, a));

export const uiResolver = resolver.getDefinitions();

/**
 * `dynamicProperties` of the byline item: its title, read from Edit Guard's own records only (no
 * Confluence call, no content). Confluence runs it on render and after the panel closes. On failure it
 * returns nothing, so the manifest title stays.
 */
export async function bylineProperties(payload: unknown): Promise<{ title?: string; tooltip?: string }> {
  const pageId = str((payload as ForgeContext | undefined)?.extension?.content?.id);
  if (!pageId) return {};
  try {
    return await live().pageTitle({ pageId });
  } catch (e) {
    logError('byline-properties', { pageId }, e);
    return {};
  }
}
