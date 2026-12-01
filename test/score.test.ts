import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { scoreEdit, wipeShaped } from '../src/score/damage';
import { analyzeStorage, storageStats } from '../src/score/stats';
import { PREVIEW_CHARS, proposalPreview } from '../src/score/preview';
import demo from '../scripts/demo-pages.json';

const fixture = (name: string, side: 'before' | 'after'): string =>
  readFileSync(new URL(`./fixtures/${name}.${side}.xml`, import.meta.url), 'utf8');

const score = (name: string, sensitivity: 'normal' | 'strict' = 'normal') =>
  scoreEdit(fixture(name, 'before'), fixture(name, 'after'), sensitivity);

describe('storageStats', () => {
  it('counts text, images, tables, macros, headings and links', () => {
    const stats = storageStats(
      '<h1>Title</h1><p>Hello&nbsp;<a href="x">world</a> &amp; <ac:link><ri:page ri:content-title="T"/></ac:link></p>' +
        '<ac:image><ri:attachment ri:filename="x.png"/></ac:image><table><tbody><tr><td><p>cell</p></td></tr></tbody></table>' +
        '<ac:structured-macro ac:name="info"><ac:rich-text-body><p>note</p></ac:rich-text-body></ac:structured-macro>',
    );
    expect(stats).toEqual({ textChars: 'TitleHelloworld&cellnote'.length, images: 1, tables: 1, macros: 1, headings: 1, links: 2 });
  });

  it('ignores whitespace runs and markup, decodes entities', () => {
    expect(storageStats('<p>a  \n\t b&nbsp;&nbsp;c</p>').textChars).toBe(3);
    // numeric entities decode to one char each; an unknown named entity counts as one char
    expect(storageStats('<p>caf&#233; &#x41; &mdash;</p>').textChars).toBe(6);
  });

  it('counts CDATA text in code macros and skips macro parameters', () => {
    const stats = storageStats(
      '<ac:structured-macro ac:name="code"><ac:parameter ac:name="language">java</ac:parameter><ac:plain-text-body><![CDATA[a < b && c]]></ac:plain-text-body></ac:structured-macro>',
    );
    expect(stats.textChars).toBe('a<b&&c'.length);
    expect(stats.macros).toBe(1);
  });

  it('counts macros on macros-heavy without throwing on unknown macro names', () => {
    // 6 macros, of which toc and status are decorative and not counted (A3).
    const stats = storageStats(fixture('macros-heavy', 'before'));
    expect(stats.macros).toBe(4);
  });

  it('records which blocks sit in which table, nested tables in the outer one too', () => {
    const a = analyzeStorage(
      '<p>intro</p><table><tbody><tr><td><p>a</p><table><tbody><tr><td><p>b</p></td></tr></tbody></table></td><td><p>c</p></td></tr></tbody></table><p>end</p><table />',
    );
    expect(a.blocks).toEqual(['intro', 'a', 'b', 'c', 'end']);
    expect(a.tableBlocks).toEqual([[1, 2, 3], [2], []]);
  });

  it('does not count comments or self-closing paragraphs as text', () => {
    expect(storageStats('<!-- <p>hidden</p> --><p />').textChars).toBe(0);
  });

  it('does not throw on malformed storage', () => {
    for (const bad of ['<p>unclosed <strong>bold', '<p', '<ac:image', '<![CDATA[never ends', '<!-- never ends', '</p></div><p>stray', '<a href="x>oops</a>', '']) {
      expect(() => storageStats(bad)).not.toThrow();
      expect(() => scoreEdit(bad, '<p />', 'normal')).not.toThrow();
    }
  });
});

describe('scoreEdit levels', () => {
  it.each(['typo-fix', 'section-rewrite', 'reorder-sections', 'add-content'])('%s is ignore', (name) => {
    const report = score(name);
    expect(report.level).toBe('ignore');
  });

  it.each(['half-deleted', 'table-and-image-removed'])('%s is flag', (name) => {
    expect(score(name).level).toBe('flag');
  });

  it('body-emptied is wipe', () => {
    expect(score('body-emptied').level).toBe('wipe');
  });

  it('ninety-five-percent-removed is a flag marked stub: it leaves a short note of 65 characters (C3)', () => {
    const report = score('ninety-five-percent-removed');
    expect(report).toMatchObject({ level: 'flag', stub: true });
  });

  it('keeps section-rewrite at ignore under strict', () => {
    expect(score('section-rewrite', 'strict').level).toBe('ignore');
  });

  it('treats forty-percent-removed as ignore under normal and flag under strict', () => {
    const normal = score('forty-percent-removed', 'normal');
    expect(normal.textRemovedRatio).toBeGreaterThan(0.35);
    expect(normal.textRemovedRatio).toBeLessThan(0.45);
    expect(normal.level).toBe('ignore');
    expect(score('forty-percent-removed', 'strict').level).toBe('flag');
  });

  it('does not wipe a short page that was emptied (under 40 chars before)', () => {
    expect(scoreEdit('<p>Meeting notes TBD</p>', '<p />', 'normal').level).not.toBe('wipe');
  });

  it('does not wipe when images or tables survive', () => {
    const before = fixture('table-and-image-removed', 'before');
    const after = '<ac:image><ri:attachment ri:filename="team-photo.jpg" /></ac:image>';
    expect(scoreEdit(before, after, 'normal').level).toBe('flag');
  });

  it('flags the loss of three structural elements at once under normal, two under strict', () => {
    const before = '<h2>A</h2><h2>B</h2><h2>C</h2><p>' + 'body text '.repeat(20) + '</p>';
    const after3 = '<p>' + 'body text '.repeat(20) + '</p>';
    expect(scoreEdit(before, after3, 'normal').level).toBe('flag');
    const after2 = '<h2>A</h2><p>' + 'body text '.repeat(20) + '</p>';
    expect(scoreEdit(before, after2, 'normal').level).toBe('ignore');
    expect(scoreEdit(before, after2, 'strict').level).toBe('flag');
  });

  it('does not penalise a page that was empty before', () => {
    const report = scoreEdit('<p />', '<p>hello</p>', 'normal');
    expect(report.level).toBe('ignore');
    expect(report.textRemovedRatio).toBe(0);
  });
});

describe('scoreEdit: pages with no text and total loss', () => {
  const twoImages =
    '<ac:image ac:align="center"><ri:attachment ri:filename="arch-overview.png" /></ac:image>' +
    '<ac:image ac:align="center"><ri:attachment ri:filename="arch-detail.png" /></ac:image>';
  const drawio =
    '<ac:structured-macro ac:name="drawio" ac:schema-version="1" ac:macro-id="5c1d0e7a-3b2f-4a6e-9d18-7e4b2a9c0f55"><ac:parameter ac:name="diagramName">checkout-flow</ac:parameter></ac:structured-macro>';

  it('wipes an image-only page that was emptied', () => {
    expect(scoreEdit(twoImages, '<p />', 'normal').level).toBe('wipe');
    expect(scoreEdit(twoImages, '<p />', 'strict').level).toBe('wipe');
  });

  it('wipes a single-macro page that was emptied', () => {
    expect(scoreEdit(drawio, '<p />', 'normal').level).toBe('wipe');
  });

  it('ignores an empty page that stays empty', () => {
    expect(scoreEdit('<p />', '<p />', 'normal').level).toBe('ignore');
    expect(scoreEdit('', '', 'strict').level).toBe('ignore');
  });
});

describe('scoreEdit: edits that look like a wipe but are not', () => {
  it('ignores emptying a heading-only stub', () => {
    expect(scoreEdit('<h2>TBD</h2>', '<p />', 'normal').level).toBe('ignore');
    expect(scoreEdit('<h2>TBD</h2>', '<p />', 'strict').level).toBe('ignore');
  });

  it('ignores emptying a link-only stub', () => {
    expect(scoreEdit('<p><a href="https://wiki.example.com/x">x</a></p>', '<p />', 'normal').level).toBe('ignore');
  });

  it('flags, not wipes, a runbook replaced wholly by an include macro', () => {
    const after =
      '<ac:structured-macro ac:name="include" ac:schema-version="1" ac:macro-id="9a8b7c6d-1e2f-4a3b-8c4d-5e6f7a8b9c0d"><ac:parameter ac:name=""><ac:link><ri:page ri:content-title="Payments Runbook (shared)" /></ac:link></ac:parameter></ac:structured-macro>';
    expect(scoreEdit(fixture('ninety-five-percent-removed', 'before'), after, 'normal').level).toBe('flag');
    expect(scoreEdit(fixture('ninety-five-percent-removed', 'before'), after, 'strict').level).toBe('flag');
  });
});

