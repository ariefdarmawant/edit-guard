import { describe, expect, it } from 'vitest';
import {
  commentBody,
  followUpLine,
  proposalCommentBody,
  proposalFollowUpLine,
  sharesCapComment,
  shouldComment,
} from '../src/guard/notify';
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

describe('round 2 comments (C1, C3, C6, C7)', () => {
  it('says a page was replaced by a short note', () => {
    const stub = incident({ status: 'open', report: { ...incident().report, level: 'flag', stub: true } });
    expect(commentBody('flagged', stub)).toBe(
      `<p>Edit Guard flagged edit 12 by ${mention}: it replaced the page with a short note, removing 92% of text, ` +
        '2 tables, 1 heading. Review it from Edit Guard on this page.</p>',
    );
  });

  it('says Edit Guard stopped restoring the page', () => {
    expect(commentBody('flagged', incident({ status: 'open', restoreCapped: true }))).toBe(
      `<p>Edit Guard flagged edit 12 by ${mention}: it removed 92% of text, 2 tables, 1 heading. Edit Guard stopped ` +
        'restoring this page after 3 restores in an hour. Review it from Edit Guard on this page.</p>',
    );
  });

  it('always comments on a short note or a capped page, unless comments are off', () => {
    const stub = incident({ report: { ...incident().report, stub: true } });
    for (const i of [stub, incident({ restoreCapped: true })]) {
      expect(shouldComment('auto-restores', 'flagged', i)).toBe(true);
      expect(shouldComment('auto-restores', 'restored', i)).toBe(true);
      expect(shouldComment('all', 'flagged', i)).toBe(true);
      expect(shouldComment('off', 'flagged', i)).toBe(false);
      expect(shouldComment('off', 'restored', i)).toBe(false);
    }
    expect(shouldComment('auto-restores', 'flagged', incident())).toBe(false);
  });

  it('writes one update line per outcome, mentioning who decided', () => {
    const by = '<ac:link><ri:user ri:account-id="acct-person" /></ac:link>';
    expect(followUpLine({ kind: 'kept', version: 12, by: 'acct-person' })).toBe(`<p>Update: edit 12 was kept by ${by}.</p>`);
    expect(followUpLine({ kind: 'restored', version: 12, by: 'acct-person', restoredVersion: 15 })).toBe(
      `<p>Update: edit 12 was put back by ${by} (version 15).</p>`,
    );
    expect(followUpLine({ kind: 'dismissed', version: 12, by: 'acct-person' })).toBe(
      `<p>Update: edit 12 was dismissed by ${by}.</p>`,
    );
  });

  it('uses plain words in every new comment', () => {
    const stub = incident({ report: { ...incident().report, stub: true } });
    for (const i of [stub, incident({ restoreCapped: true })]) {
      for (const kind of ['restored', 'flagged'] as const) expect(commentBody(kind, i)).not.toMatch(/[\u2014!]/);
    }
  });
});

describe('fix round 1 comments', () => {
  const elsewhere = incident({ status: 'open', report: { ...incident().report, level: 'flag', elsewhere: true } });

  it('always comments on a wipe lowered by a macro that shows content from elsewhere, unless off', () => {
    expect(shouldComment('auto-restores', 'flagged', elsewhere)).toBe(true);
    expect(shouldComment('off', 'flagged', elsewhere)).toBe(false);
  });

  it('says the page was replaced by a macro that shows content from elsewhere', () => {
    expect(commentBody('flagged', elsewhere)).toBe(
      `<p>Edit Guard flagged edit 12 by ${mention}: it replaced the page with a macro that shows content from ` +
        'elsewhere, removing 92% of text, 2 tables, 1 heading. Review it from Edit Guard on this page.</p>',
    );
  });

  it('only a plain capped wipe shares the per-page cap comment; a must-tell one does not', () => {
    expect(sharesCapComment(incident({ restoreCapped: true }))).toBe(true);
    expect(sharesCapComment({ ...elsewhere, restoreCapped: true })).toBe(false);
    expect(sharesCapComment(incident())).toBe(false);
  });
});

describe('proposal comments (P3)', () => {
  const p = {
    accountId: '712020:abc-def',
    report: incident().report,
    reason: 'SECRET reason the agent gave',
  };

  it('mentions the person who ran the agent, says what would go in counts, and that nothing changed', () => {
    const body = proposalCommentBody(p);
    expect(body).toBe(
      `<p>An AI agent working for ${mention} proposes a change to this page that would remove 92% of text, 2 tables, ` +
        '1 heading. Nothing has been changed. Approve or decline it from Edit Guard on this page.</p>',
    );
    expect(body).not.toMatch(/SECRET|Escalation/);
    expect(body).not.toMatch(/[\u2014!]/);
  });

  it('says an AI agent without a mention when the account is unknown', () => {
    expect(proposalCommentBody({ ...p, accountId: '' })).toMatch(/^<p>An AI agent proposes a change to this page that would remove /);
  });

  it('writes one update line per outcome', () => {
    const by = '<ac:link><ri:user ri:account-id="acct-person" /></ac:link>';
    expect(proposalFollowUpLine({ kind: 'approved', by: 'acct-person', version: 7 })).toBe(`<p>Update: approved by ${by}, now version 7.</p>`);
    expect(proposalFollowUpLine({ kind: 'declined', by: 'acct-person' })).toBe(`<p>Update: declined by ${by}.</p>`);
    expect(proposalFollowUpLine({ kind: 'stale' })).toBe('<p>Update: could not be applied because the page changed.</p>');
  });
});
