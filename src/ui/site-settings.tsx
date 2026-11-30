/* Confluence admin page: the site default for every space without settings of its own. */
import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, { Heading, SectionMessage, Spinner, Stack, Text } from '@forge/react';
import type { SpaceSettings } from '../store/incidents';
import type { SaveResult, SiteSettingsView } from './resolvers';
import { call } from './common';
import { LastChanged, SettingsForm } from './settings-form';

function App() {
  const [view, setView] = useState<SiteSettingsView | undefined>();
  const [error, setError] = useState(false);
  const load = useCallback(() => {
    call<SiteSettingsView>('getSiteSettings').then(
      (v) => {
        setView(v);
        setError(false);
      },
      () => setError(true),
    );
  }, []);
  useEffect(load, [load]);

  return (
    <Stack space="space.300">
      <Stack space="space.100">
        <Heading size="large">Edit Guard</Heading>
        <Text>
          The site default applies to every space that has no settings of its own. Space admins can give a space its
          own settings, or put it back on this default, on the space's Edit Guard page.
        </Text>
      </Stack>
      {!view ? (
        error ? (
          <SectionMessage appearance="error">Edit Guard could not load the site default.</SectionMessage>
        ) : (
          <Spinner label="Loading" />
        )
      ) : (
        <Stack space="space.250">
          {!view.canEdit ? (
            <SectionMessage appearance="information">Only Confluence admins can change the site default.</SectionMessage>
          ) : null}
          {view.saved ? (
            <LastChanged settings={view.settings} />
          ) : (
            <Text size="small" color="color.text.subtle">
              Not changed yet: this is Edit Guard's built-in default, which flags edits and restores nothing
              automatically.
            </Text>
          )}
          <SettingsForm
            settings={view.settings}
            canEdit={view.canEdit}
            saveLabel="Save site default"
            onSave={(settings: SpaceSettings) => call<SaveResult>('setSiteSettings', { settings })}
            onSaved={load}
          />
        </Stack>
      )}
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