describe('scoreEdit: losing every image or table', () => {
  const para = '<p>' + 'The payments team owns the settlement pipeline and its alerts. '.repeat(6) + '</p>';
  const table = (n: number) =>
    `<table><tbody><tr><th><p>Env ${n}</p></th><th><p>URL</p></th></tr><tr><td><p>prod</p></td><td><p>https://pay.example.com/${n}</p></td></tr></tbody></table>`;
  const image = (f: string) => `<ac:image><ri:attachment ri:filename="${f}" /></ac:image>`;

  // Changed by the noise cut (N1): a table counts as lost only when most of its text is gone, so a table
  // flattened to plain text with the same words is no longer flagged.
  it.each(['normal', 'strict'] as const)('ignores a table flattened to plain text with the same words (%s)', (sensitivity) => {
    const before = para + table(1);
    const after = para + '<p>Env 1 URL prod https://pay.example.com/1</p>';
    const report = scoreEdit(before, after, sensitivity);
    expect(report.lost.tables).toBe(0);
    expect(report.level).toBe('ignore');
  });

  it.each(['normal', 'strict'] as const)('flags the only table deleted with its text (%s)', (sensitivity) => {
    expect(scoreEdit(para + table(1), para, sensitivity).level).toBe('flag');
  });

  it.each(['normal', 'strict'] as const)('flags dropping all images while the text is kept (%s)', (sensitivity) => {
    const before = para + image('a.png') + image('b.png');
    expect(scoreEdit(before, para, sensitivity).level).toBe('flag');
  });

  it('keeps removing one of two tables with little text loss at ignore', () => {
    expect(scoreEdit(para + table(1) + table(2), para + table(1), 'normal').level).toBe('ignore');
  });
});

describe('scoreEdit: malformed input must not read as damage', () => {
  const page = readFileSync(new URL('./fixtures/typo-fix.before.xml', import.meta.url), 'utf8');
  const withTopInserted = (insert: string) => page.replace('<h2>Overview</h2>', insert + '<h2>Overview</h2>');

  it('ignores an unclosed comment near the top', () => {
    const broken = withTopInserted('<!-- reviewed by ops ');
    expect(storageStats(broken).textChars).toBeGreaterThanOrEqual(storageStats(page).textChars);
    expect(scoreEdit(page, broken, 'strict').level).toBe('ignore');
  });

  it('ignores an unclosed ac:parameter near the top', () => {
    const broken = withTopInserted('<ac:parameter ac:name="title">Runbook');
    expect(storageStats(broken).textChars).toBeGreaterThanOrEqual(storageStats(page).textChars);
    expect(scoreEdit(page, broken, 'strict').level).toBe('ignore');
  });

  it('keeps the text after a truncated tag instead of dropping it', () => {
    expect(storageStats('<p>before</p><p class="x').textChars).toBeGreaterThan('before'.length);
  });
});

describe('scoreEdit report', () => {
  it('reports only decreases in lost', () => {
    const report = score('table-and-image-removed');
    expect(report.lost).toEqual({ images: 2, tables: 1, macros: 0, headings: 0, links: 0 });
    const added = score('add-content');
    expect(added.lost).toEqual({ images: 0, tables: 0, macros: 0, headings: 0, links: 0 });
  });

  it('puts the largest removed paragraph of half-deleted in the excerpt', () => {
    const report = score('half-deleted');
    expect(report.excerpt).toContain('To roll back, run the rollout undo command');
    expect(report.excerpt.length).toBeLessThanOrEqual(200);
  });

  it('returns an empty excerpt when nothing was removed', () => {
    expect(score('add-content').excerpt).toBe('');
  });

  it('ignores reordering: moved blocks are not removed text', () => {
    expect(score('reorder-sections').textRemovedRatio).toBe(0);
    expect(score('reorder-sections').excerpt).toBe('');
  });
});

describe('scoreEdit performance', () => {
  it('scores a generated 4.5 MB body in under 2 seconds', () => {
    const section = (i: number) =>
      `<h2>Section ${i}</h2><p>Paragraph ${i} describes the retry policy &amp; backoff for the settlement worker, including <a href="https://wiki.example.com/${i}">links</a>.</p>` +
      `<table><tbody><tr><td><p>Key ${i}</p></td><td><p>Value ${i}</p></td></tr></tbody></table>` +
      `<ac:structured-macro ac:name="code"><ac:plain-text-body><![CDATA[SELECT * FROM jobs WHERE id = ${i};]]></ac:plain-text-body></ac:structured-macro>\n`;
    let before = '';
    for (let i = 0; before.length < 4_500_000; i++) before += section(i);
    const emptied = '<p />';
    const halved = before.split('\n').filter((_, n) => n % 2 === 0).join('\n');
    expect(before.length).toBeGreaterThanOrEqual(4_500_000);

    const t0 = performance.now();
    const wipe = scoreEdit(before, emptied, 'normal');
    const wipeMs = performance.now() - t0;
    const t1 = performance.now();
    const partial = scoreEdit(before, halved, 'normal');
    const partialMs = performance.now() - t1;

    expect(wipe.level).toBe('wipe');
    expect(partial.level).toBe('flag');
    expect(wipeMs).toBeLessThan(2000);
    expect(partialMs).toBeLessThan(2000);
  });
});

describe('scoreEdit: move and retirement stubs (A3)', () => {
  const runbook = fixture('ninety-five-percent-removed', 'before');

  it('flags, never wipes, a page replaced by "Moved to" and a link to another page', () => {
    const stub = '<p>Moved to <ac:link><ri:page ri:content-title="Payments Runbook" ri:space-key="PAY" /></ac:link></p>';
    for (const s of ['normal', 'strict'] as const) expect(scoreEdit(runbook, stub, s).level).toBe('flag');
  });

  it.each([
    ['a bodyless page link and no text at all', '<p><ac:link><ri:page ri:content-title="Payments Runbook" /></ac:link></p>'],
    ['an empty link', '<p><a href="https://x.example"></a></p>'],
    ['a link with one character of text', '<p><a href="https://x.example">x</a></p>'],
    ['a same-page anchor', '<p>.<a href="#">x</a></p>'],
    ['a mailto link', '<p>x<a href="mailto:a@b.c">m</a></p>'],
    ['zero-width spaces as entities and an empty link', '<p>&#8203;&#8203;&#8203;&#8203;&#8203;<a href="https://x.example"></a></p>'],
    ['zero-width characters and an empty link', '<p>\u200b\u200c\u200d\ufeff\u200b\u2060<a href="https://x.example"></a></p>'],
    ['hex zero-width entities and an empty link', '<p>&#x200B;&#x200b;&#xFEFF;&#x200D;&#x200C;<a href="https://x.example"></a></p>'],
  ])('still wipes a page emptied to %s, under 5 visible characters (fix round 1, finding 3)', (_name, after) => {
    expect(scoreEdit(runbook, after, 'normal').level).toBe('wipe');
  });

  // Round 2 (C3) changed these from wipe to flag: 5 to 300 visible characters left is a short note,
  // with or without a link that leads elsewhere.
  it.each([
    ['a mailto link with more text', '<p>Ask the payments team: <a href="mailto:pay@example.com">mail us</a></p>'],
    ['a tel link', '<p>Call <a href="tel:+15550100">on-call</a></p>'],
    ['a mailto ri:url link', '<p>Mail us <ac:link><ri:url ri:value="mailto:a@b.c" /><ac:plain-text-link-body><![CDATA[here]]></ac:plain-text-link-body></ac:link></p>'],
    ['a tel ri:url link', '<p>Call us <ac:link><ri:url ri:value="tel:+15550100" /></ac:link></p>'],
    ['an anchor ri:url link', '<p>Read on <ac:link><ri:url ri:value="#steps" /></ac:link></p>'],
    ['an encoded mailto href', '<p>Mail us <a href="&#109;ailto:a@b.c">here</a></p>'],
  ])('flags as a short note a page emptied to %s (C3)', (_name, after) => {
    expect(scoreEdit(runbook, after, 'normal')).toMatchObject({ level: 'flag', stub: true });
  });

  it('flags a stub that links to a web page through ri:url', () => {
    const stub = '<p>Moved to <ac:link><ri:url ri:value="https://wiki.example.com/pay" /></ac:link></p>';
    expect(scoreEdit(runbook, stub, 'normal').level).toBe('flag');
  });

  it('does not count zero-width characters as text', () => {
    expect(scoreEdit('<p>abc&#8203;\u200b</p>', '<p>abc</p>', 'normal').textRemovedRatio).toBe(0);
  });

  it('flags a stub with a few visible words and a page link', () => {
    const stub = '<p>Moved to <ac:link><ri:page ri:content-title="New" /></ac:link></p>';
    expect(scoreEdit(runbook, stub, 'normal').level).toBe('flag');
  });

  it('flags, never wipes, a retirement note that links to a URL', () => {
    const stub = '<p>This page is retired. The current process lives at <a href="https://wiki.example.com/pay/runbook">the new runbook</a>.</p>';
    expect(scoreEdit(runbook, stub, 'normal').level).toBe('flag');
  });

  it('flags an image-only page replaced by a link stub', () => {
    const images = '<ac:image><ri:attachment ri:filename="a.png" /></ac:image><ac:image><ri:attachment ri:filename="b.png" /></ac:image>';
    const stub = '<p><a href="https://wiki.example.com/x">Moved</a></p>';
    expect(scoreEdit(images, stub, 'normal').level).toBe('flag');
  });

  it('wipes when under 5 visible characters are left, whatever the link points at', () => {
    expect(scoreEdit(runbook, '<p>Ask <ac:link><ri:user ri:account-id="abc" /></ac:link></p>', 'normal').level).toBe('wipe');
  });

  it('flags as a short note 5 or more visible characters left with an anchor link (C3, was wipe)', () => {
    expect(scoreEdit(runbook, '<p>See <a href="#top">top</a></p>', 'normal').level).toBe('flag');
    expect(scoreEdit(runbook, '<p><ac:link ac:anchor="steps"><ac:plain-text-link-body><![CDATA[steps]]></ac:plain-text-link-body></ac:link></p>', 'normal').level).toBe('flag');
  });

  it('still wipes when the text left with the link is not short', () => {
    const before = '<p>' + 'Settlement runs nightly and pages on-call when it fails. '.repeat(120) + '</p>';
    const after = '<p>' + 'x'.repeat(400) + ' <a href="https://wiki.example.com/x">more</a></p>';
    expect(scoreEdit(before, after, 'normal').level).toBe('wipe');
  });
});

