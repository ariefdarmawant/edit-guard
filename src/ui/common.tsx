/* Pieces shared by the byline panel and the space page. Runs in the browser. */
import React from 'react';
import { Lozenge, SectionMessage, type SectionMessageProps } from '@forge/react';
import { invoke } from '@forge/bridge';
import type { ActionResult, ActionStatus } from './resolvers';
import type { IncidentStatus } from '../store/incidents';

export { when } from './copy';

const STATUS: Record<IncidentStatus, { label: string; appearance: 'moved' | 'inprogress' | 'success' | 'default' }> = {
  open: { label: 'Needs review', appearance: 'moved' },
  'changed-since': { label: 'Changed since', appearance: 'inprogress' },
  restored: { label: 'Restored', appearance: 'success' },
  'auto-restored': { label: 'Restored automatically', appearance: 'success' },
  kept: { label: 'Edit kept', appearance: 'default' },
  dismissed: { label: 'Dismissed', appearance: 'default' },
};

export const StatusLozenge = ({ status }: { status: IncidentStatus }) => (
  <Lozenge appearance={STATUS[status].appearance}>{STATUS[status].label}</Lozenge>
);

/** Confluence's compare view for two versions of a page, site-relative. */
export const compareUrl = (pageId: string, from: number, to: number) =>
  `/wiki/pages/diffpagesbyversion.action?pageId=${encodeURIComponent(pageId)}` +
  `&selectedPageVersions=${from}&selectedPageVersions=${to}`;

const APPEARANCE: Record<ActionStatus, NonNullable<SectionMessageProps['appearance']>> = {
  restored: 'success',
  kept: 'success',
  dismissed: 'success',
  'changed-since': 'warning',
  busy: 'information',
  'not-found': 'warning',
  'not-permitted': 'error',
  'not-allowed': 'warning',
  conflict: 'warning',
  'unknown-user': 'warning',
  error: 'error',
};

export const ResultMessage = ({ result }: { result: ActionResult }) => (
  <SectionMessage appearance={APPEARANCE[result.status]}>{result.message}</SectionMessage>
);

/** For a failed invoke: the resolver threw, or the network dropped. Never shows the raw error. */
export const failed = (): ActionResult => ({
  status: 'error',
  message: 'Edit Guard could not complete that. Try again in a moment.',
});

/** A resolver call. Without request metadata, invoke resolves to the resolver's return value itself. */
export const call = <T,>(key: string, payload?: Record<string, unknown>) => invoke(key, payload) as Promise<T>;
