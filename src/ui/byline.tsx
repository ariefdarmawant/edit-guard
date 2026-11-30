/*
 * Byline panel on every page: changes AI agents proposed (Approve / Decline), risky edits on this page, and
 * Restore / Keep the edit instead / Dismiss.
 */
import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  ButtonGroup,
  Heading,
  Inline,
  LinkButton,
  LoadingButton,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  User,
  xcss,
} from '@forge/react';
import { router } from '@forge/bridge';
import type { Incident } from '../store/incidents';
import type { ActionResult, PageStatus } from './resolvers';
import { call, compareUrl, failed, ResultMessage, StatusLozenge, when } from './common';
import { ProposalCard, ProposalOutcome, useProposalActions } from './proposal-card';
import {
  AGENT_HELD_TEXT,
  agentReasonText,
  autoRestoredTail,
  decidedBy,
  keepLabel,
  removedSectionsText,
  ELSEWHERE_TEXT,
  restoredAsText,
  STUB_TEXT,
} from './copy';
import { lossSummary } from '../score/summary';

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

type Action = 'restore' | 'keepEdit' | 'dismiss';
type Busy = { id: string; action: Action } | undefined;

/** Removed section titles and the removed text, while the record keeps them (cleared once resolved). */
const Removed = ({ i }: { i: Incident }) => {
  const sections = removedSectionsText(i.report.removedHeadings);
  return (
    <>
      {sections ? <Text>{sections}</Text> : null}
      {i.report.excerpt ? (
        <Stack space="space.050">
          <Text size="small" color="color.text.subtle">
            Removed text
          </Text>
          <Box xcss={quote}>
            <Text>{i.report.excerpt}</Text>
          </Box>
        </Stack>
      ) : null}
    </>
  );
};

/** The editor, or plain words when the record has no account id (the space list does the same). */
const Editor = ({ i }: { i: Incident }) => (i.editorId ? <User accountId={i.editorId} /> : <>an unknown editor</>);

const EditedBy = ({ i }: { i: Incident }) => (
  <Text>
    Edit {i.version} by <Editor i={i} />, {when(i.at)}
  </Text>
);

type CardProps = { i: Incident; busy: Busy; act: (id: string, action: Action) => void };

function OpenCard({ i, busy, act }: CardProps) {
  const running = busy?.id === i.id;
  const changed = i.status === 'changed-since';
  return (
    <Box xcss={card}>
      <Stack space="space.150">
        <Inline spread="space-between" alignBlock="center" space="space.100">
          <Heading size="xsmall">Removed {lossSummary(i.report)}</Heading>
          <StatusLozenge status={i.status} />
        </Inline>
        <EditedBy i={i} />
        {i.report.stub ? <Text>{STUB_TEXT}</Text> : null}
        {i.report.elsewhere ? <Text>{ELSEWHERE_TEXT}</Text> : null}
        {i.agentReason !== undefined ? (
          <Stack space="space.050">
            <Text>
              An AI agent made this edit through Edit Guard, signed in as <Editor i={i} />.
            </Text>
            <Text>{agentReasonText(i.agentReason)}</Text>
          </Stack>
        ) : null}
        <Removed i={i} />
        {changed ? (
          <SectionMessage appearance="warning">
            {i.note ??
              'The page was edited again after this, so a restore would also undo the later edits. Compare the versions and restore by hand if needed.'}
          </SectionMessage>
        ) : i.note ? (
          <SectionMessage appearance="information">{i.note}</SectionMessage>
        ) : null}
        <ButtonGroup label="Decide on this edit">
          {changed ? null : (
            <LoadingButton
              appearance="primary"
              isLoading={running && busy?.action === 'restore'}
              isDisabled={busy !== undefined}
              onClick={() => act(i.id, 'restore')}
            >
              Restore
            </LoadingButton>
          )}
          <LinkButton href={compareUrl(i.pageId, i.prevVersion, i.version)} target="_blank">
            Compare versions
          </LinkButton>
          <LoadingButton
            appearance="subtle"
            isLoading={running && busy?.action === 'dismiss'}
            isDisabled={busy !== undefined}
            onClick={() => act(i.id, 'dismiss')}
          >
            Dismiss
          </LoadingButton>
        </ButtonGroup>
      </Stack>
    </Box>
  );
}

