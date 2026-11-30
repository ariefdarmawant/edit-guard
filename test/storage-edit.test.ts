import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { analyzeStorage } from '../src/score/stats';
import { appendToPage, checkFragment, editSection, outline, replaceText, type Edited } from '../src/storage/edit';

const layout = readFileSync(new URL('./fixtures/edit-layout.xml', import.meta.url), 'utf8');
/** Top-level sections around a layout with headings and a layout without any. */
const mixed = readFileSync(new URL('./fixtures/edit-mixed.xml', import.meta.url), 'utf8');
const demo = JSON.parse(readFileSync(new URL('../scripts/demo-pages.json', import.meta.url), 'utf8')) as {
  pages: Array<{ title: string; body: string }>;
};
const runbook = demo.pages[0].body;
const ordersApi = demo.pages[1].body;
const nested =
  '<h2>A</h2><p>a</p><h3>A1</h3><p>a1</p><h4>A1x</h4><p>x</p><h3>A2</h3><p>a2</p><h2>B</h2><p>b</p>';

const ok = (r: unknown): Edited => {
  expect(r).toHaveProperty('storage');
  const e = r as Edited;
  expect(checkFragment(e.storage)).toBeUndefined();
  return e;
};

describe('outline', () => {
  it('lists the headings of a plain page in order with level and title', () => {
    expect(outline(runbook)).toEqual([
      { index: 0, level: 1, title: 'Payments incident runbook' },
      { index: 1, level: 2, title: 'Detection' },
      { index: 2, level: 2, title: 'Triage' },
      { index: 3, level: 2, title: 'Mitigation' },
      { index: 4, level: 2, title: 'Customer communication' },
      { index: 5, level: 2, title: 'After the incident' },
    ]);
  });

  it('counts headings at the top level and in layout cells, not in tables or macros', () => {
    expect(outline(layout)).toEqual([
      { index: 0, level: 2, title: 'Overview' },
      { index: 1, level: 3, title: 'Scope' },
      { index: 2, level: 2, title: 'Owners' },
      { index: 3, level: 2, title: 'Runbook' },
      { index: 4, level: 3, title: 'Escalation' },
      { index: 5, level: 2, title: 'Q&A' },
    ]);
  });

  it('reads heading text through formatting and links, and cuts it to 120 characters', () => {
    const long = 'x'.repeat(130);
    expect(outline(`<h2>Step <strong>one</strong>  <em>now</em></h2><h3>${long}</h3><h4></h4>`)).toEqual([
      { index: 0, level: 2, title: 'Step one now' },
      { index: 1, level: 3, title: 'x'.repeat(120) },
      { index: 2, level: 4, title: '' },
    ]);
  });

  it('reads every real storage fixture and demo page', () => {
    const dir = new URL('./fixtures/', import.meta.url);
    const pages = readdirSync(dir)
      .filter((f) => f.endsWith('.xml'))
      .map((f) => readFileSync(new URL(f, dir), 'utf8'));
    for (const f of ['live/page-v2-version.json', 'api/page-v2-version.json']) {
      pages.push(JSON.parse(readFileSync(new URL(f, dir), 'utf8')).body.storage.value);
    }
    pages.push(...demo.pages.map((p) => p.body));
    for (const page of pages) expect(outline(page)).toBeDefined();
  });

  it('is undefined for storage it cannot read', () => {
    expect(outline('<h2>Open<p>never closed')).toBeUndefined();
  });
});