describe('scoreEdit: decorative macros (A3)', () => {
  const runbook = fixture('ninety-five-percent-removed', 'before');
  const toc = '<ac:structured-macro ac:name="toc" ac:schema-version="1" ac:macro-id="0b6c1a2e-1111-4a3b-8c4d-5e6f7a8b9c0d" />';
  const status = (t: string) =>
    `<ac:structured-macro ac:name="status" ac:schema-version="1"><ac:parameter ac:name="title">${t}</ac:parameter><ac:parameter ac:name="colour">Green</ac:parameter></ac:structured-macro>`;
  const anchor = '<ac:structured-macro ac:name="anchor"><ac:parameter ac:name="">top</ac:parameter></ac:structured-macro>';

  it('does not count toc, anchor or status macros', () => {
    expect(storageStats(toc + anchor + status('DONE')).macros).toBe(0);
    expect(storageStats(toc + '<ac:structured-macro ac:name="info" />').macros).toBe(1);
  });

  it('wipes a page gutted to a lone toc macro', () => {
    expect(scoreEdit(runbook, toc, 'normal').level).toBe('wipe');
    expect(scoreEdit(runbook, `<p>${anchor}</p>${toc}`, 'normal').level).toBe('wipe');
  });

  it('ignores removing three status lozenges with no text lost', () => {
    const para = '<p>' + 'The payments team owns the settlement pipeline. '.repeat(5) + '</p>';
    const row = (s: string) => `<p>Step ${s} ${status(s)}</p>`;
    const before = para + row('ONE') + row('TWO') + row('THREE');
    const after = para + '<p>Step ONE </p><p>Step TWO </p><p>Step THREE </p>';
    const report = scoreEdit(before, after, 'normal');
    expect(report.textRemovedRatio).toBe(0);
    expect(report.lost.macros).toBe(0);
    expect(report.level).toBe('ignore');
  });

  it('counts the other macros of macros-heavy, not its toc and status', () => {
    expect(storageStats(fixture('macros-heavy', 'before')).macros).toBe(4);
  });
});

describe('scoreEdit report: removed section titles (A7)', () => {
  it('names the headings that are gone, in document order', () => {
    const before =
      '<h1>Runbook</h1><p>intro</p><h2>Mitigation</h2><p>a</p><h2>Escalation</h2><p>b</p><h3>Contacts <strong>(on-call)</strong></h3>';
    const after = '<h1>Runbook</h1><p>intro</p>';
    expect(scoreEdit(before, after, 'normal').removedHeadings).toEqual(['Mitigation', 'Escalation', 'Contacts (on-call)']);
  });

  it('does not name moved or kept headings, and counts duplicates', () => {
    const before = '<h2>Notes</h2><h2>Notes</h2><h2>Owners</h2>';
    const after = '<h2>Owners</h2><h2>Notes</h2>';
    expect(scoreEdit(before, after, 'normal').removedHeadings).toEqual(['Notes']);
  });

  it('keeps at most 5 titles, each cut to 80 characters, and skips empty headings', () => {
    const long = 'L'.repeat(120);
    const before = `<h2></h2><h2>${long}</h2>` + ['A', 'B', 'C', 'D', 'E', 'F'].map((t) => `<h2>${t}</h2>`).join('');
    const titles = scoreEdit(before, '<p />', 'normal').removedHeadings;
    expect(titles).toEqual(['L'.repeat(80), 'A', 'B', 'C', 'D']);
  });

  it('reads a heading that holds an anchor macro as its text only', () => {
    const before = '<h2><ac:structured-macro ac:name="anchor"><ac:parameter ac:name="">esc</ac:parameter></ac:structured-macro>Escalation</h2><p>body</p>';
    expect(scoreEdit(before, '<p>body</p>', 'normal').removedHeadings).toEqual(['Escalation']);
  });

  it('is empty when no heading was removed', () => {
    expect(score('add-content').removedHeadings).toEqual([]);
  });
});

describe('scoreEdit: how tables are judged (noise cut, fix round 1)', () => {
  const both = ['normal', 'strict'] as const;
  const para = '<p>' + 'The platform team reviews open incidents every Monday and assigns an owner to each. '.repeat(4) + '</p>';
  const row = (cells: string[]) => `<tr>${cells.map((c) => `<td><p>${c}</p></td>`).join('')}</tr>`;
  const statusTable = (rows: string[][]) =>
    `<table><tbody><tr><th><p>Incident</p></th><th><p>State</p></th><th><p>Owner</p></th></tr>${rows.map(row).join('')}</tbody></table>`;
  const week1 = [['INC-101', 'Open', 'Alice'], ['INC-102', 'Open', 'Dmitri'], ['INC-103', 'Closed', 'Priya']];
  const week2 = [['INC-101', 'Closed', 'Bob'], ['INC-102', 'Open', 'Dmitri'], ['INC-103', 'Closed', 'Priya']];

  it.each(both)('never counts a kept table as lost: one row rewritten in a weekly status table (%s)', (s) => {
    const report = scoreEdit(para + statusTable(week1), para + statusTable(week2), s);
    expect(report.textRemovedRatio).toBe(0);
    expect(report.lost.tables).toBe(0);
    expect(report.level).toBe('ignore');
  });

  it.each(both)("the reviewer's case: a one-row table, 'Open / Alice' changed to 'Closed / Bob' (%s)", (s) => {
    const t = (state: string, owner: string) => `<table><tbody>${row([state, owner])}</tbody></table>`;
    const report = scoreEdit(para + t('Open', 'Alice'), para + t('Closed', 'Bob'), s);
    expect(report.lost.tables).toBe(0);
    expect(report.level).toBe('ignore');
  });

  it('never counts a kept table as lost, even with every cell rewritten', () => {
    const rewritten = week1.map(([id]) => [id.replace('INC', 'BUG'), 'Triaged', 'Unassigned']);
    expect(scoreEdit(para + statusTable(week1), para + statusTable(rewritten), 'strict').lost.tables).toBe(0);
  });

  it('counts only the missing table when one table is deleted and another kept with new cells', () => {
    const other = '<table><tbody><tr><td><p>Escalation phone bridge</p></td><td><p>+1 555 0100 extension 4471</p></td></tr></tbody></table>';
    const report = scoreEdit(para + statusTable(week1) + other, para + statusTable(week2), 'normal');
    expect(report.lost.tables).toBe(1);
  });

  const symbols = '<table><tbody><tr><td><p>-</p></td><td><p>\u2713</p></td></tr><tr><td><p>\u2713</p></td><td><p>-</p></td></tr></tbody></table>';
  const imagesOnly =
    '<table><tbody><tr><td><ac:image><ri:attachment ri:filename="a.png" /></ac:image></td></tr></tbody></table>';
  const macroOnly =
    '<table><tbody><tr><td><ac:structured-macro ac:name="jira"><ac:parameter ac:name="key">OPS-1</ac:parameter></ac:structured-macro></td></tr></tbody></table>';

  it.each([
    ['only symbols', symbols],
    ['only an image', imagesOnly],
    ['only a macro', macroOnly],
  ])('counts a deleted table with no words (%s) as lost, and flags losing it', (_name, t) => {
    for (const s of both) {
      const report = scoreEdit(para + t, para, s);
      expect(report.lost.tables).toBe(1);
      expect(report.level).toBe('flag');
    }
  });

  it('does not count a kept table with no words as lost', () => {
    expect(scoreEdit(para + symbols, para + symbols.replace('-', '\u2713'), 'strict').lost.tables).toBe(0);
  });
});

