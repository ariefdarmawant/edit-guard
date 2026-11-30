/**
 * Creates the "Edit Guard demo" space and its four pages from scripts/demo-pages.json.
 *
 *   ATLASSIAN_SITE=https://your-site.atlassian.net \
 *   ATLASSIAN_EMAIL=you@example.com \
 *   ATLASSIAN_API_TOKEN=... \
 *   node scripts/seed-demo.ts
 *
 * Safe to run twice: a space or page that already exists is skipped. The credentials are only
 * sent to the site in ATLASSIAN_SITE and are never printed. Needs Node 24 (runs TypeScript directly).
 */
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

export type DemoData = {
  space: { key: string; name: string };
  pages: { title: string; body: string }[];
};

export type SeedConfig = { site: string; email: string; token: string };
export type SeedResult = { created: string[]; skipped: string[] };

const MAX_ATTEMPTS = 4;
const REQUEST_TIMEOUT_MS = 20_000;

export async function loadDemoData(): Promise<DemoData> {
  return JSON.parse(await readFile(new URL('./demo-pages.json', import.meta.url), 'utf8')) as DemoData;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function seed(
  config: SeedConfig,
  data: DemoData,
  fetchImpl: typeof fetch,
  log: (line: string) => void,
): Promise<SeedResult> {
  const base = config.site.replace(/\/+$/, '');
  const authorization = `Basic ${Buffer.from(`${config.email}:${config.token}`).toString('base64')}`;

  async function call<T>(method: string, path: string, payload?: unknown): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      const response = await fetchImpl(`${base}${path}`, {
        method,
        headers: { authorization, accept: 'application/json', 'content-type': 'application/json' },
        body: payload === undefined ? undefined : JSON.stringify(payload),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const retryable = response.status === 429 || response.status >= 500;
      if (retryable && attempt < MAX_ATTEMPTS) {
        const header = Number(response.headers.get('retry-after'));
        const wait = Number.isFinite(header) && response.headers.has('retry-after') ? header : 2 ** attempt;
        await sleep(wait * 1000);
        continue;
      }
      if (!response.ok) throw new Error(`${method} ${path.split('?')[0]} failed with HTTP ${response.status}`);
      return (await response.json()) as T;
    }
  }

  const found = await call<{ results: { id: string }[] }>(
    'GET',
    `/wiki/api/v2/spaces?keys=${encodeURIComponent(data.space.key)}`,
  );
  let spaceId = found.results[0]?.id;
  if (spaceId) {
    log(`Space ${data.space.key} exists`);
  } else {
    const space = await call<{ id: number | string }>('POST', '/wiki/rest/api/space', {
      key: data.space.key,
      name: data.space.name,
    });
    spaceId = String(space.id);
    log(`Created space ${data.space.key}`);
  }

  const result: SeedResult = { created: [], skipped: [] };
  for (const page of data.pages) {
    const existing = await call<{ results: { title: string }[] }>(
      'GET',
      `/wiki/api/v2/spaces/${spaceId}/pages?title=${encodeURIComponent(page.title)}&limit=1`,
    );
    if (existing.results.some((p) => p.title === page.title)) {
      result.skipped.push(page.title);
      log(`Skipped "${page.title}" (exists)`);
      continue;
    }
    await call('POST', '/wiki/api/v2/pages', {
      spaceId,
      status: 'current',
      title: page.title,
      body: { representation: 'storage', value: page.body },
    });
    result.created.push(page.title);
    log(`Created "${page.title}"`);
  }
  return result;
}

async function main(): Promise<void> {
  const { ATLASSIAN_SITE, ATLASSIAN_EMAIL, ATLASSIAN_API_TOKEN } = process.env;
  if (!ATLASSIAN_SITE || !ATLASSIAN_EMAIL || !ATLASSIAN_API_TOKEN) {
    console.error('Set ATLASSIAN_SITE, ATLASSIAN_EMAIL and ATLASSIAN_API_TOKEN, then run again.');
    process.exit(1);
  }
  if (!/^https:\/\/[^/]+\.atlassian\.net\/?$/.test(ATLASSIAN_SITE)) {
    console.error('ATLASSIAN_SITE must look like https://your-site.atlassian.net');
    process.exit(1);
  }
  const result = await seed(
    { site: ATLASSIAN_SITE, email: ATLASSIAN_EMAIL, token: ATLASSIAN_API_TOKEN },
    await loadDemoData(),
    fetch,
    console.log,
  );
  console.log(`Done: ${result.created.length} created, ${result.skipped.length} skipped.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: Error) => {
    console.error(error.message);
    process.exit(1);
  });
}