describe('checkFragment', () => {
  it.each([
    '',
    'plain words',
    '<p>a &amp; b &mdash; c&#233;</p><ul><li><p>x</p></li></ul>',
    '<p>line<br /></p><hr/>',
    '<ac:structured-macro ac:name="code"><ac:plain-text-body><![CDATA[a < b && c]]></ac:plain-text-body></ac:structured-macro>',
    "<p class='quoted'>x</p><!-- a comment -->",
  ])('accepts well-formed storage: %s', (s) => {
    expect(checkFragment(s)).toBeUndefined();
  });

  it('tells the agent to close an empty element written as in HTML', () => {
    expect(checkFragment('<p>a<br>b</p>')).toMatch(/<br\/>/);
    expect(checkFragment('<hr>')).toMatch(/<hr\/>/);
  });

  it.each([
    ['<P>x</p>', /<\/p>.*<P>/],
    ['<p>a ]]> b</p>', /]]>/],
    ['<a href="?a=1&b=2">x</a>', /&amp;/],
    ['<p class="a" class="b">x</p>', /class.*twice/],
  ])('refuses what XML does not allow: %s', (s, reason) => {
    expect(checkFragment(s)).toMatch(reason);
  });

  it('accepts an escaped & in an attribute', () => {
    expect(checkFragment('<a href="?a=1&amp;b=2" title=\'x\'>x</a>')).toBeUndefined();
  });

  it.each([
    ['<p>unclosed', /<p>.*never closed/],
    ['<p>x</div>', /<\/div>/],
    ['</p>', /<\/p>/],
    ['<p>a<br></p>', /<br>|<\/p>/],
    ['<p>a & b</p>', /&amp;/],
    ['<p class=x>a</p>', /attribute/],
    ['<p class="x>a</p>', /quote|attribute/],
    ['<!-- open', /comment/],
    ['<![CDATA[open', /CDATA/],
    ['<?xml version="1.0"?><p/>', /declaration/],
    ['a < b', /</],
  ])('refuses malformed storage %s with a reason', (s, reason) => {
    const problem = checkFragment(s);
    expect(problem).toBeDefined();
    expect(problem).toMatch(reason);
  });
});

