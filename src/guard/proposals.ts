import type * as confluence from '../confluence/client';
import { ConfluenceError, isRefusal } from '../confluence/client';
import { messageHash, type IncidentStore, type SpaceSettings } from '../store/incidents';
import { PROPOSAL_WINDOW_SECONDS, type Proposal, type ProposalStatus } from '../store/proposals';
import { appendToComment, FOLLOW_UP_TIMEOUT_MS } from './comment-update';
import { proposalCommentBody, proposalFollowUpLine, type ProposalFollowUp } from './notify';
import type { Retry } from './retry';

/*
 * Pending proposals: a destructive change an agent confirmed through Edit Guard's tools is stored here and
 * never written until a person approves it (src/ui/resolvers.ts approveProposal). The pieces the MCP tools,
 * the resolvers and the trigger share: what a proposal's status is now, its comment, how an approved write
 * is recognised, and how a proposal that can no longer be applied is closed.
 */

export const PROPOSAL_WINDOW_MS = PROPOSAL_WINDOW_SECONDS * 1000;

/**
 * Every write of an approved proposal carries this prefix. The trigger skips such a version only when the
 * write marker stored for it matches its message and the approving user (src/guard/markers.ts).
 */
export const APPROVE_PREFIX = "Applied an AI agent's change";

/** The version message of an approved proposal; without a name when the lookup failed. */
export const approveMessage = (name?: string): string =>
  name
    ? `${APPROVE_PREFIX}, approved by ${name} through Edit Guard`
    : `${APPROVE_PREFIX} through Edit Guard, approved by the author of this version`;

/**
 * An approved write is an API PUT, whose event arrives within seconds (docs/spikes.md S1); the marker is
 * kept an hour anyway, since the trigger would otherwise score the approved change and might restore it.
 */
export const APPROVE_MARKER_TTL_SECONDS = 3600;

/** Key of a proposal's comment reference, notification claim and decision claim. */
export const proposalKey = (id: string): string => `proposal:${id}`;

/** A proposal id as Edit Guard makes them: `${pageId}:${baseVersion}:${8 hex}`. */
export const PROPOSAL_ID = /^\d{1,20}:\d{1,9}:[0-9a-f]{8}$/;

/**
 * The status to show and act on: a stored `proposed` reads as `expired` once the window has passed, and as
 * `stale` when the page's current version (when known) is no longer the one the change was built on.
 */
export function proposalStatus(
  p: Pick<Proposal, 'status' | 'at' | 'baseVersion'>,
  now: number,
  currentVersion?: number,
): ProposalStatus {
  if (p.status !== 'proposed') return p.status;
  const at = Date.parse(p.at);
  if (Number.isNaN(at) || now - at >= PROPOSAL_WINDOW_MS) return 'expired';
  if (currentVersion !== undefined && currentVersion !== p.baseVersion) return 'stale';
  return 'proposed';
}

export type ProposalDeps = {
  client: Pick<typeof confluence, 'createFooterComment' | 'updateFooterComment' | 'getVersionDetails'>;
  store: IncidentStore;
};

const statusOf = (e: unknown) => (e instanceof ConfluenceError ? e.status : undefined);

/**
 * Posts the proposal's page comment as the app, unless the space's comments setting is off (whatever the
 * other settings), once per proposal, and keeps its reference for the line added when it ends. Only a 429
 * is retried: after a 5xx or a timeout the comment may have been posted. Never throws.
 */
export async function notifyProposal(
  p: Proposal,
  settings: SpaceSettings,
  { client, store }: ProposalDeps,
  retry: Retry,
): Promise<'posted' | 'off' | 'duplicate' | 'failed'> {
  if (settings.comments === 'off') return 'off';
  try {
    if (!(await retry(() => store.claimNotification(proposalKey(p.id))))) return 'duplicate';
    const body = proposalCommentBody(p);
    const posted = await retry(
      () => client.createFooterComment(p.pageId, body, 'app'),
      (e) => statusOf(e) === 429,
    );
    await store
      .putComment(proposalKey(p.id), { id: posted.id, version: posted.version ?? 1, body })
      .catch((e) =>
        console.error(JSON.stringify({ action: 'proposal-comment-ref', pageId: p.pageId, result: 'error', errorKind: e instanceof Error ? e.name : typeof e })),
      );
    return 'posted';
  } catch (e) {
    console.error(JSON.stringify({ action: 'proposal-comment', pageId: p.pageId, result: 'error', status: statusOf(e) }));
    return 'failed';
  }
}

/** Adds how a proposal ended to its comment. Never throws; waits at most `timeoutMs`. */
export const followUpProposal = (
  p: Pick<Proposal, 'id' | 'pageId' | 'baseVersion'>,
  f: ProposalFollowUp,
  deps: ProposalDeps,
  timeoutMs = FOLLOW_UP_TIMEOUT_MS,
): Promise<void> =>
  appendToComment(proposalKey(p.id), proposalFollowUpLine(f), deps, { pageId: p.pageId, version: p.baseVersion }, timeoutMs);

/**
 * Frees the page of a proposal that is over without a decision: its body goes and the slot is given back.
 * Best effort: the body and slot expire with the proposal anyway.
 */
export async function releaseProposal(p: Proposal, store: IncidentStore): Promise<void> {
  await Promise.all([
    store.deleteProposalBody(p).catch(() => undefined),
    store.releaseProposalSlot(p.pageId, p.id).catch(() => undefined),
  ]);
}

