/* All-spaces page: damaging edits of every space, on pages the viewer can open. No settings here. */
import React, { useState } from 'react';
import ForgeReconciler, { Heading, SectionMessage, Stack, Text } from '@forge/react';
import type { ActionResult, AllSpacesList, ProposalRow } from './resolvers';
import { call, ResultMessage } from './common';
import { ProposalList } from './proposal-card';
import { ReviewTable, type ReviewList } from './review-table';

const LIMIT = 100;

const loadAllSpaces = (): Promise<ReviewList> => call<AllSpacesList>('allSpacesList', { limit: LIMIT });
const loadProposals = async (): Promise<ProposalRow[]> =>
  (await call<{ rows: ProposalRow[] }>('allSpacesProposals', { limit: LIMIT })).rows;

function App() {
  const [result, setResult] = useState<ActionResult | undefined>();
  const [more, setMore] = useState(false);
  return (
    <Stack space="space.400">
      <Stack space="space.100">
        <Heading size="large">Edit Guard</Heading>
        <Text>
          Edits in every space that removed a lot of a page, newest first. Only pages you can view are listed.
          Restore puts back the version before the edit, as a new version, so nothing is overwritten. Each space's
          settings are on its Edit Guard page; the site default is under Edit Guard in Confluence administration.
        </Text>
      </Stack>
      {result ? <ResultMessage result={result} /> : null}
      {more ? (
        <SectionMessage appearance="information">
          Some older edits are not listed here. Each space's Edit Guard page lists the edits of that space.
        </SectionMessage>
      ) : null}
      <ProposalList load={loadProposals} showPage onResult={setResult} />
      <ReviewTable
        load={loadAllSpaces}
        showSpace
        caption="Damaging edits in all spaces, newest first"
        emptyText="No damaging edits recorded on pages you can view."
        onResult={setResult}
        onMore={setMore}
      />
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