describe('editSection', () => {
  it('replaces one section body by heading, keeping the heading and every other section', () => {
    const out = ok(editSection(runbook, { heading: 'Triage' }, '<p>New triage steps.</p>'));
    const start = runbook.indexOf('<h2>Triage</h2>') + '<h2>Triage</h2>'.length;
    const end = runbook.indexOf('<h2>Mitigation</h2>');
    expect(out.storage).toBe(runbook.slice(0, start) + '<p>New triage steps.</p>' + runbook.slice(end));
    expect(out.sectionIndex).toBe(2);
  });

  it('finds the section by index, and by heading text with extra spaces', () => {
    const byIndex = ok(editSection(runbook, { sectionIndex: 2 }, '<p>x</p>'));
    const byText = ok(editSection(runbook, { heading: '  Triage ' }, '<p>x</p>'));
    expect(byIndex.storage).toBe(byText.storage);
  });

  it('ends a section at the next heading of the same or a higher level', () => {
    expect(ok(editSection(nested, { heading: 'A1' }, '<p>new</p>')).storage).toBe(
      '<h2>A</h2><p>a</p><h3>A1</h3><p>new</p><h3>A2</h3><p>a2</p><h2>B</h2><p>b</p>',
    );
    expect(ok(editSection(nested, { heading: 'A1x' }, '<p>new</p>')).storage).toBe(
      '<h2>A</h2><p>a</p><h3>A1</h3><p>a1</p><h4>A1x</h4><p>new</p><h3>A2</h3><p>a2</p><h2>B</h2><p>b</p>',
    );
    expect(ok(editSection(nested, { heading: 'A' }, '<p>new</p>')).storage).toBe('<h2>A</h2><p>new</p><h2>B</h2><p>b</p>');
    expect(ok(editSection(nested, { heading: 'B' }, '')).storage).toBe(nested.slice(0, nested.indexOf('<h2>B</h2>')) + '<h2>B</h2>');
  });

  it('keeps a section inside its layout cell', () => {
    const scope = ok(editSection(layout, { heading: 'Scope' }, '<p>All payments.</p>'));
    expect(scope.storage).toContain('<h3>Scope</h3><p>All payments.</p></ac:layout-cell><ac:layout-cell><h2>Owners</h2>');
    const overview = ok(editSection(layout, { heading: 'Overview' }, '<p>New.</p>'));
    expect(overview.storage).toContain('<h2>Overview</h2><p>New.</p></ac:layout-cell><ac:layout-cell><h2>Owners</h2>');
    const qa = ok(editSection(layout, { heading: 'Q&A' }, '<p>Ask us.</p>'));
    expect(qa.storage.endsWith('<h2>Q&amp;A</h2><p>Ask us.</p></ac:layout-cell></ac:layout-section></ac:layout>')).toBe(true);
  });

  it('ends a top-level section where a layout holding section headings starts (reviewer repro)', () => {
    const repro =
      '<h2>Intro</h2><p>Hello.</p><ac:layout><ac:layout-section ac:type="two_equal"><ac:layout-cell><h2>Left</h2><p>l</p>' +
      '</ac:layout-cell><ac:layout-cell><h2>Right</h2><p>r</p></ac:layout-cell></ac:layout-section></ac:layout><h2>Next</h2><p>n</p>';
    expect(ok(editSection(repro, { heading: 'Intro' }, '<p>New intro.</p>')).storage).toBe(
      repro.replace('<p>Hello.</p>', '<p>New intro.</p>'),
    );
    expect(ok(appendToPage(repro, '<p>z</p>', { heading: 'Intro' })).storage).toBe(
      repro.replace('<p>Hello.</p>', '<p>Hello.</p><p>z</p>'),
    );
  });

  it('on a page mixing top-level sections and layouts, never spans a layout that holds sections', () => {
    expect(outline(mixed)?.map((s) => s.title)).toEqual(['Ledger guide', 'Intro', 'Left', 'Right', 'Next', 'Last']);
    const h1 = ok(editSection(mixed, { heading: 'Ledger guide' }, '<p>New.</p>')).storage;
    expect(h1).toBe('<h1>Ledger guide</h1><p>New.</p>' + mixed.slice(mixed.indexOf('<ac:layout>')));
    const left = ok(editSection(mixed, { heading: 'Left' }, '<p>L</p>')).storage;
    expect(left).toBe(mixed.replace('<p>Left text.</p>', '<p>L</p>'));
    // A layout with no section headings in it is part of the section before it.
    const next = ok(editSection(mixed, { heading: 'Next' }, '<p>N</p>')).storage;
    expect(next).toBe(mixed.slice(0, mixed.indexOf('<h2>Next</h2>')) + '<h2>Next</h2><p>N</p>' + mixed.slice(mixed.indexOf('<h2>Last</h2>')));
    expect(ok(appendToPage(mixed, '<p>z</p>', { heading: 'Ledger guide' })).storage).toBe(
      mixed.replace('<p>Hello.</p>', '<p>Hello.</p><p>z</p>'),
    );
    expect(ok(appendToPage(mixed, '<p>z</p>')).storage).toBe(mixed + '<p>z</p>');
  });

  it('carries headings inside macros and tables along with the section around them', () => {
    const out = ok(editSection(layout, { heading: 'Runbook' }, '<p>Short.</p>'));
    expect(out.storage).toContain('<h2>Runbook</h2><p>Short.</p><h2>Q&amp;A</h2>');
    expect(out.storage).not.toContain('Hidden steps');
    expect(out.storage).toContain('<th><h3>Team</h3></th>');
    // Escalation runs to Q&A: the info macro and the code macro after it are part of it.
    const esc = ok(editSection(layout, { heading: 'Escalation' }, '<p>Call.</p>'));
    expect(esc.storage).toContain('<h3>Escalation</h3><p>Call.</p><h2>Q&amp;A</h2>');
    expect(esc.storage).toContain('Hidden steps');
  });

  it('does not take headings inside tables or macros as sections', () => {
    for (const heading of ['Team', 'Hidden steps', 'Note on the ledger', 'not a heading']) {
      expect(editSection(layout, { heading }, '<p>x</p>')).toMatchObject({ status: 'no-match' });
    }
  });

  it('renames the heading as plain text, keeping its attributes', () => {
    const page = '<h2 style="color: red;">Old &amp; tired</h2><p>body</p>';
    const out = ok(editSection(page, { heading: 'Old & tired' }, '<p>body</p>', 'R&D <plan>'));
    expect(out.storage).toBe('<h2 style="color: red;">R&amp;D &lt;plan&gt;</h2><p>body</p>');
  });

  it('gives a self-closing heading a body when it is renamed', () => {
    expect(ok(editSection('<h2 /><p>a</p>', { sectionIndex: 0 }, '<p>b</p>', 'Title')).storage).toBe('<h2>Title</h2><p>b</p>');
  });

  it('answers no-match for an unknown heading or index, and lists the indexes of a repeated heading', () => {
    expect(editSection(runbook, { heading: 'Rollback' }, '<p/>')).toMatchObject({ status: 'no-match', message: expect.stringMatching(/get-page/) });
    expect(editSection(runbook, { sectionIndex: 6 }, '<p/>')).toMatchObject({ status: 'no-match' });
    const twice = '<h2>Notes</h2><p>a</p><h2>Plan</h2><p>b</p><h2>Notes</h2><p>c</p>';
    expect(editSection(twice, { heading: 'Notes' }, '<p/>')).toEqual({
      status: 'ambiguous',
      sectionIndexes: [0, 2],
      message: expect.stringMatching(/sectionIndex/),
    });
    expect(ok(editSection(twice, { sectionIndex: 2 }, '<p>z</p>')).storage).toBe(
      '<h2>Notes</h2><p>a</p><h2>Plan</h2><p>b</p><h2>Notes</h2><p>z</p>',
    );
  });

  it('answers no-match when the heading and the index name different sections', () => {
    expect(editSection(runbook, { heading: 'Triage', sectionIndex: 3 }, '<p/>')).toMatchObject({ status: 'no-match' });
    ok(editSection(runbook, { heading: 'Triage', sectionIndex: 2 }, '<p/>'));
  });

  it('matches a long heading by its full title or by the cut outline title', () => {
    const long = 'y'.repeat(130);
    const page = `<h2>${long}</h2><p>a</p>`;
    ok(editSection(page, { heading: long }, '<p>b</p>'));
    ok(editSection(page, { heading: 'y'.repeat(120) }, '<p>b</p>'));
  });

  it('refuses malformed new content and pages it cannot read, writing nothing', () => {
    expect(editSection(runbook, { heading: 'Triage' }, '<p>unclosed')).toMatchObject({
      status: 'invalid',
      message: expect.stringMatching(/storage/),
    });
    expect(editSection('<h2>A</h2><p>open', { heading: 'A' }, '<p/>')).toMatchObject({ status: 'unsupported' });
    expect(editSection(runbook, {}, '<p/>')).toMatchObject({ status: 'invalid' });
    expect(editSection(runbook, { heading: 'Triage' }, '<p/>', '   ')).toMatchObject({ status: 'invalid' });
  });
});