describe('scoreEdit: noise cut (N1), on the demo pages', () => {
  const body = (title: string) => {
    const page = demo.pages.find((p) => p.title === title);
    if (!page) throw new Error(`no demo page ${title}`);
    return page.body;
  };
  const runbook = body('Payments incident runbook');
  const api = body('Orders API reference');
  const both = ['normal', 'strict'] as const;

  // The runbook's six sections: the h1 introduction and five h2 sections.
  const sections = runbook.split(/(?=<h2>)/);
  const withoutSections = (...titles: string[]) =>
    sections.filter((s) => !titles.some((t) => s.startsWith(`<h2>${t}</h2>`))).join('');

  const tableHtml = /<table>.*?<\/table>/s.exec(api)![0];
  const rows = [...tableHtml.matchAll(/<tr>(.*?)<\/tr>/g)].map((m) => [...m[1].matchAll(/<t[hd]>(.*?)<\/t[hd]>/g)].map((c) => c[1]));

  it('has the fixtures the cases assume', () => {
    expect(sections).toHaveLength(6);
    expect(rows).toHaveLength(5);
    expect(analyzeStorage(runbook).stats.links).toBe(0);
  });

  describe('tables', () => {
    const [header, ...data] = rows;
    const asList = `<p>${header.join(', ')}</p><ul>${data.map((r) => `<li>${r[0]} ${r[1]}: ${r[2]} (${r[3]})</li>`).join('')}</ul>`;

    it.each(both)('ignores a table converted to a bullet list with the same text (%s)', (s) => {
      const report = scoreEdit(api, api.replace(tableHtml, asList), s);
      expect(report.textRemovedRatio).toBe(0);
      expect(report.lost.tables).toBe(0);
      expect(report.level).toBe('ignore');
    });

    it.each(both)('flags a table deleted together with its text (%s)', (s) => {
      const report = scoreEdit(api, api.replace(tableHtml, ''), s);
      expect(report.lost.tables).toBe(1);
      expect(report.level).toBe('flag');
    });

    it('counts a table as lost when at least half of its own text is gone, even if some cells survive', () => {
      // Only the header row survives, as a paragraph: well under half of the table's text.
      const report = scoreEdit(api, api.replace(tableHtml, `<p>${header.join(' ')}</p>`), 'normal');
      expect(report.lost.tables).toBe(1);
      expect(report.level).toBe('flag');
    });

    it('does not count a table as lost when more than half of its text is kept elsewhere', () => {
      // Three of the four data rows and the header survive as a list.
      const kept = `<p>${header.join(', ')}</p><ul>${data.slice(0, 3).map((r) => `<li>${r.join(' ')}</li>`).join('')}</ul>`;
      expect(scoreEdit(api, api.replace(tableHtml, kept), 'normal').lost.tables).toBe(0);
    });

    it('does not let words kept in the prose stand in for a deleted table', () => {
      // Every word of this table also appears in the paragraph, which is kept: the table is still gone.
      const prose = '<p>' + 'prod staging owner url env '.repeat(10) + '</p>';
      const t = '<table><tbody><tr><td><p>prod</p></td><td><p>owner</p></td></tr><tr><td><p>staging</p></td><td><p>url env</p></td></tr></tbody></table>';
      expect(scoreEdit(prose + t, prose, 'normal').lost.tables).toBe(1);
    });
  });

  describe('links', () => {
    const phrases = ['payments dashboard', 'card processor', 'deploy tool', 'incident channel', 'postmortem', 'finance channel'];
    const link = (p: string) => `<a href="https://wiki.example.com/${p.replace(/ /g, '-')}">${p}</a>`;
    const withLinks = (linked: string[]) => linked.reduce((b, p) => b.replace(p, link(p)), runbook);
    const linked = withLinks(phrases);

    it('links all six phrases', () => {
      expect(analyzeStorage(linked).stats.links).toBe(6);
    });

    it.each(both)('ignores 3 dead links removed, their words kept (%s)', (s) => {
      const report = scoreEdit(linked, withLinks(phrases.slice(3)), s);
      expect(report.lost.links).toBe(3);
      expect(report.textRemovedRatio).toBe(0);
      expect(report.level).toBe('ignore');
    });

    it.each(both)('ignores 3 dead links removed with their words (%s)', (s) => {
      const after = phrases.slice(0, 3).reduce((b, p) => b.replace(link(p), ''), linked);
      expect(scoreEdit(linked, after, s).level).toBe('ignore');
    });

    it.each(both)('flags 6 links removed, text otherwise unchanged (%s)', (s) => {
      const report = scoreEdit(linked, runbook, s);
      expect(report.lost.links).toBe(6);
      expect(report.level).toBe('flag');
    });

    it('rounds half a loss per link down after summing: 1 heading and 1 link is 1 loss, 1 heading and 2 links is 2', () => {
      const page = '<h2>A</h2><h2>B</h2><p>' + 'body text '.repeat(20) + link('x') + ' ' + link('y') + '</p>';
      expect(scoreEdit(page, page.replace('<h2>B</h2>', '').replace(link('x'), 'x'), 'strict').level).toBe('ignore');
      expect(scoreEdit(page, page.replace('<h2>B</h2>', '').replace(link('x'), 'x').replace(link('y'), 'y'), 'strict').level).toBe('flag');
    });
  });

  describe('images', () => {
    const image = (f: string) => `<ac:image ac:align="center"><ri:attachment ri:filename="${f}" /></ac:image>`;
    const intro = sections[0];
    const withImages = (...files: string[]) => runbook.replace(intro, intro + files.map(image).join(''));

    it.each(both)('ignores removing the only image on a page, text unchanged (%s)', (s) => {
      const report = scoreEdit(withImages('flow.png'), runbook, s);
      expect(report.lost.images).toBe(1);
      expect(report.level).toBe('ignore');
    });

    it.each(both)('flags removing every image from a page that had 2 or more (%s)', (s) => {
      expect(scoreEdit(withImages('flow.png', 'routing.png'), runbook, s).level).toBe('flag');
      expect(scoreEdit(withImages('a.png', 'b.png', 'c.png'), runbook, s).level).toBe('flag');
    });

    it('ignores removing one of two images, text unchanged', () => {
      expect(scoreEdit(withImages('flow.png', 'routing.png'), withImages('flow.png'), 'normal').level).toBe('ignore');
    });
  });

  describe('sections', () => {
    it.each(both)('flags 2 of 6 runbook sections deleted, about a third of the text (%s)', (s) => {
      const report = scoreEdit(runbook, withoutSections('Detection', 'Triage'), s);
      expect(report.textRemovedRatio).toBeGreaterThan(0.3);
      expect(report.textRemovedRatio).toBeLessThan(0.35);
      expect(report.lost.headings).toBe(2);
      expect(report.level).toBe('flag');
    });

    it('ignores 1 of 6 runbook sections deleted (about 15%) under normal, flags it under strict', () => {
      const after = withoutSections('Triage');
      const normal = scoreEdit(runbook, after, 'normal');
      expect(normal.textRemovedRatio).toBeGreaterThanOrEqual(0.15);
      expect(normal.textRemovedRatio).toBeLessThan(0.17);
      expect(normal.level).toBe('ignore');
      expect(scoreEdit(runbook, after, 'strict').level).toBe('flag');
    });

    it('ignores 2 sections deleted under normal when they hold less than a quarter of the text', () => {
      // The h1 introduction (9%) and Customer communication (12.5%).
      const after = sections.filter((s, i) => i !== 0 && !s.startsWith('<h2>Customer communication</h2>')).join('');
      const report = scoreEdit(runbook, after, 'normal');
      expect(report.lost.headings).toBe(2);
      expect(report.textRemovedRatio).toBeLessThan(0.25);
      expect(report.level).toBe('ignore');
    });

    it('ignores a small section deleted under strict when it holds less than 15% of the text', () => {
      // Customer communication alone: about 12.5%.
      expect(scoreEdit(runbook, withoutSections('Customer communication'), 'strict').level).toBe('ignore');
    });
  });
});

