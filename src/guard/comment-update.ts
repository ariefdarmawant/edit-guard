import type * as confluence from '../confluence/client';
import { Conflict, ConfluenceError } from '../confluence/client';
import type { IncidentStore } from '../store/incidents';

/** The comment update after an action is a courtesy: the caller never waits longer than this for it. */
export const FOLLOW_UP_TIMEOUT_MS = 3_000;

export type CommentDeps = {
  client: Pick<typeof confluence, 'updateFooterComment'>;
  store: Pick<IncidentStore, 'getComment' | 'putComment'>;
};

/**
 * Adds one line to the comment Edit Guard posted under `key` (an incident id, or `proposal:<id>`), as the
 * app. Does nothing when there is no such comment. Never throws and never waits longer than `timeoutMs`: a
 * slow or failed update must not hold up or fail the action, so it only shows in the log line.
 *
 * The reference is read right before each PUT: an earlier update that outlived its timeout may have moved
 * the comment on. A 409 means it did (the app cannot read comments, it has no read scope), so the reference
 * is read once more and the update tried once more on top of it.
 */
export async function appendToComment(
  key: string,
  line: string,
  { client, store }: CommentDeps,
  log: { pageId: string; version?: number },
  timeoutMs = FOLLOW_UP_TIMEOUT_MS,
): Promise<void> {
  const attempt = async (): Promise<boolean> => {
    const ref = await store.getComment(key);
    if (!ref) return false;
    const body = ref.body + line;
    const out = await client.updateFooterComment(ref.id, body, ref.version + 1, 'app');
    // A late update of an older decision must not move the stored version back.
    const stored = await store.getComment(key);
    if (!stored || stored.version < out.version) await store.putComment(key, { id: ref.id, version: out.version, body });
    return true;
  };
  const update = async () => {
    let done: boolean;
    try {
      done = await attempt();
    } catch (e) {
      if (!(e instanceof Conflict)) throw e;
      done = await attempt();
    }
    if (done) console.log(JSON.stringify({ action: 'comment-update', ...log, result: 'ok' }));
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
  });
  try {
    await Promise.race([update(), timeout]);
  } catch (e) {
    console.error(
      JSON.stringify({
        action: 'comment-update',
        ...log,
        result: 'error',
        errorKind: e instanceof Error ? e.name : typeof e,
        status: e instanceof ConfluenceError ? e.status : undefined,
      }),
    );
  } finally {
    clearTimeout(timer);
  }
}
