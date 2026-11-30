/* Space page: every damaging edit Edit Guard found in this space, and the space's settings. */
import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Heading,
  Inline,
  Label,
  LoadingButton,
  RadioGroup,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  Toggle,
  xcss,
} from '@forge/react';
import type { CommentsSetting, SpaceSettings } from '../store/incidents';
import type { ActionResult, DemoResult, SaveResult, SettingsView, SpaceRow } from './resolvers';
import { call, failed, ResultMessage } from './common';
import { COMMENT_OPTIONS, SENSITIVITY_OPTIONS } from './copy';
import { ReviewTable, type ReviewList } from './review-table';

const LIMIT = 100;

const panel = xcss({
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'radius.large',
  padding: 'space.300',
});

const loadSpaceList = async (): Promise<ReviewList> => ({ rows: await call<SpaceRow[]>('spaceList', { limit: LIMIT }) });

const commentsOf = (value: string): CommentsSetting =>
  COMMENT_OPTIONS.find((o) => o.value === value)?.value ?? 'auto-restores';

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
    draft.comments !== view.settings.comments;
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
            <Label labelFor="comments">Page comments</Label>
            <RadioGroup
              name="comments"
              options={COMMENT_OPTIONS}
              value={draft.comments}
              isDisabled={!view.canEdit || saving}
              onChange={(e) => setDraft({ ...draft, comments: commentsOf(e.target.value) })}
            />
            <Text size="small" color="color.text.subtle">
              The comment mentions the person who made the edit, so Confluence tells them, and says what was removed in
              counts only, never the text.
            </Text>
          </Stack>
          <Stack space="space.050">
            <Label labelFor="sensitivity">Sensitivity</Label>
            <RadioGroup
              name="sensitivity"
              options={SENSITIVITY_OPTIONS}
              value={draft.sensitivity}
              isDisabled={!view.canEdit || saving}
              onChange={(e) =>
                setDraft({ ...draft, sensitivity: e.target.value === 'strict' ? 'strict' : 'normal' })
              }
            />
            <Text size="small" color="color.text.subtle">
              At both levels, an edit is flagged too when it removes every table, or every image of a page that had 2
              or more. A table counts as removed only when the page has fewer tables and its words are gone, so editing
              a table that stays, or turning one into a list, is not flagged.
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