describe('appendToPage', () => {
  it('adds to the end of a plain page', () => {
    expect(ok(appendToPage(ordersApi, '<p>Added.</p>')).storage).toBe(ordersApi + '<p>Added.</p>');
  });

  it('adds to the end of the last layout cell of a page built from layouts', () => {
    const out = ok(appendToPage(layout, '<p>Added.</p>'));
    expect(out.storage).toBe(
      layout.replace(/<\/ac:layout-cell><\/ac:layout-section><\/ac:layout>\s*$/, '<p>Added.</p></ac:layout-cell></ac:layout-section></ac:layout>'),
    );
  });

  it('adds to the end of a named section, before the next heading of its level', () => {
    const out = ok(appendToPage(runbook, '<p>Added.</p>', { heading: 'Triage' }));
    expect(out.storage).toContain('<p>Added.</p><h2>Mitigation</h2>');
    expect(out.storage.replace('<p>Added.</p>', '')).toBe(runbook);
    expect(ok(appendToPage(nested, '<p>z</p>', { heading: 'A' })).storage).toContain('<p>a2</p><p>z</p><h2>B</h2>');
    expect(ok(appendToPage(layout, '<p>z</p>', { heading: 'Scope' })).storage).toContain(
      'Bank transfers live in the transfers service.</p><p>z</p></ac:layout-cell>',
    );
  });

  it('answers no-match and ambiguous like editSection', () => {
    expect(appendToPage(runbook, '<p/>', { heading: 'Nope' })).toMatchObject({ status: 'no-match' });
    const twice = '<h2>Notes</h2><p>a</p><h2>Notes</h2><p>c</p>';
    expect(appendToPage(twice, '<p/>', { heading: 'Notes' })).toMatchObject({ status: 'ambiguous', sectionIndexes: [0, 1] });
  });

  it('refuses empty or malformed content', () => {
    expect(appendToPage(runbook, '   ')).toMatchObject({ status: 'invalid' });
    expect(appendToPage(runbook, '<ul><li>x</ul>')).toMatchObject({ status: 'invalid' });
  });
});

