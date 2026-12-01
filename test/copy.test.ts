import { describe, expect, it } from 'vitest';
import {
  AGENT_HELD_TEXT,
  agentReasonText,
  autoRestoredTail,
  COMMENT_OPTIONS,
  decidedBy,
  keepLabel,
  PROPOSAL_HEADING,
  PROPOSAL_STALE_TEXT,
  PROPOSAL_STATUS_LABELS,
  proposalKeepsText,
  proposalOutcomeText,
  proposalPreviewCopy,
  PREVIEW_HEADING,
  PREVIEW_LINES,
  COMMENTS_HELP,
  removedSectionsText,
  restoredAsText,
  SENSITIVITY_HELP,
  SENSITIVITY_OPTIONS,
  settingsSourceText,
  ELSEWHERE_TEXT,
  STUB_TEXT,
  when,
} from '../src/ui/copy';
import { COMMENTS_SETTINGS } from '../src/store/incidents';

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
      ', 16 min ago, removed 100% of text, 1 table, 1 heading. Edit Guard put back version 12. The edit is still in the page history.',
    );
    expect(tail).not.toMatch(/\d+ \d+/);
  });

  it('names the version the restore created, so history readers can match it (B4)', () => {
    const tail = autoRestoredTail({ prevVersion: 12, restoredVersion: 14, at: new Date(NOW).toISOString(), report }, NOW);
    expect(tail).toBe(', just now, removed 100% of text, 1 table, 1 heading. Edit Guard put back version 12 as version 14. The edit is still in the page history.');
  });
});

describe('restoredAsText (B4)', () => {
  it('names both versions, or nothing when the new one is unknown', () => {
    expect(restoredAsText({ prevVersion: 12, restoredVersion: 15 })).toBe('Put back version 12 as version 15.');
    expect(restoredAsText({ prevVersion: 12 })).toBe('');
  });
});

describe('decidedBy (B1)', () => {
  it('names the decision a person made, and nothing for the rest', () => {
    expect(decidedBy('restored')).toBe('Restored by');
    expect(decidedBy('kept')).toBe('Kept by');
    expect(decidedBy('dismissed')).toBe('Dismissed by');
    for (const s of ['open', 'changed-since', 'auto-restored'] as const) expect(decidedBy(s)).toBeUndefined();
  });
});

describe('removedSectionsText (B1)', () => {
  it('lists the removed section titles, or nothing', () => {
    expect(removedSectionsText(['Mitigation', 'Escalation'])).toBe('Removed sections: Mitigation, Escalation');
    expect(removedSectionsText([])).toBe('');
    expect(removedSectionsText(undefined)).toBe('');
  });
});

describe('agentReasonText (B2)', () => {
  it('frames the reason as the agent claim it is', () => {
    expect(agentReasonText('Retiring the old runbook')).toBe('The agent gave this reason (not checked): Retiring the old runbook');
  });
});

describe('when', () => {
  it('reads as relative time within a day', () => {
    expect(when(new Date(NOW - 30_000).toISOString(), NOW)).toBe('just now');
    expect(when(new Date(NOW - 3 * 3_600_000).toISOString(), NOW)).toBe('3 h ago');
    expect(when('not a date', NOW)).toBe('');
  });
});

describe('settings copy (N2, N4)', () => {
  const all = () => [...COMMENT_OPTIONS, ...SENSITIVITY_OPTIONS].map((o) => o.label);

  it('offers exactly the three comments settings, the default first', () => {
    expect(COMMENT_OPTIONS.map((o) => o.value)).toEqual([...COMMENTS_SETTINGS]);
    expect(COMMENT_OPTIONS[0].value).toBe('auto-restores');
  });

  it('states the sensitivity thresholds the scorer uses', () => {
    const [normal, strict] = SENSITIVITY_OPTIONS.map((o) => o.label);
    expect(normal).toMatch(/half of the text/);
    expect(normal).toMatch(/2 sections with a quarter of the text/);
    expect(strict).toMatch(/30% of the text/);
    expect(strict).toMatch(/1 section with 15% of the text/);
  });

  it('uses plain words: no em dashes or exclamation marks', () => {
    for (const label of all()) expect(label).not.toMatch(/[\u2014!]/);
  });
});

