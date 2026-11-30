/* The review table shared by the space page and the all-spaces page: rows, cells and their actions. */
import React, { useCallback, useEffect, useState } from 'react';
import { Button, ButtonGroup, DynamicTable, Link, LoadingButton, SectionMessage, Stack, Text, User } from '@forge/react';
import type { ActionResult, AllSpacesRow, SpaceRow } from './resolvers';
import { call, compareUrl, failed, StatusLozenge, when } from './common';
import {
  agentReasonText,
  decidedBy,
  ELSEWHERE_TEXT,
  keepLabel,
  removedSectionsText,
  restoredAsText,
  STUB_TEXT,
} from './copy';

const ROWS_PER_PAGE = 20;

/** A space page row, or an all-spaces row that also names its space. */
export type ReviewRow = SpaceRow & Partial<Pick<AllSpacesRow, 'spaceId' | 'spaceKey' | 'spaceName'>>;
export type ReviewList = { rows: ReviewRow[]; more?: boolean };

type Action = 'restore' | 'keepEdit' | 'dismiss';
type Busy = { id: string; action: Action } | undefined;

function PageCell({ r }: { r: ReviewRow }) {
  return (
    <Stack space="space.025">
      {r.url ? <Link href={r.url}>{r.title || 'Untitled page'}</Link> : <Text>{r.title || 'Untitled page'}</Text>}
      <Text size="small" color="color.text.subtle">
        Edit {r.version}
      </Text>
    </Stack>
  );
}

function LostCell({ r }: { r: ReviewRow }) {
  const sections = removedSectionsText(r.removedHeadings);
  return (
    <Stack space="space.025">
      <Text>{r.level === 'wipe' ? `Emptied: ${r.lost}` : r.lost}</Text>
      {r.stub ? <Text size="small">{STUB_TEXT}</Text> : null}
      {r.elsewhere ? <Text size="small">{ELSEWHERE_TEXT}</Text> : null}
      {sections ? <Text size="small">{sections}</Text> : null}
      {r.excerpt ? (
        <Text size="small" color="color.text.subtle" maxLines={2}>
          {r.excerpt}
        </Text>
      ) : null}
      {r.agentReason ? <Text size="small">{agentReasonText(r.agentReason)}</Text> : null}
      {r.note ? (
        <Text size="small" color="color.text.warning">
          {r.note}
        </Text>
      ) : null}
    </Stack>
  );
}

function EditorCell({ r }: { r: ReviewRow }) {
  return (
    <Stack space="space.025">
      {r.editorId ? <User accountId={r.editorId} /> : <Text>Unknown</Text>}
      {r.agentReason ? (
        <Text size="small" color="color.text.subtle">
          Through an AI agent, as this person
        </Text>
      ) : null}
    </Stack>
  );
}

/** The status, who decided and when (A5), and the versions a restore used (B4). */
function StatusCell({ r }: { r: ReviewRow }) {
  const by = decidedBy(r.status);
  const versions = r.status === 'restored' || r.status === 'auto-restored' ? restoredAsText(r) : '';
  return (
    <Stack space="space.050">
      <StatusLozenge status={r.status} />
      {by ? (
        <Text size="small">
          {by} {r.resolvedBy ? <User accountId={r.resolvedBy} /> : 'someone'}
          {r.resolvedAt ? `, ${when(r.resolvedAt)}` : ''}
        </Text>
      ) : null}
      {versions ? (
        <Text size="small" color="color.text.subtle">
          {versions}
        </Text>
      ) : null}
    </Stack>
  );
}