describe('replaceText', () => {
  it('replaces text that occurs once and says how many it replaced', () => {
    const out = ok(replaceText(runbook, 'two percent', '2%', false));
    expect(out.replaced).toBe(1);
    expect(out.storage).toBe(runbook.replace('two percent', '2%'));
  });

  it('never touches tag names, attributes, macro parameters, CDATA or comments', () => {
    const page =
      '<p class="ledger" data-x="ledger">ledger</p><!-- ledger --><ac:structured-macro ac:name="ledger"><ac:parameter ac:name="title">ledger</ac:parameter><ac:plain-text-body><![CDATA[ledger]]></ac:plain-text-body></ac:structured-macro><ledger />';
    const out = ok(replaceText(page, 'ledger', 'books', false));
    expect(out.replaced).toBe(1);
    expect(out.storage).toBe(page.replace('>ledger</p>', '>books</p>'));
  });

  it('on a real layout page, counts only content text and replaces all of it with all: true', () => {
    expect(replaceText(layout, 'Runbook', 'Playbook', false)).toMatchObject({ replaced: 1 });
    const many = replaceText(layout, 'ledger', 'books', false);
    expect(many).toEqual({ status: 'ambiguous', count: 7, message: expect.stringMatching(/all: true/) });
    const out = ok(replaceText(layout, 'ledger', 'books', true));
    expect(out.replaced).toBe(7);
    expect(out.storage).toContain('<ac:parameter ac:name="title">Runbook details for the ledger</ac:parameter>');
    expect(out.storage).toContain('# Runbook: restart the ledger consumer');
    expect(out.storage).toContain('deploy restart ledger-consumer');
    expect(out.storage).toContain('Page the books on-call.');
  });

  it('leaves ADF attributes alone, which the scorer still counts as text', () => {
    const page =
      '<ac:adf-extension><ac:adf-node type="panel"><ac:adf-attribute key="panel-type">warning</ac:adf-attribute>' +
      '<ac:adf-content><p>Read the warning first.</p></ac:adf-content></ac:adf-node></ac:adf-extension>';
    const out = ok(replaceText(page, 'warning', 'caution', false));
    expect(out.replaced).toBe(1);
    expect(out.storage).toBe(page.replace('the warning', 'the caution'));
    expect(analyzeStorage(page).stats.textChars).toBe('warning'.length + 'Readthewarningfirst.'.length);
  });

  it('matches text written with entities and escapes the replacement', () => {
    expect(ok(replaceText(layout, 'Q&A', 'Questions & <answers>', false)).storage).toContain(
      '<h2>Questions &amp; &lt;answers&gt;</h2>',
    );
    expect(ok(replaceText(layout, 'ledger team', 'ledger group', false)).storage).toContain('The ledger group answers');
  });

  it('allows an empty replacement', () => {
    expect(ok(replaceText('<p>keep this, drop this</p>', ', drop this', '', false)).storage).toBe('<p>keep this</p>');
  });

  it('answers no-match, and says so when the text is split by formatting', () => {
    expect(replaceText(runbook, 'no such words', 'x', false)).toMatchObject({ status: 'no-match' });
    const split = replaceText('<p>hello <strong>world</strong></p>', 'hello world', 'x', false);
    expect(split).toMatchObject({ status: 'no-match', message: expect.stringMatching(/formatting/) });
  });

  it('refuses a find shorter than 3 characters and pages it cannot read', () => {
    expect(replaceText(runbook, 'ab', 'x', false)).toMatchObject({ status: 'invalid' });
    expect(replaceText(runbook, '  a ', 'x', false)).toMatchObject({ status: 'invalid' });
    expect(replaceText('<p>open text', 'open', 'x', false)).toMatchObject({ status: 'unsupported' });
  });
});