describe('round 2: the wipe rule (C2), short notes (C3), placeholders (C4), code blocks (C5)', () => {
  const levels = ['normal', 'strict'] as const;
  const prose = '<p>' + 'Settlement runs nightly and pages on-call when it fails. '.repeat(4) + '</p>';
  const runbook = fixture('ninety-five-percent-removed', 'before');
  const long = '<p>' + 'Settlement runs nightly and pages on-call when it fails. '.repeat(120) + '</p>';
  const jira = (key: string) =>
    `<ac:structured-macro ac:name="jira" ac:schema-version="1" ac:macro-id="m-${key}"><ac:parameter ac:name="server">System JIRA</ac:parameter><ac:parameter ac:name="key">${key}</ac:parameter></ac:structured-macro>`;
  const emptyInfo = '<ac:structured-macro ac:name="info" ac:schema-version="1"><ac:rich-text-body><p /></ac:rich-text-body></ac:structured-macro>';
  const emptyTable = '<table><tbody><tr><td><p /></td><td><p>&nbsp;</p></td></tr></tbody></table>';
  const image = '<ac:image><ri:attachment ri:filename="diagram.png" /></ac:image>';
  const include =
    '<ac:structured-macro ac:name="include" ac:schema-version="1"><ac:parameter ac:name=""><ac:link><ri:page ri:content-title="Shared runbook" /></ac:link></ac:parameter></ac:structured-macro>';
  const code = (body: string, name = 'code') =>
    `<ac:structured-macro ac:name="${name}" ac:schema-version="1"><ac:parameter ac:name="language">bash</ac:parameter><ac:plain-text-body><![CDATA[${body}]]></ac:plain-text-body></ac:structured-macro>`;

  describe.each(levels)('%s', (s) => {
    it('wipes a page emptied down to one empty info panel', () => {
      expect(scoreEdit(runbook, emptyInfo, s).level).toBe('wipe');
    });

    it('wipes a page emptied down to one empty table', () => {
      expect(scoreEdit(runbook, emptyTable, s).level).toBe('wipe');
    });

    it('wipes a page with 12 Jira macros cut down to one of them', () => {
      const keys = Array.from({ length: 12 }, (_, n) => `PAY-${n + 1}`);
      expect(scoreEdit(prose + keys.map(jira).join(''), jira('PAY-1'), s).level).toBe('wipe');
    });

    it('flags, not wipes, a page of text and one image with the text deleted and the image kept', () => {
      expect(scoreEdit(prose + image, image, s).level).toBe('flag');
    });

    it('flags, not wipes, a page with 3 macros that keeps 1', () => {
      expect(scoreEdit(prose + jira('A-1') + jira('A-2') + jira('A-3'), jira('A-2'), s).level).toBe('flag');
    });

    it('flags, not wipes, a page replaced by a new include macro', () => {
      expect(scoreEdit(prose, include, s).level).toBe('flag');
      expect(scoreEdit(runbook, include, s).level).toBe('flag');
    });

    it('flags, not wipes, a page whose one kept Jira macro now names another issue', () => {
      // A Jira macro the before did not have brings content from elsewhere, like an include.
      expect(scoreEdit(prose + jira('B-1'), jira('B-2'), s).level).toBe('flag');
    });

    it('wipes a page emptied down to a bare macro with no body and no parameters (judges, case 1d)', () => {
      for (const after of [
        '<ac:structured-macro ac:name="jira" />',
        '<ac:structured-macro ac:name="zz-nope"></ac:structured-macro>',
        '<ac:structured-macro ac:name="info" ac:schema-version="1" />',
      ]) {
        expect(scoreEdit(runbook, after, s).level).toBe('wipe');
      }
    });

    it('flags, not wipes, a page replaced by a children macro, which lists pages with no parameters', () => {
      expect(scoreEdit(runbook, '<ac:structured-macro ac:name="children" ac:schema-version="2" />', s).level).toBe('flag');
    });

    it('still wipes when a new panel with a few characters is added to the emptied page', () => {
      const panel = '<ac:structured-macro ac:name="info"><ac:rich-text-body><p>x</p></ac:rich-text-body></ac:structured-macro>';
      expect(scoreEdit(runbook, panel, s).level).toBe('wipe');
    });

    it('scores a wipe that leaves a short note (5 to 300 visible characters) as a flag marked stub', () => {
      for (const [before, after] of [
        [runbook, '<p>Being rewritten, back soon.</p>'],
        [runbook, '<p>Moved to <ac:link><ri:page ri:content-title="New" /></ac:link></p>'],
        [runbook, '<p>Mail us</p>'],
        [long, '<p>' + 'x'.repeat(300) + '</p>'],
      ]) {
        const report = scoreEdit(before, after, s);
        expect(report.level).toBe('flag');
        expect(report.stub).toBe(true);
      }
    });

    it('still wipes when fewer than 5 or more than 300 visible characters are left, and marks no stub', () => {
      for (const [before, after] of [
        [runbook, '<p>TBD</p>'],
        [runbook, '<p />'],
        [long, '<p>' + 'x'.repeat(301) + '</p>'],
      ]) {
        const report = scoreEdit(before, after, s);
        expect(report.level).toBe('wipe');
        expect(report.stub).toBeUndefined();
      }
    });

    it('does not mark an ordinary flag as a stub', () => {
      expect(score('half-deleted', s).stub).toBeUndefined();
    });

    it('counts text moved into placeholders as removed', () => {
      const hidden = `<p><ac:placeholder>${'Settlement runs nightly and pages on-call. '.repeat(30)}</ac:placeholder></p>`;
      expect(scoreEdit(runbook, hidden, s).level).toBe('wipe');
    });

    it('flags removing a code or noformat block that had content', () => {
      for (const name of ['code', 'noformat']) {
        const block = code('kubectl rollout restart deploy/payments-api', name);
        expect(scoreEdit(runbook + block, runbook, s).level).toBe('flag');
        // Emptied in place counts the same.
        expect(scoreEdit(runbook + block, runbook + code('', name), s).level).toBe('flag');
      }
    });

    it('does not flag removing an empty code block, or editing one', () => {
      expect(scoreEdit(runbook + code(''), runbook, s).level).toBe('ignore');
      expect(scoreEdit(runbook + code('make test'), runbook + code('make check'), s).level).toBe('ignore');
    });
  });

  it('does not count placeholder text as page text', () => {
    expect(storageStats('<p><ac:placeholder>Type your notes here</ac:placeholder></p>').textChars).toBe(0);
  });
});

