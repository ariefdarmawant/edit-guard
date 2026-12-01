/* An AI agent's proposed change, with Approve and Decline: shared by the byline and the review pages. */
import React, { useCallback, useEffect, useState } from 'react';
import {
  Box,
  Button,
  ButtonGroup,
  Heading,
  Inline,
  Link,
  LoadingButton,
  SectionMessage,
  Stack,
  Text,
  User,
  xcss,
} from '@forge/react';
import type { ActionResult, ProposalRow } from './resolvers';
import { call, failed, ProposalLozenge, when } from './common';
import {
  agentReasonText,
  PROPOSAL_HEADING,
  PREVIEW_HEADING,
  PROPOSAL_STALE_TEXT,
  proposalKeepsText,
  proposalOutcomeText,
  proposalPreviewCopy,
  removedSectionsText,
} from './copy';

const card = xcss({
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.large',
  padding: 'space.200',
});

const quote = xcss({
  backgroundColor: 'color.background.neutral',
  borderRadius: 'radius.small',
  paddingBlock: 'space.100',
  paddingInline: 'space.150',
});

export type ProposalAction = 'approveProposal' | 'declineProposal';
export type ProposalBusy = { id: string; action: ProposalAction } | undefined;

/** The page a list row belongs to, and its space on the all-spaces page. */
function PageLine({ r }: { r: ProposalRow }) {
  const title = r.title || 'Untitled page';
  return (
    <Text>
      {r.url ? <Link href={r.url}>{title}</Link> : title}
      {r.spaceKey ? ` in ${r.spaceName || r.spaceKey}` : ''}
    </Text>
  );
}

/** What the proposed page would say: the stored preview, one line per block, and how much was cut. */
function PreviewBox({ r }: { r: ProposalRow }) {
  const preview = proposalPreviewCopy(r.preview);
  return (
    <Stack space="space.050">
      <Text size="small" color="color.text.subtle">
        {PREVIEW_HEADING}
      </Text>
      {'message' in preview ? (
        <Text>{preview.message}</Text>
      ) : (
        <>
          <Box xcss={quote}>
            <Stack space="space.050">
              {preview.lines.map((line, k) => (
                <Text key={k}>{line}</Text>
              ))}
            </Stack>
          </Box>
          {preview.more ? (
            <Text size="small" color="color.text.subtle">
              {preview.more}
            </Text>
          ) : null}
        </>
      )}
    </Stack>
  );
}

/**
 * One proposal waiting for a person (or that the page moved past): who ran the agent and when, its reason
 * marked as not checked, what it would remove, what it would leave, what the page would say, and the
 * buttons for people who can edit the page. A stale one offers Decline only.
 */
export function ProposalCard({
  r,
  busy,
  act,
  showPage = false,
}: {
  r: ProposalRow;
  busy: ProposalBusy;
  act: (id: string, action: ProposalAction) => void;
  showPage?: boolean;
}) {
  const stale = r.status === 'stale';
  const sections = removedSectionsText(r.removedHeadings);
  const keeps = proposalKeepsText(r.keeps, r.keepsTotal);
  const button = (action: ProposalAction, label: string, appearance?: 'primary' | 'subtle') => (
    <LoadingButton
      appearance={appearance}
      isLoading={busy?.id === r.id && busy.action === action}
      isDisabled={busy !== undefined}
      onClick={() => act(r.id, action)}
    >
      {label}
    </LoadingButton>
  );
  return (
    <Box xcss={card}>
      <Stack space="space.150">
        <Inline spread="space-between" alignBlock="center" space="space.100">
          <Heading size="xsmall">{PROPOSAL_HEADING}</Heading>
          <ProposalLozenge status={r.status} />
        </Inline>
        {showPage ? <PageLine r={r} /> : null}
        <Text>
          An AI agent working for {r.accountId ? <User accountId={r.accountId} /> : 'an unknown user'} proposed it{' '}
          {when(r.at)}, based on version {r.baseVersion}. Nothing has been changed on the page.
        </Text>
        <Text>{agentReasonText(r.reason)}</Text>
        <Text>
          {r.level === 'wipe' ? 'It would empty the page, removing' : 'It would remove'} {r.lost}.
        </Text>
        {sections ? <Text>{sections}</Text> : null}
        {r.excerpt ? (
          <Stack space="space.050">
            <Text size="small" color="color.text.subtle">
              Text it would remove
            </Text>
            <Box xcss={quote}>
              <Text>{r.excerpt}</Text>
            </Box>
          </Stack>
        ) : null}
        {keeps ? <Text>{keeps}</Text> : null}
        <PreviewBox r={r} />
        {stale ? <SectionMessage appearance="warning">{PROPOSAL_STALE_TEXT}</SectionMessage> : null}
        {r.canDecide ? (
          <ButtonGroup label="Decide on this proposal">
            {stale ? null : button('approveProposal', 'Approve', 'primary')}
            {button('declineProposal', 'Decline', stale ? undefined : 'subtle')}
          </ButtonGroup>
        ) : (
          <Text size="small" color="color.text.subtle">
            Only people who can edit this page can approve or decline it.
          </Text>
        )}
      </Stack>
    </Box>
  );
}