describe('editSection: macros the new body does not keep (C8)', () => {
  const m = (name: string, body = '<p>x</p>') =>
    `<ac:structured-macro ac:name="${name}"><ac:rich-text-body>${body}</ac:rich-text-body></ac:structured-macro>`;
  const page = `<h2>A</h2><p>a</p>${m('expand')}${m('info')}${m('toc', '')}<h2>B</h2>${m('expand')}`;

  it('names the macros of the replaced range that the new body drops, in order, decorative ones left out', () => {
    const out = editSection(page, { heading: 'A' }, `<p>new</p>${m('info', '<p>kept</p>')}`);
    expect(out).toMatchObject({ droppedMacros: ['expand'] });
  });

  it('counts each one: two expands with one kept drops one', () => {
    const two = `<h2>A</h2>${m('expand')}${m('expand')}`;
    expect(editSection(two, { heading: 'A' }, m('expand'))).toMatchObject({ droppedMacros: ['expand'] });
  });

  it('drops nothing when the new body keeps them, nested ones too', () => {
    const nested = `<h2>A</h2>${m('expand', m('code'))}`;
    const out = editSection(nested, { heading: 'A' }, m('expand', m('code')));
    expect(out).not.toHaveProperty('droppedMacros');
  });
});

describe('editSection: an emptied body macro counts as dropped (C8, fix round 1)', () => {
  const m = (name: string, body = '<p>x</p>') =>
    `<ac:structured-macro ac:name="${name}"><ac:rich-text-body>${body}</ac:rich-text-body></ac:structured-macro>`;

  it('drops a filled expand replaced by an empty one', () => {
    expect(editSection(`<h2>A</h2>${m('expand')}`, { heading: 'A' }, m('expand', '<p />'))).toMatchObject({
      droppedMacros: ['expand'],
    });
  });

  it('keeps an empty expand that stays empty, and a filled one whose text changed', () => {
    expect(editSection(`<h2>A</h2>${m('expand', '<p />')}`, { heading: 'A' }, m('expand', '<p />'))).not.toHaveProperty('droppedMacros');
    expect(editSection(`<h2>A</h2>${m('expand')}`, { heading: 'A' }, m('expand', '<p>new text</p>'))).not.toHaveProperty('droppedMacros');
  });

  it('counts a code block emptied of its CDATA as dropped', () => {
    const code = (body: string) => `<ac:structured-macro ac:name="code"><ac:plain-text-body><![CDATA[${body}]]></ac:plain-text-body></ac:structured-macro>`;
    expect(editSection(`<h2>A</h2>${code('make')}`, { heading: 'A' }, code(''))).toMatchObject({ droppedMacros: ['code'] });
  });
});