function AutoCard({ i, busy, act }: CardProps) {
  return (
    <SectionMessage appearance="success" title="Restored automatically">
      <Stack space="space.150">
        <Text>
          Edit {i.version} by <Editor i={i} />
          {autoRestoredTail(i)}
        </Text>
        {i.agentReason !== undefined ? (
          <Stack space="space.050">
            <Text>{AGENT_HELD_TEXT}</Text>
            <Text>{agentReasonText(i.agentReason)}</Text>
          </Stack>
        ) : null}
        <Removed i={i} />
        {i.agentReason === undefined ? <Text>If the edit was meant, keep it instead.</Text> : null}
        <ButtonGroup label="Decide on the restore">
          <LoadingButton
            isLoading={busy?.id === i.id}
            isDisabled={busy !== undefined}
            onClick={() => act(i.id, 'keepEdit')}
          >
            {keepLabel(i)}
          </LoadingButton>
          <LinkButton href={compareUrl(i.pageId, i.prevVersion, i.version)} target="_blank" appearance="subtle">
            Compare versions
          </LinkButton>
        </ButtonGroup>
      </Stack>
    </SectionMessage>
  );
}

/** A decision a person made on this page in the last day: who, when, and which versions a restore used. */
function Decided({ i }: { i: Incident }) {
  const by = decidedBy(i.status);
  const versions = i.status === 'restored' ? restoredAsText(i) : '';
  return (
    <Text>
      Edit {i.version}: {by ?? 'Handled'} {i.resolvedBy ? <User accountId={i.resolvedBy} /> : 'someone'}
      {i.resolvedAt ? `, ${when(i.resolvedAt)}` : ''}.{versions ? ` ${versions}` : ''}
    </Text>
  );
}

function App() {
  const [status, setStatus] = useState<PageStatus | undefined>();
  const [loadError, setLoadError] = useState(false);
  const [result, setResult] = useState<ActionResult | undefined>();
  const [busy, setBusy] = useState<Busy>();

  const load = useCallback(async () => {
    try {
      setStatus(await call<PageStatus>('pageStatus'));
      setLoadError(false);
    } catch {
      setLoadError(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const proposals = useProposalActions(setResult, load);

  const act = async (id: string, action: Action) => {
    setBusy({ id, action });
    setResult(undefined);
    try {
      setResult(await call<ActionResult>(action, { incidentId: id }));
    } catch {
      setResult(failed());
    } finally {
      setBusy(undefined);
      await load();
    }
  };

  if (loadError && !status) {
    return (
      <Stack space="space.100">
        <SectionMessage appearance="error">Edit Guard could not load this page's edits.</SectionMessage>
        <Button onClick={() => void load()}>Try again</Button>
      </Stack>
    );
  }
  if (!status) return <Spinner label="Loading" />;

  const pageChanged = result?.status === 'restored' || result?.status === 'kept' || result?.status === 'approved';
  const nothing =
    !status.open.length &&
    !status.lastAuto &&
    !status.recent?.length &&
    !status.proposals?.length &&
    !status.recentProposals?.length;
  return (
    <Stack space="space.200">
      {result ? <ResultMessage result={result} /> : null}
      {pageChanged ? (
        <Button appearance="primary" onClick={() => void router.reload()}>
          Reload page
        </Button>
      ) : null}
      {status.proposals?.map((r) => (
        <ProposalCard key={r.id} r={r} busy={proposals.busy} act={proposals.act} />
      ))}
      {status.lastAuto ? <AutoCard i={status.lastAuto} busy={busy} act={act} /> : null}
      {status.open.map((i) => (
        <OpenCard key={i.id} i={i} busy={busy} act={act} />
      ))}
      {status.recent?.length || status.recentProposals?.length ? (
        <Stack space="space.100">
          <Heading size="xxsmall">Recent decisions</Heading>
          {status.recentProposals?.map((r) => (
            <ProposalOutcome key={r.id} r={r} />
          ))}
          {status.recent?.map((i) => (
            <Decided key={i.id} i={i} />
          ))}
        </Stack>
      ) : null}
      {nothing && !result ? <Text>No risky edits or proposed changes recorded on this page.</Text> : null}
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
