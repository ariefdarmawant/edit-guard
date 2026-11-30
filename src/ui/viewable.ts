import type * as confluence from '../confluence/client';
import type { Incident, IncidentStore } from '../store/incidents';

/*
 * The one read of flagged edits across pages: incidents newest first, of one space or of every space,
 * keeping only those on pages the calling user can view. Shared by the all-spaces page and the
 * list-flagged-edits MCP tool, so both apply the same as-user view check.
 */

export type PageView = NonNullable<Awaited<ReturnType<typeof confluence.viewPage>>>;
export type Viewable = { incident: Incident; view: PageView };

export type ViewableOptions = {
  /** At most this many store reads of `limit` incidents each, looking for rows the user can view. */
  maxReads: number;
  /** Pages checked at once, so one list does not burst the user's rate limit. */
  inParallel: number;
  /** Told about a view check that failed; the page is then left out (fail closed). */
  onViewError: (pageId: string, err: unknown) => void;
};

async function mapInBatches<T, R>(items: T[], size: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) out.push(...(await Promise.all(items.slice(i, i + size).map(fn))));
  return out;
}

/**
 * Up to `limit` incidents on pages the user can view, newest first. Reads `limit` incidents at a time and
 * checks each page once, until `limit` rows are found, the incidents run out, or `maxReads` reads are done.
 * `more` is true when the read cap stopped it before `limit` rows were found and more incidents exist.
 * A failed store read throws; a failed view check only leaves that page out.
 */
export async function listViewable(
  store: Pick<IncidentStore, 'listPage'>,
  client: Pick<typeof confluence, 'viewPage'>,
  scope: { spaceId?: string },
  limit: number,
  opts: ViewableOptions,
): Promise<{ items: Viewable[]; more: boolean; reads: number }> {
  const views = new Map<string, PageView | undefined>();
  const seen = new Set<string>();
  const items: Viewable[] = [];
  let cursor: string | undefined;
  let reads = 0;
  do {
    const page = await store.listPage(scope, limit, cursor);
    cursor = page.cursor;
    reads++;
    const fresh = page.incidents.filter((i) => !seen.has(i.id));
    fresh.forEach((i) => seen.add(i.id));
    const unchecked = [...new Set(fresh.map((i) => i.pageId))].filter((id) => !views.has(id));
    const checked = await mapInBatches(unchecked, opts.inParallel, async (id) => {
      try {
        return [id, await client.viewPage(id)] as const;
      } catch (e) {
        opts.onViewError(id, e);
        return [id, undefined] as const;
      }
    });
    for (const [id, view] of checked) views.set(id, view);
    for (const incident of fresh) {
      const view = views.get(incident.pageId);
      if (view && items.length < limit) items.push({ incident, view });
    }
  } while (items.length < limit && cursor !== undefined && reads < opts.maxReads);
  return { items, more: items.length < limit && cursor !== undefined, reads };
}