describe('round 2 fix round 1: stand-ins, the named exemption list, attribute text', () => {
  const run = (demo as { pages: Array<{ body: string }> }).pages[0].body;
  const text = '<p>' + 'Runbook step text that matters a lot. '.repeat(30) + '</p>';
  const levels = ['normal', 'strict'] as const;

  describe.each(levels)('%s', (s) => {
    it('matches images by file or URL: a different tiny image does not keep a wipe at flag (I1)', () => {
      const before = text + '<ac:image><ri:attachment ri:filename="arch.png" /></ac:image>';
      expect(scoreEdit(before, '<ac:image><ri:url ri:value="https://x/1.png" /></ac:image>', s).level).toBe('wipe');
      // The same image kept is still kept.
      expect(scoreEdit(before, '<ac:image><ri:attachment ri:filename="arch.png" /></ac:image>', s).level).toBe('flag');
    });

    it('matches tables by their text: new "x" tables do not stand in for old ones (T1, T2)', () => {
      const one = text + '<table><tbody><tr><td>Owner</td><td>Payments</td></tr><tr><td>On call</td><td>Rota</td></tr></tbody></table>';
      expect(scoreEdit(one, '<table><tbody><tr><td>x</td></tr></tbody></table>', s).level).toBe('wipe');
      const many = text + Array.from({ length: 10 }, (_, i) => `<table><tbody><tr><td>row ${i} data</td></tr></tbody></table>`).join('');
      const twoNew = '<table><tbody><tr><td>x</td></tr></tbody></table><table><tbody><tr><td>y</td></tr></tbody></table>';
      expect(scoreEdit(many, twoNew, s).level).toBe('wipe');
    });

    it('lowers a wipe to flag only for a named macro that shows content from elsewhere, and marks it (E1, E3, E4)', () => {
      for (const after of [
        '<ac:structured-macro ac:name="children" />',
        '<ac:structured-macro ac:name="include"><ac:parameter ac:name=""><ac:link><ri:page ri:content-title="nope" /></ac:link></ac:parameter></ac:structured-macro>',
        '<ac:structured-macro ac:name="jira"><ac:parameter ac:name="key">X-1</ac:parameter></ac:structured-macro>',
      ]) {
        const report = scoreEdit(run, after, s);
        expect(report).toMatchObject({ level: 'flag', elsewhere: true });
        expect(report.stub).toBeUndefined();
      }
    });

    it('counts an unknown macro, or an empty body macro with a parameter, as nothing kept (E2, E5, E6)', () => {
      for (const after of [
        '<ac:structured-macro ac:name="zz"><ac:parameter ac:name="a">b</ac:parameter></ac:structured-macro>',
        '<ac:structured-macro ac:name="info"><ac:parameter ac:name="title">x</ac:parameter></ac:structured-macro>',
        '<ac:structured-macro ac:name="zz"><ac:parameter ac:name="a">b</ac:parameter><ac:rich-text-body></ac:rich-text-body></ac:structured-macro>',
      ]) {
        const report = scoreEdit(run, after, s);
        expect(report.level).toBe('wipe');
        expect(report.elsewhere).toBeUndefined();
      }
    });

    it('does not count text inside ac:adf-attribute as visible for the short-note minimum (S2)', () => {
      const after =
        '<ac:adf-extension><ac:adf-node type="x"><ac:adf-attribute key="k">abcde</ac:adf-attribute></ac:adf-node></ac:adf-extension>';
      const report = scoreEdit(run, after, s);
      expect(report.level).toBe('wipe');
      expect(report.stub).toBeUndefined();
    });

    it('does not mark an ordinary flag or wipe as elsewhere', () => {
      expect(score('half-deleted', s).elsewhere).toBeUndefined();
      expect(scoreEdit(run, '<p />', s).elsewhere).toBeUndefined();
    });
  });

  it('wipeShaped is true for a wipe and for a wipe lowered by a short note or the exemption', () => {
    expect(wipeShaped(scoreEdit(run, '<p />', 'normal'))).toBe(true);
    expect(wipeShaped(scoreEdit(run, '<p>Retired, see the new page.</p>', 'normal'))).toBe(true);
    expect(wipeShaped(scoreEdit(run, '<ac:structured-macro ac:name="children" />', 'normal'))).toBe(true);
    expect(wipeShaped(score('half-deleted'))).toBe(false);
  });
});

describe('round 2 fix round 2: macros outside the named list, edited tables, attribute text', () => {
  const levels = ['normal', 'strict'] as const;
  const prose = '<p>' + 'Runbook step text that matters a lot here. '.repeat(100) + '</p>';
  const drawio = (name = 'arch', revision = 3) =>
    `<ac:structured-macro ac:name="drawio"><ac:parameter ac:name="diagramName">${name}</ac:parameter><ac:parameter ac:name="revision">${revision}</ac:parameter></ac:structured-macro>`;
  const toc = '<ac:structured-macro ac:name="toc" />';
  const viewFile =
    '<ac:structured-macro ac:name="view-file"><ac:parameter ac:name="name"><ri:attachment ri:filename="spec.pdf" /></ac:parameter></ac:structured-macro>';

  describe.each(levels)('%s', (s) => {
    it('ignores saving a diagram-only page unchanged (CRITICAL regression)', () => {
      expect(scoreEdit(drawio(), drawio(), s).level).toBe('ignore');
      expect(scoreEdit(viewFile, '<h2>Spec</h2>' + viewFile, s).level).toBe('ignore');
    });

    it('never wipes a diagram-only page whose diagram was edited', () => {
      expect(scoreEdit(drawio(), drawio('arch', 4), s).level).not.toBe('wipe');
    });

    it('ignores removing a toc or a short caption next to the diagram', () => {
      expect(scoreEdit(toc + drawio(), drawio(), s).level).toBe('ignore');
      expect(scoreEdit('<p>Figure 1: payments flow</p>' + drawio(), drawio(), s).level).toBe('ignore');
    });

    it('does not wipe when one of two diagrams is removed', () => {
      expect(scoreEdit(drawio() + drawio('b'), drawio(), s).level).not.toBe('wipe');
    });

    it('flags, not wipes, text deleted with the diagram kept, or one of three diagrams kept', () => {
      expect(scoreEdit(prose + drawio(), drawio(), s).level).toBe('flag');
      expect(scoreEdit(prose + drawio() + drawio('b') + drawio('c'), drawio(), s).level).toBe('flag');
    });

    it('still wipes a page whose prose and diagram were replaced by a new unknown macro', () => {
      expect(scoreEdit(prose + drawio(), drawio('other'), s).level).toBe('wipe');
    });

    it('counts a kept table with a few edited cells as kept; new tables still do not count', () => {
      const rows = (v: string) =>
        Array.from({ length: 12 }, (_, i) => `<tr><td>Service ${i} owner</td><td>${v} team member ${i}</td></tr>`).join('');
      const tbl = (v: string) => `<table><tbody>${rows(v)}</tbody></table>`;
      const oneCell = tbl('Payments').replace('Service 0 owner', 'Service 0 lead');
      expect(scoreEdit(prose + tbl('Payments'), oneCell, s).level).toBe('flag');
      // Every second cell changed: half survive, still kept.
      expect(scoreEdit(prose + tbl('Payments'), tbl('Billing'), s).level).toBe('flag');
      expect(scoreEdit(prose + tbl('Payments'), '<table><tbody><tr><td>x</td></tr></tbody></table>', s).level).toBe('wipe');
    });

    it('does not count attribute text in the removed share: a full wipe adding 400 attribute characters is a wipe', () => {
      const attr = '<ac:adf-extension><ac:adf-node type="x"><ac:adf-attribute key="k">' + 'a'.repeat(400) + '</ac:adf-attribute></ac:adf-node></ac:adf-extension>';
      const report = scoreEdit(prose, attr, s);
      expect(report.level).toBe('wipe');
      expect(report.textRemovedRatio).toBe(1);
    });
  });
});

describe('round 2 fix round 3: linear table matching, header rows, emptied check by macro name', () => {
  const prose = '<p>' + 'Runbook step text that matters a lot here. '.repeat(100) + '</p>';
  const kv = (k: string, v: string) =>
    `<table><tbody><tr><th>Owner</th><th>Status</th></tr><tr><td>${k}</td><td>${v}</td></tr></tbody></table>`;
  const junk = 'lorem ipsum filler '.repeat(20);
  const drawio = '<ac:structured-macro ac:name="drawio"><ac:parameter ac:name="diagramName">arch</ac:parameter></ac:structured-macro>';
  const zz = '<ac:structured-macro ac:name="zz"><ac:parameter ac:name="a">b</ac:parameter></ac:structured-macro>';

  it.each(['normal', 'strict'] as const)('a header row alone does not keep a table (H4, H5), %s', (s) => {
    const ten = Array.from({ length: 10 }, (_, i) => kv(`team${i}`, `state${i}`)).join('');
    expect(scoreEdit(prose + ten, kv(junk, 'y') + kv('p', 'q'), s).level).toBe('wipe');
    expect(scoreEdit(prose + kv('team', 'ok'), kv(junk, 'y'), s).level).toBe('wipe');
    // The same table kept, one data cell edited, is kept.
    expect(scoreEdit(prose + kv('team', 'ok') + kv('crew', 'fine'), kv('team', 'ok'), s).level).toBe('flag');
  });

  it.each(['normal', 'strict'] as const)('a diagram-only page replaced by a new macro of another name is a wipe (G4), %s', (s) => {
    expect(scoreEdit(drawio, zz, s).level).toBe('wipe');
    // Edited in place (same name, other parameters) it is still the diagram.
    expect(scoreEdit(drawio, drawio.replace('arch', 'arch-v2'), s).level).toBe('ignore');
  });

  describe('performance with many tables that share a cell', () => {
    let adv = '';
    for (let i = 0; adv.length < 4_500_000; i++) adv += `<table><tbody><tr><td>N/A</td><td>row ${i} value text here</td></tr></tbody></table>`;
    let after = '';
    for (let j = 0; after.length < 200_000; j++) after += `<table><tbody><tr><td>N/A</td><td>j${j}</td><td>k${j}</td></tr></tbody></table>`;

    it.each([
      ['a short paragraph', '<p>x</p>'],
      ['one table that shares the cell', '<table><tbody><tr><td>N/A</td><td>junk</td></tr></tbody></table>'],
      ['200 KB of tables that share the cell', after],
    ])('scores 4.5 MB of them wiped to %s in under 2 seconds', (_name, wiped) => {
      const t0 = performance.now();
      const report = scoreEdit(adv, wiped, 'normal');
      expect(performance.now() - t0).toBeLessThan(2000);
      expect(report.level).not.toBe('ignore');
    });
  });
});