function Actions({ r, busy, act }: { r: ReviewRow; busy: Busy; act: (id: string, a: Action) => void }) {
  const button = (action: Action, label: string, appearance?: 'primary' | 'subtle') => (
    <LoadingButton
      spacing="compact"
      appearance={appearance}
      isLoading={busy?.id === r.id && busy.action === action}
      isDisabled={busy !== undefined}
      onClick={() => act(r.id, action)}
    >
      {label}
    </LoadingButton>
  );
  switch (r.status) {
    case 'open':
      return (
        <ButtonGroup label="Decide on this edit">
          {button('restore', 'Restore', 'primary')}
          <Link href={compareUrl(r.pageId, r.prevVersion, r.version)} openNewTab>
            Compare
          </Link>
          {button('dismiss', 'Dismiss', 'subtle')}
        </ButtonGroup>
      );
    case 'changed-since':
      return (
        <ButtonGroup label="Decide on this edit">
          <Link href={compareUrl(r.pageId, r.prevVersion, r.version)} openNewTab>
            Compare
          </Link>
          {button('dismiss', 'Dismiss', 'subtle')}
        </ButtonGroup>
      );
    case 'restored':
    case 'auto-restored':
      return button('keepEdit', keepLabel(r));
    default:
      return null;
  }
}

const column = (key: string, content: string, width: number) => ({ key, content, width });
const HEAD = {
  cells: [
    column('page', 'Page', 22),
    column('editor', 'Editor', 16),
    column('time', 'When', 11),
    column('lost', 'What was lost', 25),
    column('status', 'Status', 12),
    column('actions', 'Actions', 14),
  ],
};
const HEAD_WITH_SPACE = {
  cells: [
    column('page', 'Page', 18),
    column('space', 'Space', 12),
    column('editor', 'Editor', 14),
    column('time', 'When', 10),
    column('lost', 'What was lost', 22),
    column('status', 'Status', 12),
    column('actions', 'Actions', 12),
  ],
};

function SpaceCell({ r }: { r: ReviewRow }) {
  if (!r.spaceKey) return <Text color="color.text.subtle">Unknown space</Text>;
  return <Link href={`/wiki/spaces/${encodeURIComponent(r.spaceKey)}`}>{r.spaceName || r.spaceKey}</Link>;
}

/**
 * The list of damaging edits with Restore, Compare, Keep the edit instead and Dismiss. `load` reads the
 * rows from the resolver; after every action the list is read again, since the resolver returns no row.
 */
export function ReviewTable({
  load: read,
  showSpace = false,
  caption,
  emptyText,
  onResult,
  onMore,
}: {
  load: () => Promise<ReviewList>;
  showSpace?: boolean;
  caption: string;
  emptyText: string;
  onResult: (r: ActionResult) => void;
  /** Told whether the resolver stopped before it found every row the user can view. */
  onMore?: (more: boolean) => void;
}) {
  const [rows, setRows] = useState<ReviewRow[] | undefined>();
  const [loadError, setLoadError] = useState(false);
  const [busy, setBusy] = useState<Busy>();

  const load = useCallback(async () => {
    try {
      const list = await read();
      setRows(list.rows);
      onMore?.(list.more === true);
      setLoadError(false);
    } catch {
      setLoadError(true);
    }
  }, [read, onMore]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (id: string, action: Action) => {
    setBusy({ id, action });
    try {
      onResult(await call<ActionResult>(action, { incidentId: id }));
    } catch {
      onResult(failed());
    } finally {
      setBusy(undefined);
      await load();
    }
  };

  if (loadError && !rows) {
    return (
      <Stack space="space.100">
        <SectionMessage appearance="error">Edit Guard could not load the list of edits.</SectionMessage>
        <Button onClick={() => void load()}>Try again</Button>
      </Stack>
    );
  }

  return (
    <DynamicTable
      caption={caption}
      head={showSpace ? HEAD_WITH_SPACE : HEAD}
      isLoading={rows === undefined}
      rowsPerPage={ROWS_PER_PAGE}
      emptyView={<Text>{emptyText}</Text>}
      rows={(rows ?? []).map((r) => ({
        key: r.id,
        cells: [
          { key: 'page', content: <PageCell r={r} /> },
          ...(showSpace ? [{ key: 'space', content: <SpaceCell r={r} /> }] : []),
          { key: 'editor', content: <EditorCell r={r} /> },
          { key: 'time', content: <Text>{when(r.at)}</Text> },
          { key: 'lost', content: <LostCell r={r} /> },
          { key: 'status', content: <StatusCell r={r} /> },
          { key: 'actions', content: <Actions r={r} busy={busy} act={act} /> },
        ],
      }))}
    />
  );
}