/** How a proposal ended, in one line: who decided and when, and the version an approval wrote. */
export function ProposalOutcome({ r, showPage = false }: { r: ProposalRow; showPage?: boolean }) {
  const outcome = proposalOutcomeText(r);
  const byPerson = r.status === 'approved' || r.status === 'declined';
  return (
    <Text>
      {showPage ? `${r.title || 'Untitled page'}: ` : ''}
      {"Agent's change"}
      {r.accountId ? (
        <>
          {' for '}
          <User accountId={r.accountId} />
        </>
      ) : null}
      {`, proposed ${when(r.at)}. `}
      {outcome}
      {byPerson ? (
        <>
          {' '}
          {r.resolvedBy ? <User accountId={r.resolvedBy} /> : 'someone'}
          {r.resolvedAt ? `, ${when(r.resolvedAt)}` : ''}.
        </>
      ) : null}
      {r.status === 'approved' && r.appliedVersion !== undefined ? ` Now version ${r.appliedVersion}.` : ''}
    </Text>
  );
}

/** Runs Approve or Decline and reports the result; `done` reloads whatever shows the proposal. */
export function useProposalActions(onResult: (r: ActionResult) => void, done: () => Promise<void>) {
  const [busy, setBusy] = useState<ProposalBusy>();
  const act = async (id: string, action: ProposalAction) => {
    setBusy({ id, action });
    try {
      onResult(await call<ActionResult>(action, { proposalId: id }));
    } catch {
      onResult(failed());
    } finally {
      setBusy(undefined);
      await done();
    }
  };
  return { busy, act };
}

/**
 * The review pages' list of proposals: open ones as cards, decided ones as one line each. `load` reads the
 * rows from the resolver; after every action the list is read again.
 */
export function ProposalList({
  load: read,
  showPage = false,
  onResult,
}: {
  load: () => Promise<ProposalRow[]>;
  showPage?: boolean;
  onResult: (r: ActionResult) => void;
}) {
  const [rows, setRows] = useState<ProposalRow[] | undefined>();
  const [loadError, setLoadError] = useState(false);
  const load = useCallback(async () => {
    try {
      setRows(await read());
      setLoadError(false);
    } catch {
      setLoadError(true);
    }
  }, [read]);
  useEffect(() => {
    void load();
  }, [load]);
  const { busy, act } = useProposalActions(onResult, load);

  if (loadError && !rows) {
    return (
      <Stack space="space.100">
        <SectionMessage appearance="error">Edit Guard could not load the changes AI agents proposed.</SectionMessage>
        <Inline>
          <Button onClick={() => void load()}>Try again</Button>
        </Inline>
      </Stack>
    );
  }
  if (!rows) return null;
  const open = rows.filter((r) => r.canDecide !== undefined);
  const ended = rows.filter((r) => r.canDecide === undefined);
  return (
    <Stack space="space.150">
      <Heading size="small">Changes AI agents proposed</Heading>
      <Text>
        A destructive change an AI agent makes through Edit Guard is not written. It waits here until someone who can
        edit the page approves or declines it, for 7 days at most.
      </Text>
      {!rows.length ? <Text>No changes proposed by AI agents on pages you can view.</Text> : null}
      {open.map((r) => (
        <ProposalCard key={r.id} r={r} busy={busy} act={act} showPage={showPage} />
      ))}
      {ended.length ? (
        <Stack space="space.100">
          <Heading size="xxsmall">Decided or closed</Heading>
          {ended.map((r) => (
            <ProposalOutcome key={r.id} r={r} showPage={showPage} />
          ))}
        </Stack>
      ) : null}
    </Stack>
  );
}