describe('round 2 fix round 4: a one-row table has no header row', () => {
  const prose = '<p>' + 'Runbook step text that matters a lot here. '.repeat(100) + '</p>';
  const row = (...cells: string[]) => `<table><tbody><tr>${cells.map((c) => `<td>${c}</td>`).join('')}</tr></tbody></table>`;
  const kv = (k: string, v: string) =>
    `<table><tbody><tr><th>Owner</th><th>Status</th></tr><tr><td>${k}</td><td>${v}</td></tr></tbody></table>`;

  it.each(['normal', 'strict'] as const)('keeps an unchanged one-row table when the prose is deleted: flag, not stub, %s', (s) => {
    for (const t of [row('Owner', 'Payments'), row('a', 'b'), row('Owner', 'Payments', 'Region', 'EU')]) {
      const report = scoreEdit(prose + t, t, s);
      expect(report.level).toBe('flag');
      expect(report.stub).toBeUndefined();
    }
    // A cell edited in a one-row table of two cells: half survive, still kept (regress R5).
    expect(scoreEdit(prose + row('Owner', 'Payments'), row('Owner', 'Billing'), s)).toMatchObject({ level: 'flag' });
    expect(scoreEdit(prose + row('Owner', 'Payments'), row('Owner', 'Billing'), s).stub).toBeUndefined();
  });

  it.each(['normal', 'strict'] as const)('still needs a data cell in a table with a header row, %s', (s) => {
    const junk = 'lorem ipsum filler '.repeat(20);
    const ten = Array.from({ length: 10 }, (_, i) => kv(`team${i}`, `state${i}`)).join('');
    expect(scoreEdit(prose + ten, kv(junk, 'y') + kv('p', 'q'), s).level).toBe('wipe'); // H4
    expect(scoreEdit(prose + kv('team', 'ok'), kv(junk, 'y'), s).level).toBe('wipe'); // H5
    // A one-row table of th cells is all header: it alone keeps nothing.
    const thRow = '<table><tbody><tr><th>Owner</th><th>Status</th></tr></tbody></table>';
    expect(scoreEdit(prose + thRow, thRow + `<p>${junk}</p>`.repeat(1), s).level).not.toBe('ignore');
  });
});

describe('proposalPreview: what a proposed page would say (F1)', () => {
  it('keeps the visible text, one line per heading, paragraph, list item and table cell', () => {
    const page =
      '<h1>Payments runbook</h1><p>Hello <strong>world</strong>, a &amp; b.</p>' +
      '<ul><li><p>one</p></li><li>two</li></ul>' +
      '<table><tbody><tr><th>Who</th><td>Dana   \n  Reyes</td></tr></tbody></table>';
    const text = 'Payments runbook\nHello world, a & b.\none\ntwo\nWho\nDana Reyes';
    expect(proposalPreview(page)).toEqual({ text, total: text.length, embeds: 0 });
  });

  it('leaves out markup, macro parameters, placeholders and adf-attribute text', () => {
    const page =
      '<ac:structured-macro ac:name="info"><ac:parameter ac:name="title">SECRETPARAM</ac:parameter>' +
      '<ac:rich-text-body><p>Shown</p></ac:rich-text-body></ac:structured-macro>' +
      '<p><ac:placeholder>Type something here</ac:placeholder></p>' +
      '<ac:adf-extension><ac:adf-node type="panel"><ac:adf-attribute key="panel-type">warning</ac:adf-attribute>' +
      '<ac:adf-content><p>Panel text</p></ac:adf-content></ac:adf-node></ac:adf-extension>' +
      '<!-- a comment --><p><a href="https://example.com/x">link words</a></p>';
    const out = proposalPreview(page);
    expect(out.text).toBe('Shown\nPanel text\nlink words');
    expect(out.text).not.toMatch(/SECRETPARAM|Type something|warning|example\.com|comment|</);
  });

  it(`cuts the text to ${PREVIEW_CHARS} characters and keeps the total`, () => {
    const lines = Array.from({ length: 20 }, (_, k) => String(k).padStart(2, '0') + 'x'.repeat(98));
    const out = proposalPreview(lines.map((l) => `<p>${l}</p>`).join(''));
    const full = lines.join('\n');
    expect(full.length).toBe(2019);
    expect(out).toEqual({ text: full.slice(0, PREVIEW_CHARS), total: 2019, embeds: 0 });
  });

  it('never cuts between the two halves of a surrogate pair', () => {
    const out = proposalPreview(`<p>${'a'.repeat(PREVIEW_CHARS - 1)}\u{1F600}b</p>`);
    expect(out.text).toBe('a'.repeat(PREVIEW_CHARS - 1));
    expect(out.total).toBe(PREVIEW_CHARS + 2);
  });

  it('an empty page has no text and nothing else', () => {
    for (const page of ['', '<p> </p>', '<p><ac:placeholder>Write here</ac:placeholder></p>', '<ac:structured-macro ac:name="toc" />']) {
      expect(proposalPreview(page)).toEqual({ text: '', total: 0, embeds: 0 });
    }
  });

  it('counts images and macros with content when the page has them', () => {
    const page =
      '<ac:image><ri:attachment ri:filename="diagram.png" /></ac:image>' +
      '<ac:structured-macro ac:name="jira"><ac:parameter ac:name="key">OPS-1</ac:parameter></ac:structured-macro>';
    expect(proposalPreview(page)).toEqual({ text: '', total: 0, embeds: 2 });
  });
});

