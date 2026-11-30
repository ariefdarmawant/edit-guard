import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { scoreEdit } from '../src/score/damage';
import { loadDemoData, seed, type DemoData } from '../scripts/seed-demo';

const data: DemoData = JSON.parse(readFileSync(new URL('../scripts/demo-pages.json', import.meta.url), 'utf8'));
const body = (title: string): string => {
  const page = data.pages.find((p) => p.title === title);
  if (!page) throw new Error(`no demo page ${title}`);
  return page.body;
};

describe('demo content', () => {
  it('has the EGDEMO space and four uniquely titled pages', () => {
    expect(data.space).toEqual({ key: 'EGDEMO', name: 'Edit Guard demo' });
    expect(data.pages).toHaveLength(4);
    expect(new Set(data.pages.map((p) => p.title)).size).toBe(4);
  });

  it('wiping the runbook is a wipe, and so is emptying any other page', () => {
    for (const page of data.pages) {
      expect(scoreEdit(page.body, '<p></p>', 'normal').level, page.title).toBe('wipe');
    }
  });

  it('deleting the runbook from the Mitigation heading down is flagged, not a wipe', () => {
    const full = body('Payments incident runbook');
    const cut = full.slice(0, full.indexOf('<h2>Mitigation</h2>'));
    expect(cut.length).toBeGreaterThan(0);
    expect(scoreEdit(full, cut, 'normal').level).toBe('flag');
  });

  it('a one-word edit to the runbook is ignored', () => {
    const full = body('Payments incident runbook');
    expect(scoreEdit(full, full.replace('Detection', 'Detecting'), 'normal').level).toBe('ignore');
  });

  it('the API reference carries a table and a code macro; onboarding carries a task list and a macro', () => {
    expect(body('Orders API reference')).toContain('<table>');
    expect(body('Orders API reference')).toContain('ac:name="code"');
    expect(body('New engineer onboarding')).toContain('<ac:task-list>');
    expect(body('New engineer onboarding')).toContain('ac:name="panel"');
  });
});

type Call = { method: string; path: string; body?: unknown; auth?: string };

function fakeConfluence(opts: { spaces?: Record<string, string>; pages?: string[] } = {}) {
  const calls: Call[] = [];
  const spaces = { ...(opts.spaces ?? {}) };
  const pages = new Set(opts.pages ?? []);
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const parsed = init?.body ? JSON.parse(String(init.body)) : undefined;
    const headers = new Headers(init?.headers);
    calls.push({ method, path: url.pathname + url.search, body: parsed, auth: headers.get('authorization') ?? undefined });
    const json = (status: number, payload: unknown) => new Response(JSON.stringify(payload), { status });
    if (method === 'GET' && url.pathname === '/wiki/api/v2/spaces') {
      const id = spaces[url.searchParams.get('keys') ?? ''];
      return json(200, { results: id ? [{ id, key: url.searchParams.get('keys') }] : [] });
    }
    if (method === 'POST' && url.pathname === '/wiki/rest/api/space') {
      spaces[parsed.key] = '777';
      return json(200, { id: 777, key: parsed.key });
    }
    const list = url.pathname.match(/^\/wiki\/api\/v2\/spaces\/(\d+)\/pages$/);
    if (method === 'GET' && list) {
      const title = url.searchParams.get('title') ?? '';
      return json(200, { results: pages.has(title) ? [{ id: '1', title }] : [] });
    }
    if (method === 'POST' && url.pathname === '/wiki/api/v2/pages') {
      pages.add(parsed.title);
      return json(200, { id: '2', title: parsed.title });
    }
    return json(404, { errors: [{ title: 'unexpected call' }] });
  }) as typeof fetch;
  return { calls, fetchImpl };
}

const config = { site: 'https://demo.atlassian.net', email: 'someone@example.com', token: 'secret-token' };

describe('seed', () => {
  it('creates the space and every page on an empty site', async () => {
    const { calls, fetchImpl } = fakeConfluence();
    const result = await seed(config, data, fetchImpl, () => {});
    expect(result.created).toEqual(data.pages.map((p) => p.title));
    expect(result.skipped).toEqual([]);
    expect(calls.filter((c) => c.method === 'POST' && c.path === '/wiki/rest/api/space')).toHaveLength(1);
    const creates = calls.filter((c) => c.path === '/wiki/api/v2/pages');
    expect(creates).toHaveLength(4);
    expect(creates[0].body).toMatchObject({ spaceId: '777', status: 'current', body: { representation: 'storage' } });
  });

  it('is idempotent: a second run on a seeded site writes nothing', async () => {
    const { calls, fetchImpl } = fakeConfluence({ spaces: { EGDEMO: '777' }, pages: data.pages.map((p) => p.title) });
    const result = await seed(config, data, fetchImpl, () => {});
    expect(result.created).toEqual([]);
    expect(result.skipped).toHaveLength(4);
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('creates only the missing pages', async () => {
    const { fetchImpl } = fakeConfluence({ spaces: { EGDEMO: '777' }, pages: ['Release notes 2.4'] });
    const result = await seed(config, data, fetchImpl, () => {});
    expect(result.skipped).toEqual(['Release notes 2.4']);
    expect(result.created).toHaveLength(3);
  });

  it('sends basic auth and never logs the credentials', async () => {
    const { calls, fetchImpl } = fakeConfluence();
    const lines: string[] = [];
    await seed(config, data, fetchImpl, (l) => lines.push(l));
    expect(calls[0].auth).toBe(`Basic ${Buffer.from('someone@example.com:secret-token').toString('base64')}`);
    const out = lines.join('\n');
    expect(out).not.toContain('secret-token');
    expect(out).not.toContain('someone@example.com');
  });

  it('fails with the status and path, not the credentials, when Confluence refuses', async () => {
    const fetchImpl = (async () => new Response('{}', { status: 401 })) as typeof fetch;
    const error = await seed(config, data, fetchImpl, () => {}).catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('401');
    expect((error as Error).message).not.toContain('secret-token');
  });

  it('retries a 429 once the server says to wait', async () => {
    let first = true;
    const inner = fakeConfluence().fetchImpl;
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      if (first) {
        first = false;
        return new Response('{}', { status: 429, headers: { 'retry-after': '0' } });
      }
      return inner(input, init);
    }) as typeof fetch;
    const result = await seed(config, data, fetchImpl, () => {});
    expect(result.created).toHaveLength(4);
  });
});

describe('loadDemoData', () => {
  it('reads the shipped data file', async () => {
    expect((await loadDemoData()).pages).toHaveLength(4);
  });
});
