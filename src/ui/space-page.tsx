/* Space page: every damaging edit Edit Guard found in this space, and the space's settings. */
import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  ButtonGroup,
  DynamicTable,
  Heading,
  Inline,
  Label,
  Link,
  LoadingButton,
  RadioGroup,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  Toggle,
  User,
  xcss,
} from '@forge/react';
import type { SpaceSettings } from '../store/incidents';
import type { ActionResult, DemoResult, SaveResult, SettingsView, SpaceRow } from './resolvers';
import { call, compareUrl, failed, ResultMessage, StatusLozenge, when } from './common';
import { agentReasonText, decidedBy, removedSectionsText, restoredAsText } from './copy';

const LIMIT = 100;
const ROWS_PER_PAGE = 20;

const panel = xcss({
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.large',
  padding: 'space.300',
});

type Action = 'restore' | 'keepEdit' | 'dismiss';
type Busy = { id: string; action: Action } | undefined;

const HEAD = {
  cells: [
    { key: 'page', content: 'Page', width: 22 },
    { key: 'editor', content: 'Editor', width: 16 },
    { key: 'time', content: 'When', width: 11 },
    { key: 'lost', content: 'What was lost', width: 25 },
    { key: 'status', content: 'Status', width: 12 },
    { key: 'actions', content: 'Actions', width: 14 },
  ],
};

function PageCell({ r }: { r: SpaceRow }) {
  return (
    <Stack space="space.025">
      {r.url ? <Link href={r.url}>{r.title || 'Untitled page'}</Link> : <Text>{r.title || 'Untitled page'}</Text>}
      <Text size="small" color="color.text.subtle">
        Edit {r.version}
      </Text>
    </Stack>
  );
}

