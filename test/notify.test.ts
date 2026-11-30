import { describe, expect, it } from 'vitest';
import { commentBody, shouldComment } from '../src/guard/notify';
import type { Incident } from '../src/store/incidents';

const incident = (over: Partial<Incident> = {}): Incident => ({
  id: '4423681:12',
  pageId: '4423681',
  spaceId: '4292621',
  version: 12,
  prevVersion: 11,
  editorId: '712020:abc-def',
  at: '2026-11-30T05:13:21.681Z',
  report: {
    level: 'wipe',
    textRemovedRatio: 0.92,
    lost: { images: 0, tables: 2, macros: 0, headings: 1, links: 0 },
    excerpt: 'SECRET escalation phone numbers',
    removedHeadings: ['Escalation contacts'],
  },
  status: 'auto-restored',
  ...over,
});

const mention = '<ac:link><ri:user ri:account-id="712020:abc-def" /></ac:link>';

describe('commentBody', () => {
  it('says the page was put back, mentions the editor and how to keep the edit', () => {
    expect(commentBody('restored', incident())).toBe(
      `<p>Edit Guard put this page back. Edit 12 by ${mention} removed 92% of text, 2 tables, 1 heading. ` +
        'If that was on purpose, open Edit Guard on this page and choose Keep the edit instead.</p>',
    );
  });

  it('names the version put back and the version that holds it, when known (B4)', () => {
    expect(commentBody('restored', incident({ restoredVersion: 13 }))).toBe(
      `<p>Edit Guard put back version 11 as version 13. Edit 12 by ${mention} removed 92% of text, 2 tables, 1 heading. ` +
        'If that was on purpose, open Edit Guard on this page and choose Keep the edit instead.</p>',
    );
  });

  it('says an edit was flagged and where to review it', () => {
    expect(commentBody('flagged', incident({ status: 'open' }))).toBe(
      `<p>Edit Guard flagged edit 12 by ${mention}: it removed 92% of text, 2 tables, 1 heading. ` +
        'Review it from Edit Guard on this page.</p>',
    );
  });

  it('never quotes removed text or section titles', () => {
    for (const kind of ['restored', 'flagged'] as const) {
      const body = commentBody(kind, incident());
      expect(body).not.toContain('SECRET');
      expect(body).not.toContain('Escalation');
    }
  });

  it('leaves the mention out when the editor is unknown', () => {
    expect(commentBody('restored', incident({ editorId: '' }))).toMatch(/^<p>Edit Guard put this page back\. Edit 12 removed /);
    expect(commentBody('flagged', incident({ editorId: '' }))).toMatch(/^<p>Edit Guard flagged edit 12: it removed /);
  });

  it('escapes the account id so it cannot break out of the attribute', () => {
    const body = commentBody('flagged', incident({ editorId: 'a"/><script>x</script>' }));
    expect(body).not.toContain('<script>');
    expect(body).toContain('ri:account-id="a&quot;/&gt;&lt;script&gt;x&lt;/script&gt;"');
  });

  it('uses plain words: no em dashes or exclamation marks', () => {
    for (const kind of ['restored', 'flagged'] as const) expect(commentBody(kind, incident())).not.toMatch(/[—!]/);
  });
});

describe('shouldComment (N2)', () => {
  it('auto-restores: only after an auto-restore', () => {
    expect(shouldComment('auto-restores', 'restored')).toBe(true);
    expect(shouldComment('auto-restores', 'flagged')).toBe(false);
  });

  it('all: after an auto-restore and on a flag', () => {
    expect(shouldComment('all', 'restored')).toBe(true);
    expect(shouldComment('all', 'flagged')).toBe(true);
  });

  it('off: never', () => {
    expect(shouldComment('off', 'restored')).toBe(false);
    expect(shouldComment('off', 'flagged')).toBe(false);
  });
});
