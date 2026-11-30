import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@forge/api', () => ({ default: {}, route: () => '' }));
vi.mock('@forge/kvs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@forge/kvs')>()),
  kvs: {},
}));

describe('app skeleton', () => {
  it('every manifest function handler is exported by src/index.ts', async () => {
    const manifest = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');
    const handlers = [...manifest.matchAll(/handler:\s*index\.(\w+)/g)].map((m) => m[1]);
    expect(handlers.length).toBeGreaterThan(0);
    const mod: Record<string, unknown> = await import('../src/index');
    for (const h of handlers) expect(typeof mod[h], h).toBe('function');
  });

  it('the trigger handler returns the redelivery request to Forge', async () => {
    vi.resetModules();
    const request = { _retry: true, retryOptions: { retryAfter: 30, retryReason: 'FUNCTION_RETRY_REQUEST' } };
    vi.doMock('../src/guard/on-update', () => ({ onPageUpdate: vi.fn(async () => request) }));
    try {
      const { onPageEvent } = await import('../src/index');
      expect(await onPageEvent({})).toBe(request);
    } finally {
      vi.doUnmock('../src/guard/on-update');
      vi.resetModules();
    }
  });

  it('the MCP module lists the seven Edit Guard tools, each an action, and the spike action is gone', () => {
    const manifest = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');
    const tools = [
      'get-page',
      'edit-section',
      'append-to-page',
      'replace-text',
      'safe-update-page',
      'list-flagged-edits',
      'restore-page',
    ];
    const mcp = manifest.split(/^  rovo:mcp:\n/m)[1]?.split(/^  \S/m)[0] ?? '';
    expect([...mcp.matchAll(/^ {8}- ([\w-]+)$/gm)].map((m) => m[1])).toEqual(tools);
    const actions = manifest.split(/^  action:\n/m)[1]?.split(/^  \S/m)[0] ?? '';
    expect([...actions.matchAll(/^ {4}- key: ([\w-]+)$/gm)].map((m) => m[1])).toEqual(tools);
    expect(manifest).not.toMatch(/spike-|spikeGetPage/);
  });
});
