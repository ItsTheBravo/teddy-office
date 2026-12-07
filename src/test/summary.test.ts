import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildSummary, dueSummary, isOwnSummary, markdownToHtml, parseSummaryTimes, SUMMARY_PREFIX, SummaryInput, withoutPaths } from '../core/summary';

// Tuesday 10 November 2026.
const at = (hh: number, mm = 0) => new Date(2026, 10, 10, hh, mm);

const EMPTY: SummaryInput = { slot: '13:00', time: '13:00', sinceLabel: '09:30', plan: null, decisions: [], waiting: [], alerts: [], drafts: [], results: [], routine: null, post: null };

describe('Summary times', () => {
  it('reads HH:MM times, sorted without repeats, and falls back to the default', () => {
    assert.deepEqual(parseSummaryTimes(['16:30', '9:30', '13:00', '9:30', 'noon', 7]), ['09:30', '13:00', '16:30']);
    assert.deepEqual(parseSummaryTimes(['25:00', '08:05']), ['08:05']);
    assert.deepEqual(parseSummaryTimes([]), ['09:30', '13:00', '16:30']);
    assert.deepEqual(parseSummaryTimes(undefined), ['09:30', '13:00', '16:30']);
  });

  it('sends the latest time that has passed, once, within three hours of it', () => {
    const times = ['09:30', '13:00', '16:30'];
    assert.equal(dueSummary(times, [], at(9, 29)), null, 'before the first time');
    assert.equal(dueSummary(times, [], at(9, 30)), '09:30');
    assert.equal(dueSummary(times, ['09:30'], at(10)), null, 'already sent');
    assert.equal(dueSummary(times, [], at(14)), '13:00', 'the office opened late: the latest time covers the earlier ones');
    assert.equal(dueSummary(times, ['09:30', '13:00'], at(16, 45)), '16:30');
    assert.equal(dueSummary(times, [], at(19, 30)), '16:30', 'three hours after: still sent');
    assert.equal(dueSummary(times, [], at(20)), null, 'later than that: not sent in the evening');
  });
});

describe("The office's own summary in the post", () => {
  const me = { name: 'the owner', address: 'owner@example.com' };
  const subject = `${SUMMARY_PREFIX}, 13:00: 1 needs you, 2 done`;

  it('is the summary subject, from someone to themselves and nobody else', () => {
    assert.ok(isOwnSummary({ subject, from: me, to: [me], cc: [] }));
    assert.ok(isOwnSummary({ subject, from: { name: me.name, address: '' }, to: [{ name: me.name, address: 'the owner@example.com' }] }), 'by name when the sender has no address');
    assert.ok(!isOwnSummary({ subject: `RE: ${subject}`, from: me, to: [me] }));
    assert.ok(!isOwnSummary({ subject, from: { name: 'Ada Brook', address: 'ada@example.com' }, to: [me] }), 'someone else using the words');
    assert.ok(!isOwnSummary({ subject, from: me, to: [me, { name: 'Kai', address: 'kai@example.com' }] }));
    assert.ok(!isOwnSummary({ subject, from: me, to: [me], cc: [{ name: 'Kai', address: 'kai@example.com' }] }));
  });
});

