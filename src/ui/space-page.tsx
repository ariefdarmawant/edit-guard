/* Space page: every damaging edit Edit Guard found in this space, and the space's settings. */
import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Heading,
  Inline,
  LoadingButton,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  xcss,
} from '@forge/react';
import type { SpaceSettings } from '../store/incidents';
import type { ActionResult, ClearResult, DemoResult, ProposalRow, SaveResult, SettingsView, SpaceRow } from './resolvers';
import { call, failed, ResultMessage } from './common';
import { settingsSourceText } from './copy';
import { ProposalList } from './proposal-card';
import { ReviewTable, type ReviewList } from './review-table';
import { LastChanged, SettingsForm } from './settings-form';

const LIMIT = 100;

const panel = xcss({
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.large',
  padding: 'space.300',
});

const loadSpaceList = async (): Promise<ReviewList> => ({ rows: await call<SpaceRow[]>('spaceList', { limit: LIMIT }) });
const loadProposals = (): Promise<ProposalRow[]> => call<ProposalRow[]>('spaceProposals', { limit: LIMIT });

/** Where this space's settings come from, who last changed them, and "Use the site default". */
function Source({ view, onCleared }: { view: SettingsView; onCleared: () => void }) {
  const [clearing, setClearing] = useState(false);
  const [message, setMessage] = useState<ClearResult | undefined>();
  const clear = async () => {
    setClearing(true);
    setMessage(undefined);
    try {
      const r = await call<ClearResult>('useSiteDefault');
      setMessage(r);
      if (r.ok) onCleared();
    } catch {
      setMessage({ ok: false, message: failed().message });
    } finally {
      setClearing(false);
    }
  };
  return (
    <Stack space="space.100">
      <Text>{settingsSourceText(view.source)}</Text>
      {view.source === 'space' ? (
        <LastChanged settings={view.settings} />
      ) : (
        <LastChanged settings={view.site} prefix="The site default was last changed by" />
      )}
      {message ? <SectionMessage appearance={message.ok ? 'success' : 'error'}>{message.message}</SectionMessage> : null}
      {view.source === 'space' && view.canEdit ? (
        <Inline>
          <LoadingButton isLoading={clearing} onClick={() => void clear()}>
            Use the site default
          </LoadingButton>
        </Inline>
      ) : null}
    </Stack>
  );
}

function Settings() {
  const [view, setView] = useState<SettingsView | undefined>();
  const [error, setError] = useState(false);

  const load = useCallback(() => {
    call<SettingsView>('getSettings').then(
      (v) => {
        setView(v);
        setError(false);
      },
      () => setError(true),
    );
  }, []);
  useEffect(load, [load]);

  if (!view) {
    return error ? (
      <SectionMessage appearance="error">Edit Guard could not load the settings for this space.</SectionMessage>
    ) : (
      <Spinner label="Loading" />
    );
  }

  return (
    <Stack space="space.400">
      <Box xcss={panel}>
        <Stack space="space.250">
          <Heading size="small">Settings for this space</Heading>
          {!view.canEdit ? (
            <SectionMessage appearance="information">Only space admins can change these settings.</SectionMessage>
          ) : null}
          <Source view={view} onCleared={load} />
          <SettingsForm
            settings={view.settings}
            canEdit={view.canEdit}
            saveLabel="Save settings"
            saveNote={view.source === 'space' ? undefined : 'Saving gives this space its own settings.'}
            onSave={(settings: SpaceSettings) => call<SaveResult>('setSettings', { settings })}
            onSaved={load}
          />
        </Stack>
      </Box>
      {view.canEdit ? <DemoPages onSettingsChanged={load} /> : null}
    </Stack>
  );
}

const DEMO_APPEARANCE = { done: 'success', partial: 'warning', 'not-permitted': 'error', error: 'error' } as const;

/** Space admins only: adds the four demo pages to this space, as the admin, and turns on automatic restore here. */
function DemoPages({ onSettingsChanged }: { onSettingsChanged: () => void }) {
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<DemoResult | undefined>();
  const add = async () => {
    setRunning(true);
    setResult(undefined);
    try {
      const r = await call<DemoResult>('addDemoPages');
      setResult(r);
      if (r.autoRestore === 'turned-on') onSettingsChanged();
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
          guide and release notes. It also turns on automatic restore in this space, keeping its other settings. Wipe
          or cut one of the pages to see Edit Guard at work. A page whose title is already in the space is left as it
          is.
        </Text>
        {result ? <SectionMessage appearance={DEMO_APPEARANCE[result.status]}>{result.message}</SectionMessage> : null}
        <Inline>
          <LoadingButton isLoading={running} onClick={() => void add()}>
            Add demo pages and turn on automatic restore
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
      <ProposalList load={loadProposals} showPage onResult={setResult} />
      <ReviewTable
        load={loadSpaceList}
        caption="Damaging edits, newest first"
        emptyText="No damaging edits recorded in this space yet."
        onResult={setResult}
      />
      <Settings />
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