/**
 * The version an approval of `p` wrote, when one landed behind a lost answer: the proposal records the
 * version, message hash and user before the write (`applying`), and that version of the page, read as the
 * user (its details only, never the body), carries that message by that user. Undefined when nothing was being applied or that version is not
 * the approval's (absent, another message, another author). A failed read other than 403/404 throws, so a
 * closer never records the opposite of what happened on a guess.
 */
export async function landedApproval(
  p: Pick<Proposal, 'pageId' | 'applying'>,
  client: Pick<typeof confluence, 'getVersionDetails'>,
): Promise<number | undefined> {
  const a = p.applying;
  if (!a) return undefined;
  let v;
  try {
    v = await client.getVersionDetails(p.pageId, a.version, 'user');
  } catch (e) {
    if (isRefusal(e)) return undefined;
    throw e;
  }
  return messageHash(v.message) === a.messageHash && v.authorId === a.by ? a.version : undefined;
}

/**
 * Records an approval whose write landed: status, version, who and when; frees the page. False when the
 * proposal was no longer pending (someone recorded it meanwhile). The caller adds the comment line.
 */
export async function recordApproved(p: Proposal, version: number, by: string, store: IncidentStore): Promise<boolean> {
  const out = await store.updateProposal(
    p.id,
    { status: 'approved', appliedVersion: version, resolvedBy: by, resolvedAt: new Date().toISOString() },
    { expect: 'proposed' },
  );
  if (!out) console.log(JSON.stringify({ action: 'approve-not-recorded', pageId: p.pageId, version, result: 'conflict' }));
  await releaseProposal(p, store);
  return Boolean(out);
}

/**
 * For readers that saw a pending proposal the page moved past (the byline, the review pages,
 * list-flagged-edits): when the newer version is an approval of it that landed behind a lost answer,
 * records it approved and returns the record as it now is. Under the proposal's decision claim, like
 * closeProposal: while Approve or Decline holds it, the reader records nothing and leaves the comment line
 * to them. The line is added only when this call recorded the approval. Anything else is returned
 * unchanged. Never throws: a reader shows what it has.
 */
export async function settleApplied(p: Proposal, currentVersion: number | undefined, deps: ProposalDeps, timeoutMs?: number): Promise<Proposal> {
  if (p.status !== 'proposed' || !p.applying || currentVersion === undefined || currentVersion < p.applying.version) return p;
  const { store } = deps;
  const claim = proposalKey(p.id);
  let recorded: { version: number; by: string } | undefined;
  try {
    if (!(await store.claimRestore(claim))) return p;
    try {
      const fresh = await store.getProposal(p.id);
      if (!fresh || fresh.status !== 'proposed' || !fresh.applying) return fresh ?? p;
      const version = await landedApproval(fresh, deps.client);
      if (version === undefined) return fresh;
      const by = fresh.applying.by;
      if (await recordApproved(fresh, version, by, store)) recorded = { version, by };
    } finally {
      await store.releaseRestore(claim).catch(() => undefined);
    }
    if (recorded) await followUpProposal(p, { kind: 'approved', ...recorded }, deps, timeoutMs);
    return (await store.getProposal(p.id)) ?? p;
  } catch (e) {
    console.error(JSON.stringify({ action: 'proposal-settle', pageId: p.pageId, result: 'error', status: statusOf(e) }));
    return p;
  }
}

/**
 * Closes a pending proposal that can no longer be applied: `stale` (the page moved past its base version)
 * or `expired` (the window passed, or its body can no longer be read). Under the proposal's decision
 * claim (taken here unless the caller holds it, `claimed`), so it never overwrites an approval in flight:
 * false when the claim is held elsewhere or the proposal is no longer pending. An approval of it that
 * landed behind a lost answer is recorded `approved` instead (landedApproval). A stale one gets its
 * comment line.
 */
export async function closeProposal(
  p: Proposal,
  status: 'stale' | 'expired',
  deps: ProposalDeps,
  opts: { note?: string; timeoutMs?: number; claimed?: boolean } = {},
): Promise<boolean> {
  const { store } = deps;
  const claim = proposalKey(p.id);
  if (!opts.claimed && !(await store.claimRestore(claim))) return false;
  let closed: Proposal | undefined | false;
  let approved: { version: number; by: string } | undefined;
  try {
    const fresh = (await store.getProposal(p.id)) ?? p;
    const version = fresh.status === 'proposed' ? await landedApproval(fresh, deps.client) : undefined;
    if (version !== undefined && fresh.applying) {
      approved = { version, by: fresh.applying.by };
      closed = (await recordApproved(fresh, version, approved.by, store)) ? fresh : false;
    } else {
      closed = await store.updateProposal(
        p.id,
        { status, resolvedAt: new Date().toISOString(), ...(opts.note ? { note: opts.note } : {}) },
        { expect: 'proposed' },
      );
    }
  } finally {
    if (!opts.claimed) await store.releaseRestore(claim).catch(() => undefined);
  }
  // Still free the page when someone else closed it but left the slot (a crash between their steps).
  if (closed === false && (await store.getProposal(p.id))?.status === 'proposed') return false;
  await releaseProposal(p, store);
  const result = approved ? 'approved' : closed ? 'ok' : 'already-closed';
  console.log(JSON.stringify({ action: `proposal-${status}`, pageId: p.pageId, version: p.baseVersion, result }));
  if (closed && approved) await followUpProposal(p, { kind: 'approved', ...approved }, deps, opts.timeoutMs);
  else if (closed && status === 'stale') await followUpProposal(p, { kind: 'stale' }, deps, opts.timeoutMs);
  return true;
}