describe('The summary email', () => {
  it('leaves out lines with file locations, and links', () => {
    const text = [
      'Built the P11 decks.',
      'Saved to C:\\Users\\you\\OneDrive\\Client\\P11.pptx',
      'See \\\\server\\share\\x',
      'Details: [the deck](https://example.com/x) and https://sharepoint.com/sites/x?y=1 here',
      'In Documents\\Client\\Scorecards\\ too',
    ].join('\n');
    assert.equal(withoutPaths(text), 'Built the P11 decks.\nDetails: the deck and  here');
  });

  it("turns the bears' Markdown into plain email HTML, escaped", () => {
    assert.equal(
      markdownToHtml('## Findings\n- **57** of 91 stores <visited>\n- EposFeed `not updated`\n\n1. Check photos\n2) Send\nThanks'),
      '<p style="margin:8px 0 2px"><b>Findings</b></p>' +
        '<ul style="margin:2px 0 6px 20px;padding:0"><li style="margin:1px 0"><b>57</b> of 91 stores &lt;visited&gt;</li><li style="margin:1px 0">EposFeed not updated</li></ul>' +
        '<ol style="margin:2px 0 6px 20px;padding:0"><li style="margin:1px 0">Check photos</li><li style="margin:1px 0">Send</li></ol>' +
        '<p style="margin:2px 0 6px">Thanks</p>',
    );
  });

  it('says what needs you, the drafts to check, what was done, the routine work and the post, in that order', () => {
    const s = buildSummary({
      ...EMPTY,
      decisions: [{ bear: 'Bearistotle', text: 'Re-run the Client scorecards build' }],
      waiting: [{ bear: 'Barnaby', text: 'Banneri DAX measure', note: 'Which week should it start from?' }],
      drafts: [{ bear: 'Bearistotle', text: 'Impulse and Grocery P11 Scorecards (2 attached)' }],
      results: [
        {
          bear: 'Furlock Holmes',
          title: 'ImageVendor data check',
          text: '## What I found\n- 57 of 91 Bannern stores visited\n- Saved at C:\\Users\\you\\imagevendor.xlsx',
          at: '2026-11-10T11:00:00.000Z',
          council: 'The council: ship',
        },
      ],
      routine: { late: [{ name: 'Rep Brief weekly build', word: 'Overdue (due Mon 9 Nov 17:00)' }], dueToday: [{ name: 'Impulse + Grocery Scorecards to Client', word: 'Due 14:00' }], doneCount: 6 },
      post: { emails: 12, handedOut: 4, planner: 2, drafts: 1, briefing: 3 },
    });
    assert.equal(s.subject, 'Teddy Office summary, 13:00: 2 need you, 1 draft to check, 1 done');
    assert.equal(s.empty, false);
    for (const part of [
      'Since 09:30.',
      'Re-run the Client scorecards build',
      'Which week should it start from?',
      'Impulse and Grocery P11 Scorecards (2 attached)',
      'Furlock Holmes: ImageVendor data check',
      'The council: ship',
      '57 of 91 Bannern stores visited',
      'Overdue (due Mon 9 Nov 17:00)',
      '6 pieces done or fine so far.',
      'Pito sorted 12 emails: 4 handed to the bears, 2 put on your Planner, 1 reply drafted, 3 noted for your briefing.',
    ]) {
      assert.ok(s.html.includes(part), part);
    }
    assert.ok(!s.html.includes('imagevendor.xlsx'), 'no file locations');
    const order = ['>Needs you<', '>Drafts in your Outlook to check and send<', '>Done<', '>Routine work today<', '>Your email<'].map((h) => s.html.indexOf(h));
    assert.ok(order.every((i, k) => i > 0 && (k === 0 || i > order[k - 1])), String(order));
  });

  it("is empty when there's nothing to tell; routine work alone isn't news", () => {
    assert.equal(buildSummary(EMPTY).empty, true);
    assert.equal(buildSummary({ ...EMPTY, slot: '09:30', time: '12:14' }).subject, 'Teddy Office summary, 12:14: 0 need you, 0 done', 'a late one says when it went');
    assert.equal(buildSummary({ ...EMPTY, routine: { late: [], dueToday: [], doneCount: 3 } }).empty, true);
    assert.equal(buildSummary({ ...EMPTY, post: { emails: 3, handedOut: 0, planner: 0, drafts: 0, briefing: 0 } }).empty, false);
    assert.ok(buildSummary({ ...EMPTY, sinceLabel: null, post: { emails: 1, handedOut: 0, planner: 0, drafts: 0, briefing: 0 } }).html.includes('Today so far.'));
  });

  it('gives the newest 12 results in full, newest first, and the earlier ones by title, and cuts long ones short', () => {
    const long = Array.from({ length: 80 }, (_, i) => `Line ${i + 1} of the findings, with enough words to fill it out.`).join('\n');
    const results = Array.from({ length: 14 }, (_, i) => ({ bear: 'Barnaby', title: `Task ${i + 1}`, text: i === 13 ? long : 'Done.', at: `2026-11-10T10:${String(i).padStart(2, '0')}:00.000Z` }));
    const s = buildSummary({ ...EMPTY, results });
    assert.equal(s.subject, 'Teddy Office summary, 13:00: 0 need you, 14 done');
    assert.ok(s.html.indexOf('Barnaby: Task 14<') < s.html.indexOf('Barnaby: Task 13<'), 'newest first');
    assert.ok(s.html.includes('Also done, earlier: Barnaby: Task 2; Barnaby: Task 1.'));
    assert.ok(s.html.includes("The rest is in the office's in-tray."));
    assert.ok(s.html.includes('Line 1 of the findings') && !s.html.includes('Line 80 of'));
  });
});