function LostCell({ r }: { r: SpaceRow }) {
  const sections = removedSectionsText(r.removedHeadings);
  return (
    <Stack space="space.025">
      <Text>{r.level === 'wipe' ? `Emptied: ${r.lost}` : r.lost}</Text>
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

function EditorCell({ r }: { r: SpaceRow }) {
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
function StatusCell({ r }: { r: SpaceRow }) {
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

function Actions({ r, busy, act }: { r: SpaceRow; busy: Busy; act: (id: string, a: Action) => void }) {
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
      return button('keepEdit', 'Keep the edit instead');
    default:
      return null;
  }
}

function Incidents({ onResult }: { onResult: (r: ActionResult) => void }) {
  const [rows, setRows] = useState<SpaceRow[] | undefined>();
  const [loadError, setLoadError] = useState(false);
  const [busy, setBusy] = useState<Busy>();

  const load = useCallback(async () => {
    try {
      setRows(await call<SpaceRow[]>('spaceList', { limit: LIMIT }));
      setLoadError(false);
    } catch {
      setLoadError(true);
    }
  }, []);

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
      caption="Damaging edits, newest first"
      head={HEAD}
      isLoading={rows === undefined}
      rowsPerPage={ROWS_PER_PAGE}
      emptyView={<Text>No damaging edits recorded in this space yet.</Text>}
      rows={(rows ?? []).map((r) => ({
        key: r.id,
        cells: [
          { key: 'page', content: <PageCell r={r} /> },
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

const SENSITIVITY = [
  {
    name: 'sensitivity',
    value: 'normal',
    label: 'Normal: flag an edit that removes half of the text, or 3 headings, tables, images, macros or links',
  },
  {
    name: 'sensitivity',
    value: 'strict',
    label: 'Strict: flag an edit that removes 30% of the text, or 2 headings, tables, images, macros or links',
  },
];

function Settings() {
  const [view, setView] = useState<SettingsView | undefined>();
  const [draft, setDraft] = useState<SpaceSettings | undefined>();
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | undefined>();

  useEffect(() => {
    call<SettingsView>('getSettings').then(
      (v) => {
        setView(v);
        setDraft(v.settings);
      },
      () => setMessage({ ok: false, text: 'Edit Guard could not load the settings for this space.' }),
    );
  }, []);

  if (!view || !draft) {
    return message ? <SectionMessage appearance="error">{message.text}</SectionMessage> : <Spinner label="Loading" />;
  }

  const dirty =
    draft.autoRestore !== view.settings.autoRestore ||
    draft.sensitivity !== view.settings.sensitivity ||
    draft.notify !== view.settings.notify;
  const save = async () => {
    setSaving(true);
    setMessage(undefined);
    try {
      const r = await call<SaveResult>('setSettings', { settings: draft });
      if (r.ok) {
        setView({ ...view, settings: r.settings });
        setDraft(r.settings);
      }
      setMessage({ ok: r.ok, text: r.message });
    } catch {
      setMessage({ ok: false, text: 'Edit Guard could not save the settings. Try again in a moment.' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Stack space="space.400">
      <Box xcss={panel}>
        <Stack space="space.250">
          <Heading size="small">Settings for this space</Heading>
          {!view.canEdit ? (
            <SectionMessage appearance="information">Only space admins can change these settings.</SectionMessage>
          ) : null}
          <Stack space="space.050">
            <Inline space="space.100" alignBlock="center">
              <Toggle
                id="auto-restore"
                isChecked={draft.autoRestore}
                isDisabled={!view.canEdit || saving}
                onChange={() => setDraft({ ...draft, autoRestore: !draft.autoRestore })}
              />
              <Label labelFor="auto-restore">Restore wiped pages automatically</Label>
            </Inline>
            <Text size="small" color="color.text.subtle">
              When an edit empties a page or removes almost all of it, Edit Guard puts the previous version back at
              once. Anyone who can edit the page can keep the edit instead.
            </Text>
          </Stack>
          <Stack space="space.050">
            <Inline space="space.100" alignBlock="center">
              <Toggle
                id="notify"
                isChecked={draft.notify}
                isDisabled={!view.canEdit || saving}
                onChange={() => setDraft({ ...draft, notify: !draft.notify })}
              />
              <Label labelFor="notify">Comment on the page and mention the editor</Label>
            </Inline>
            <Text size="small" color="color.text.subtle">
              When Edit Guard restores or flags an edit, it adds a page comment that mentions the person who made the
              edit, so Confluence tells them. The comment says what was removed in counts only, never the text.
            </Text>
          </Stack>
          <Stack space="space.050">
            <Label labelFor="sensitivity">Sensitivity</Label>
            <RadioGroup
              name="sensitivity"
              options={SENSITIVITY}
              value={draft.sensitivity}
              isDisabled={!view.canEdit || saving}
              onChange={(e) =>
                setDraft({ ...draft, sensitivity: e.target.value === 'strict' ? 'strict' : 'normal' })
              }
            />
            <Text size="small" color="color.text.subtle">
              At both levels, an edit that removes every image or every table on a page is flagged too.
            </Text>
          </Stack>
          {message ? (
            <SectionMessage appearance={message.ok ? 'success' : 'error'}>{message.text}</SectionMessage>
          ) : null}
          <Inline>
            <LoadingButton
              appearance="primary"
              isLoading={saving}
              isDisabled={!view.canEdit || !dirty}
              onClick={() => void save()}
            >
              Save settings
            </LoadingButton>
          </Inline>
        </Stack>
      </Box>
      {view.canEdit ? <DemoPages /> : null}
    </Stack>
  );
}

const DEMO_APPEARANCE = { done: 'success', partial: 'warning', 'not-permitted': 'error', error: 'error' } as const;

/** Space admins only: adds the four demo pages to this space, as the admin. */
function DemoPages() {
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<DemoResult | undefined>();
  const add = async () => {
    setRunning(true);
    setResult(undefined);
    try {
      setResult(await call<DemoResult>('addDemoPages'));
    } catch {
      setResult({ status: 'error', message: failed().message, created: [], skipped: [], failed: [] });
    } finally {
      setRunning(false);
    }
  };
  return (
    <Box xcss={panel}>
      <Stack space="space.150">
        <Heading size="small">Demo pages</Heading>
        <Text>
          Adds four sample pages to this space, created as you: a payments runbook, an API reference, an onboarding
          guide and release notes. Wipe or cut one to see Edit Guard at work. A page whose title is already in the
          space is left as it is.
        </Text>
        {result ? <SectionMessage appearance={DEMO_APPEARANCE[result.status]}>{result.message}</SectionMessage> : null}
        <Inline>
          <LoadingButton isLoading={running} onClick={() => void add()}>
            Add demo pages to this space
          </LoadingButton>
        </Inline>
      </Stack>
    </Box>
  );
}

function App() {
  const [result, setResult] = useState<ActionResult | undefined>();
  return (
    <Stack space="space.400">
      <Stack space="space.100">
        <Heading size="large">Edit Guard</Heading>
        <Text>
          Edits in this space that removed a lot of a page. Restore puts back the version before the edit, as a new
          version, so nothing is overwritten.
        </Text>
      </Stack>
      {result ? <ResultMessage result={result} /> : null}
      <Incidents onResult={setResult} />
      <Settings />
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
