import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { scoreEdit } from '../src/score/damage';
import { storageStats } from '../src/score/stats';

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

  it.each(['body-emptied', 'ninety-five-percent-removed'])('%s is wipe', (name) => {
    expect(score(name).level).toBe('wipe');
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

  it.each(['normal', 'strict'] as const)('flags a table flattened to plain text (%s)', (sensitivity) => {
    const before = para + table(1);
    const after = para + '<p>Env 1 URL prod https://pay.example.com/1</p>';
    expect(scoreEdit(before, after, sensitivity).level).toBe('flag');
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
    const emptied = '<p>Page cleared.</p>';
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
    ['a mailto link with more text', '<p>Ask the payments team: <a href="mailto:pay@example.com">mail us</a></p>'],
    ['a tel link', '<p>Call <a href="tel:+15550100">on-call</a></p>'],
    ['zero-width spaces as entities and an empty link', '<p>&#8203;&#8203;&#8203;&#8203;&#8203;<a href="https://x.example"></a></p>'],
    ['zero-width characters and an empty link', '<p>\u200b\u200c\u200d\ufeff\u200b\u2060<a href="https://x.example"></a></p>'],
    ['hex zero-width entities and an empty link', '<p>&#x200B;&#x200b;&#xFEFF;&#x200D;&#x200C;<a href="https://x.example"></a></p>'],
    ['a mailto ri:url link', '<p>Mail us <ac:link><ri:url ri:value="mailto:a@b.c" /><ac:plain-text-link-body><![CDATA[here]]></ac:plain-text-link-body></ac:link></p>'],
    ['a tel ri:url link', '<p>Call us <ac:link><ri:url ri:value="tel:+15550100" /></ac:link></p>'],
    ['an anchor ri:url link', '<p>Read on <ac:link><ri:url ri:value="#steps" /></ac:link></p>'],
    ['an encoded mailto href', '<p>Mail us <a href="&#109;ailto:a@b.c">here</a></p>'],
  ])('still wipes a page emptied to %s (fix round 1, finding 3)', (_name, after) => {
    expect(scoreEdit(runbook, after, 'normal').level).toBe('wipe');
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

  it('still wipes when the only link left points inside the page or at a person', () => {
    expect(scoreEdit(runbook, '<p>See <a href="#top">top</a></p>', 'normal').level).toBe('wipe');
    expect(scoreEdit(runbook, '<p>Ask <ac:link><ri:user ri:account-id="abc" /></ac:link></p>', 'normal').level).toBe('wipe');
    expect(scoreEdit(runbook, '<p><ac:link ac:anchor="steps"><ac:plain-text-link-body><![CDATA[steps]]></ac:plain-text-link-body></ac:link></p>', 'normal').level).toBe('wipe');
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