describe('round 4: a heading is lost only when its text is gone (S1), one big section (S2)', () => {
  const both = ['normal', 'strict'] as const;
  const runbook = demo.pages.find((p) => p.title === 'Payments incident runbook')!.body;
  const three = ['Detection', 'Triage', 'Mitigation'];
  const replaceHeadings = (page: string, titles: string[], to: (t: string) => string) =>
    titles.reduce((p, t) => p.replace(`<h2>${t}</h2>`, to(t)), page);
  const body = '<p>' + 'Settlement runs nightly and pages on-call when it fails. '.repeat(6) + '</p>';

  describe('S1', () => {
    it.each(both)('ignores three h2 headings turned into bold paragraphs, text unchanged (%s)', (s) => {
      const report = scoreEdit(runbook, replaceHeadings(runbook, three, (t) => `<p><strong>${t}</strong></p>`), s);
      expect(report.textRemovedRatio).toBe(0);
      expect(report.lost.headings).toBe(0);
      expect(report.removedHeadings).toEqual([]);
      expect(report.level).toBe('ignore');
    });

    it.each(both)('ignores three headings renamed, text otherwise unchanged: the heading count did not drop (%s)', (s) => {
      const report = scoreEdit(runbook, replaceHeadings(runbook, three, (t) => `<h2>${t} steps</h2>`), s);
      expect(report.lost.headings).toBe(0);
      expect(report.removedHeadings).toEqual([]);
      expect(report.level).toBe('ignore');
    });

    it('counts 2 sections deleted and 1 heading renamed as 2 lost, and names 2 gone titles in page order', () => {
      const sections = runbook.split(/(?=<h2>)/);
      const after = sections
        .filter((x) => !x.startsWith('<h2>Detection</h2>') && !x.startsWith('<h2>Triage</h2>'))
        .join('')
        .replace('<h2>Mitigation</h2>', '<h2>Mitigation steps</h2>');
      for (const s of both) {
        const report = scoreEdit(runbook, after, s);
        expect(report.lost.headings).toBe(2);
        expect(report.removedHeadings).toEqual(['Detection', 'Triage']);
        expect(report.level).toBe('flag');
      }
    });

    it('names at most as many gone titles as headings were lost, those whose section body is gone first', () => {
      // Alpha renamed, Beta deleted with its section: two titles gone, one heading fewer.
      const before =
        '<h2>Alpha</h2><p>Alpha explains the retry budget.</p><h2>Beta</h2><p>Beta lists the payment owners.</p><h2>Gamma</h2>' + body;
      const after = '<h2>Alpha 2</h2><p>Alpha explains the retry budget.</p><h2>Gamma</h2>' + body;
      const report = scoreEdit(before, after, 'normal');
      expect(report.lost.headings).toBe(1);
      expect(report.removedHeadings).toEqual(['Beta']);
    });

    it('keeps a heading moved to another level, or demoted with another case and spacing', () => {
      const before = '<h2>Rollback plan</h2><h2>Owners</h2><h2>Escalation path</h2>' + body;
      const after = '<h3>Rollback plan</h3><p><strong>OWNERS</strong></p><p><em>escalation\n   path</em></p>' + body;
      for (const s of both) {
        const report = scoreEdit(before, after, s);
        expect(report.lost.headings).toBe(0);
        expect(report.level).toBe('ignore');
      }
    });

    it('does not keep a heading whose text survives only inside a longer block', () => {
      const before = '<h2>Owners</h2><h2>Escalation</h2><h2>Rollback</h2>' + body;
      const after = '<p>Owners and escalation are on the rollback page.</p>' + body;
      expect(scoreEdit(before, after, 'normal').lost.headings).toBe(3);
    });

    it('counts duplicate titles by occurrence: two "Notes" headings before, one "Notes" text after, is one lost', () => {
      const before = '<h2>Notes</h2><p>a</p><h2>Notes</h2><p>b</p>' + body;
      const after = '<p><strong>Notes</strong></p><p>a</p><p>b</p>' + body;
      const report = scoreEdit(before, after, 'normal');
      expect(report.lost.headings).toBe(1);
      expect(report.removedHeadings).toEqual(['Notes']);
    });

    it('does not let a paragraph that was already there stand in for a deleted heading', () => {
      const before = '<h2>Notes</h2><p>Notes</p>' + body;
      const report = scoreEdit(before, '<p>Notes</p>' + body, 'normal');
      expect(report.lost.headings).toBe(1);
      expect(report.removedHeadings).toEqual(['Notes']);
    });

    it('does not count a kept heading as lost when a paragraph with the same text is deleted', () => {
      const before = '<h2>Notes</h2><p>Notes</p>' + body;
      expect(scoreEdit(before, '<h2>Notes</h2>' + body, 'normal').lost.headings).toBe(0);
    });

    it('ignores adf-attribute and placeholder text: a heading whose text survives only there is lost', () => {
      const before = '<h2>note</h2><h2>Write here</h2>' + body;
      const after =
        '<ac:adf-extension><ac:adf-node type="panel"><ac:adf-attribute key="panel-type">note</ac:adf-attribute>' +
        '<ac:adf-content><p>kept</p></ac:adf-content></ac:adf-node></ac:adf-extension>' +
        '<p><ac:placeholder>Write here</ac:placeholder></p>' + body;
      const report = scoreEdit(before, after, 'normal');
      expect(report.lost.headings).toBe(2);
      expect(report.removedHeadings).toEqual(['note', 'Write here']);
    });

    it('does not count empty headings, which have no text to lose', () => {
      const report = scoreEdit('<h2></h2><h3> </h3><h4></h4>' + body, body, 'strict');
      expect(report.lost.headings).toBe(0);
      expect(report.level).toBe('ignore');
    });

    it('scores a 4.5 MB body with every heading demoted to bold text well under a second', () => {
      const section = (i: number) => `<h2>Section ${i}</h2><p>Paragraph ${i} describes the retry policy for the settlement worker.</p>\n`;
      let before = '';
      for (let i = 0; before.length < 4_500_000; i++) before += section(i);
      const after = before.replace(/<h2>(.*?)<\/h2>/g, '<p><strong>$1</strong></p>');
      const t0 = performance.now();
      const report = scoreEdit(before, after, 'normal');
      const ms = performance.now() - t0;
      expect(report.lost.headings).toBe(0);
      expect(report.level).toBe('ignore');
      expect(ms).toBeLessThan(1000);
    });
  });

  describe('fix round 2: a section body deleted under a title kept as text', () => {
    const sections = runbook.split(/(?=<h2>)/);
    // The section's body deleted, its title left as a bold paragraph.
    const hollow = (page: string, ...titles: string[]) =>
      page
        .split(/(?=<h2>)/)
        .map((x) => {
          const t = titles.find((title) => x.startsWith(`<h2>${title}</h2>`));
          return t ? `<p><strong>${t}</strong></p>` : x;
        })
        .join('');

    it('has the sections the cases assume', () => {
      expect(sections.map((x) => /<h2>(.*?)<\/h2>/.exec(x)?.[1])).toEqual([
        undefined, 'Detection', 'Triage', 'Mitigation', 'Customer communication', 'After the incident',
      ]);
    });

    it('flags Detection and Triage bodies deleted, titles left as bold text, at normal (about 32%)', () => {
      const report = scoreEdit(runbook, hollow(runbook, 'Detection', 'Triage'), 'normal');
      expect(report.textRemovedRatio).toBeGreaterThan(0.25);
      expect(report.lost.headings).toBe(2);
      expect(report.removedHeadings).toEqual(['Detection', 'Triage']);
      expect(report.level).toBe('flag');
    });

    it('flags the Triage body deleted, title left as bold text, at strict (about 15%)', () => {
      const report = scoreEdit(runbook, hollow(runbook, 'Triage'), 'strict');
      expect(report.lost.headings).toBe(1);
      expect(report.removedHeadings).toEqual(['Triage']);
      expect(report.level).toBe('flag');
    });

    it.each(both)('flags one 43%% section deleted, its title left as bold text (%s)', (s) => {
      const page = `<h2>Keep</h2><p>${'k'.repeat(1000 - 8 - 426)}</p><h2>Gone</h2><p>${'g'.repeat(426)}</p>`;
      const report = scoreEdit(page, page.replace(/<h2>Gone<\/h2><p>g+<\/p>/, '<p><strong>Gone</strong></p>'), s);
      expect(report.textRemovedRatio).toBeGreaterThan(0.42);
      expect(report.lost.headings).toBe(1);
      expect(report.level).toBe('flag');
    });

    it.each(both)('ignores three headings demoted to bold text with a colon, bodies intact (%s)', (s) => {
      const report = scoreEdit(runbook, replaceHeadings(runbook, three, (t) => `<p><strong>${t}:</strong></p>`), s);
      expect(report.textRemovedRatio).toBe(0);
      expect(report.lost.headings).toBe(0);
      expect(report.removedHeadings).toEqual([]);
      expect(report.level).toBe('ignore');
    });

    it('does not count a heading still on the page as a heading, even with its body deleted', () => {
      // Triage stays a heading with its body gone; Detection is demoted with its body kept.
      const after = runbook
        .replace(sections[2], '<h2>Triage</h2>')
        .replace('<h2>Detection</h2>', '<p><strong>Detection</strong></p>');
      expect(scoreEdit(runbook, after, 'normal').lost.headings).toBe(0);
    });

    it('takes a deleted section, not a demoted one, as the lost one of two headings with the same title', () => {
      const before = '<h2>Notes</h2><p>Rotate the signing keys monthly.</p><h2>Notes</h2><p>Archive the old ledgers.</p>' + body;
      const after = '<p><strong>Notes</strong></p><p>Archive the old ledgers.</p>' + body;
      const report = scoreEdit(before, after, 'normal');
      expect(report.lost.headings).toBe(1);
      expect(report.removedHeadings).toEqual(['Notes']);
    });
  });

  describe('S2', () => {
    // One heading of 4 characters kept, one removed with its section: `removed` of 1000 visible characters.
    const page = (removed: number) =>
      `<h2>Keep</h2><p>${'k'.repeat(1000 - 8 - (removed - 4))}</p><h2>Gone</h2><p>${'g'.repeat(removed - 4)}</p>`;
    const cut = (p: string) => p.slice(0, p.indexOf('<h2>Gone</h2>'));

    it.each(both)('flags one section holding 44%% of the text deleted (%s)', (s) => {
      const report = scoreEdit(page(440), cut(page(440)), s);
      expect(report.textRemovedRatio).toBeCloseTo(0.44);
      expect(report.lost.headings).toBe(1);
      expect(report.level).toBe('flag');
    });

    it('flags one section with exactly 35% of the text under normal, ignores 34%', () => {
      expect(scoreEdit(page(350), cut(page(350)), 'normal').level).toBe('flag');
      const report = scoreEdit(page(340), cut(page(340)), 'normal');
      expect(report.textRemovedRatio).toBeCloseTo(0.34);
      expect(report.lost.headings).toBe(1);
      expect(report.level).toBe('ignore');
      expect(scoreEdit(page(340), cut(page(340)), 'strict').level).toBe('flag');
    });

    it('does not flag 44% of the text removed under normal when every heading stays', () => {
      const p = page(450);
      const report = scoreEdit(p, p.replace(/g+/, ''), 'normal');
      expect(report.textRemovedRatio).toBeGreaterThan(0.44);
      expect(report.lost.headings).toBe(0);
      expect(report.level).toBe('ignore');
    });
  });
});
