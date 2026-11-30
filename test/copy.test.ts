import { describe, expect, it } from 'vitest';
import { autoRestoredTail, when } from '../src/ui/copy';

const NOW = Date.parse('2026-11-30T06:40:00.000Z');
const report = {
  level: 'wipe' as const,
  textRemovedRatio: 1,
  lost: { headings: 1, tables: 1, images: 0, macros: 0, links: 0 },
  excerpt: '',
};

describe('auto-restore sentence', () => {
  it('keeps the version number and the time apart, so they do not read as one number', () => {
    const tail = autoRestoredTail({ prevVersion: 12, at: new Date(NOW - 16 * 60_000).toISOString(), report }, NOW);
    expect(tail).toBe(
      ', 16 min ago, removed 100% of text, 1 table, 1 heading. Edit Guard put back version 12, so nothing was lost.',
    );
    expect(tail).not.toMatch(/\d+ \d+/);
  });
});

describe('when', () => {
  it('reads as relative time within a day', () => {
    expect(when(new Date(NOW - 30_000).toISOString(), NOW)).toBe('just now');
    expect(when(new Date(NOW - 3 * 3_600_000).toISOString(), NOW)).toBe('3 h ago');
    expect(when('not a date', NOW)).toBe('');
  });
});
