/* The three Edit Guard settings, shared by the space page and the site default page. Runs in the browser. */
import React, { useEffect, useState } from 'react';
import { Inline, Label, LoadingButton, RadioGroup, SectionMessage, Stack, Text, Toggle, User } from '@forge/react';
import type { CommentsSetting, SpaceSettings } from '../store/incidents';
import type { SaveResult } from './resolvers';
import { COMMENT_OPTIONS, SENSITIVITY_OPTIONS, when } from './copy';

const commentsOf = (value: string): CommentsSetting =>
  COMMENT_OPTIONS.find((o) => o.value === value)?.value ?? 'auto-restores';

/** "Last changed by <user>, <time>", from the audit fields the store sets; nothing when never saved. */
export function LastChanged({ settings, prefix = 'Last changed by' }: { settings: SpaceSettings; prefix?: string }) {
  if (!settings.updatedAt) return null;
  return (
    <Text size="small" color="color.text.subtle">
      {prefix} {settings.updatedBy ? <User accountId={settings.updatedBy} /> : 'someone'}, {when(settings.updatedAt)}.
    </Text>
  );
}

type Props = {
  /** The settings shown; the form resets to them whenever they change. */
  settings: SpaceSettings;
  canEdit: boolean;
  saveLabel: string;
  /** Under the Save button, for example that saving gives a space its own settings. */
  saveNote?: string;
  onSave: (s: SpaceSettings) => Promise<SaveResult>;
  /** Called with the saved settings after a successful save. */
  onSaved: (s: SpaceSettings) => void;
};

export function SettingsForm({ settings, canEdit, saveLabel, saveNote, onSave, onSaved }: Props) {
  const [draft, setDraft] = useState<SpaceSettings>(settings);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | undefined>();
  useEffect(() => setDraft(settings), [settings]);

  const dirty =
    draft.autoRestore !== settings.autoRestore ||
    draft.sensitivity !== settings.sensitivity ||
    draft.comments !== settings.comments;
  const save = async () => {
    setSaving(true);
    setMessage(undefined);
    try {
      const { autoRestore, sensitivity, comments } = draft;
      const r = await onSave({ autoRestore, sensitivity, comments });
      if (r.ok) onSaved(r.settings);
      setMessage({ ok: r.ok, text: r.message });
    } catch {
      setMessage({ ok: false, text: 'Edit Guard could not save the settings. Try again in a moment.' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Stack space="space.250">
      <Stack space="space.050">
        <Inline space="space.100" alignBlock="center">
          <Toggle
            id="auto-restore"
            isChecked={draft.autoRestore}
            isDisabled={!canEdit || saving}
            onChange={() => setDraft({ ...draft, autoRestore: !draft.autoRestore })}
          />
          <Label labelFor="auto-restore">Restore wiped pages automatically</Label>
        </Inline>
        <Text size="small" color="color.text.subtle">
          Off: Edit Guard flags damaging edits for review and changes no page. On: when an edit removes 90% or more of
          a page's text and keeps almost none of its tables, images and macros, Edit Guard puts the previous version
          back at once. A page replaced by a short note, or by a macro that shows content from elsewhere, is only
          flagged. Anyone who can edit the page can keep the edit instead.
        </Text>
      </Stack>
      <Stack space="space.050">
        <Label labelFor="comments">Page comments</Label>
        <RadioGroup
          name="comments"
          options={COMMENT_OPTIONS}
          value={draft.comments}
          isDisabled={!canEdit || saving}
          onChange={(e) => setDraft({ ...draft, comments: commentsOf(e.target.value) })}
        />
        <Text size="small" color="color.text.subtle">
          The comment mentions the person who made the edit, so Confluence tells them, and says what was removed in
          counts only, never the text. An AI agent's change, a page replaced by a short note or by content from
          elsewhere, and a page Edit Guard stopped restoring always get a comment unless this is Never.
        </Text>
      </Stack>
      <Stack space="space.050">
        <Label labelFor="sensitivity">Sensitivity</Label>
        <RadioGroup
          name="sensitivity"
          options={SENSITIVITY_OPTIONS}
          value={draft.sensitivity}
          isDisabled={!canEdit || saving}
          onChange={(e) => setDraft({ ...draft, sensitivity: e.target.value === 'strict' ? 'strict' : 'normal' })}
        />
        <Text size="small" color="color.text.subtle">
          At both levels, an edit is flagged too when it removes every table, or every image of a page that had 2 or
          more, or a code block with content. A table counts as removed only when the page has fewer tables and its
          words are gone, so editing a table that stays, or turning one into a list, is not flagged.
        </Text>
      </Stack>
      {message ? <SectionMessage appearance={message.ok ? 'success' : 'error'}>{message.text}</SectionMessage> : null}
      <Stack space="space.050">
        <Inline>
          <LoadingButton appearance="primary" isLoading={saving} isDisabled={!canEdit || !dirty} onClick={() => void save()}>
            {saveLabel}
          </LoadingButton>
        </Inline>
        {saveNote && canEdit ? (
          <Text size="small" color="color.text.subtle">
            {saveNote}
          </Text>
        ) : null}
      </Stack>
    </Stack>
  );
}