describe('round 2 copy (C1, C3)', () => {
  it("labels Keep for an agent's change as Keep the agent's change", () => {
    expect(keepLabel({ agentReason: 'Archiving' })).toBe("Keep the agent's change");
    expect(keepLabel({ agentReason: '' })).toBe("Keep the agent's change");
    expect(keepLabel({})).toBe('Keep the edit instead');
  });

  it('says what an agent change held for review means', () => {
    expect(AGENT_HELD_TEXT).toBe(
      "An AI agent made this change through Edit Guard and marked it as intended. A person decides: keep the agent's change, or leave the page as it is.",
    );
  });

  it('names a short note in place of the page', () => {
    expect(STUB_TEXT).toBe('The page was replaced by a short note.');
  });
});

describe('fix round 1 copy', () => {
  it('names a page replaced by content shown from elsewhere', () => {
    expect(ELSEWHERE_TEXT).toBe('The page was replaced by a macro that shows content from elsewhere.');
  });
});

describe('settingsSourceText (D1)', () => {
  it('says where a space\'s settings come from, and what the built-in default does', () => {
    expect(settingsSourceText('space')).toBe('This space has its own settings.');
    expect(settingsSourceText('site')).toBe('This space uses the site default, set by a Confluence admin.');
    expect(settingsSourceText('default')).toBe(
      "This space uses the site default. No Confluence admin has changed it, so it is Edit Guard's built-in one: flag only, no automatic restore.",
    );
  });
});

describe('proposal copy (P2)', () => {
  it('names the sections the proposed change would leave, at most 10, and how many more', () => {
    expect(proposalKeepsText(['Summary', 'Links'], 2)).toBe('It would leave these sections: Summary, Links');
    expect(proposalKeepsText(['A', 'B'], 12)).toBe('It would leave these sections: A, B, and 10 more');
    expect(proposalKeepsText([], 0)).toBe('It would leave no sections.');
    expect(proposalKeepsText(undefined, undefined)).toBe('');
  });

  it('labels every status in plain words', () => {
    expect(PROPOSAL_STATUS_LABELS).toEqual({
      proposed: 'Waiting for a person',
      approved: 'Approved',
      declined: 'Declined',
      stale: 'Page changed',
      expired: 'Expired',
    });
  });

  it('says how a proposal ended', () => {
    expect(proposalOutcomeText({ status: 'approved', appliedVersion: 7 })).toBe('Approved by');
    expect(proposalOutcomeText({ status: 'declined' })).toBe('Declined by');
    expect(proposalOutcomeText({ status: 'stale' })).toBe('Could not be applied: the page changed after the agent proposed it.');
    expect(proposalOutcomeText({ status: 'expired' })).toBe('Expired: nobody decided within 7 days.');
    expect(proposalOutcomeText({ status: 'proposed' })).toBe('');
  });

  it('uses plain words', () => {
    for (const text of [PROPOSAL_HEADING, PROPOSAL_STALE_TEXT, ...Object.values(PROPOSAL_STATUS_LABELS)]) {
      expect(text).not.toMatch(/[—!]/);
    }
    expect(PROPOSAL_HEADING).toBe('An AI agent proposes a change');
  });
});

describe('proposalPreviewCopy: what the page would say (F1)', () => {
  it('has the heading the card shows', () => {
    expect(PREVIEW_HEADING).toBe('What the page would say');
  });

  it('gives the preview line by line, with how much is not shown when it was cut', () => {
    expect(proposalPreviewCopy({ text: 'Title\nBody', total: 10, embeds: 0 })).toEqual({ lines: ['Title', 'Body'], more: '' });
    expect(proposalPreviewCopy({ text: 'a'.repeat(1500), total: 4200, embeds: 0 })).toEqual({
      lines: ['a'.repeat(1500)],
      more: 'and 2,700 more characters',
    });
    expect(proposalPreviewCopy({ text: 'abc', total: 4, embeds: 0 })).toEqual({ lines: ['abc'], more: 'and 1 more character' });
  });

  it('says an empty page would be empty', () => {
    expect(proposalPreviewCopy({ text: '', total: 0, embeds: 0 })).toEqual({ message: 'The page would be empty.' });
  });

  it('does not call a page empty when it would keep images or macros', () => {
    expect(proposalPreviewCopy({ text: '', total: 0, embeds: 2 })).toEqual({
      message: 'The page would have no text, only images or macros.',
    });
  });

  it('formats a large count with thousands separators', () => {
    expect(proposalPreviewCopy({ text: 'x', total: 1_234_568, embeds: 0 })).toEqual({ lines: ['x'], more: 'and 1,234,567 more characters' });
  });

  it(`shows at most ${60} lines and counts the rest, line breaks included, as not shown (fix round 1)`, () => {
    expect(PREVIEW_LINES).toBe(60);
    const all = Array.from({ length: 100 }, (_, k) => `L${k}`);
    const text = all.join('\n');
    const shown = all.slice(0, 60);
    const out = proposalPreviewCopy({ text, total: text.length + 500, embeds: 0 });
    expect(out).toEqual({ lines: shown, more: `and ${(text.length + 500 - shown.join('\n').length).toLocaleString('en-US')} more characters` });
    // Not cut in storage, cut only by the line cap.
    const uncut = proposalPreviewCopy({ text, total: text.length, embeds: 0 });
    expect('lines' in uncut && uncut.more).toBe(`and ${text.length - shown.join('\n').length} more characters`);
  });

  it('exactly 60 lines, not cut, show in full', () => {
    const text = Array.from({ length: 60 }, (_, k) => `L${k}`).join('\n');
    expect(proposalPreviewCopy({ text, total: text.length, embeds: 0 })).toEqual({ lines: text.split('\n'), more: '' });
  });

  it('says so for a proposal stored before previews existed', () => {
    expect(proposalPreviewCopy(undefined)).toEqual({ message: 'A preview is not available for this proposal.' });
  });
});

describe('COMMENTS_HELP: the page comments setting (fix round 1)', () => {
  it('names every comment posted whatever the setting, short of Never, the wipe left in place included', () => {
    expect(COMMENTS_HELP).toBe(
      'The comment mentions the person who made the edit, so Confluence tells them, and says what was removed in ' +
        "counts only, never the text. An AI agent's change, a page replaced by a short note or by content from " +
        'elsewhere, and a wiped page Edit Guard did not put back (automatic restore off, the restore limit reached, ' +
        'or the page edited again first) always get a comment unless this is Never.',
    );
    expect(COMMENTS_HELP).not.toMatch(/[\u2014!]/);
  });
});

describe('round 4 sensitivity copy (S1, S2)', () => {
  it('states that normal also flags one section with 35% of the text', () => {
    const [normal, strict] = SENSITIVITY_OPTIONS.map((o) => o.label);
    expect(normal).toBe(
      'Normal: flag an edit that removes half of the text, 1 section with 35% of the text, 2 sections with a ' +
        'quarter of the text, or 3 headings, tables, images or macros (2 links count as one)',
    );
    expect(strict).toMatch(/1 section with 15% of the text/);
  });

  it('says a heading that keeps its text is not removed, and that same-size rewrites pass', () => {
    expect(SENSITIVITY_HELP).toMatch(/every table, or every image of a page that had 2 or more, or a code block/);
    expect(SENSITIVITY_HELP).toMatch(/turning one into a list, is not flagged/);
    expect(SENSITIVITY_HELP).toMatch(
      /A heading counts as removed when the page has fewer headings and its title, or the text under it, is gone, so renaming a heading or turning it into bold text is not flagged\./,
    );
    expect(SENSITIVITY_HELP).toMatch(/Replacing text with the same amount of other text is not flagged at either level\./);
    expect(SENSITIVITY_HELP).not.toMatch(/[\u2014!]/);
  });
});
