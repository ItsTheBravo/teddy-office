import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  addImprovement,
  addMark,
  applyStatuses,
  BAU_RETRY_MS,
  BauPiece,
  BauRegister,
  CheckAnswer,
  checkRequests,
  checksText,
  dueText,
  emptyBauState,
  evaluate,
  expand,
  improvementCandidates,
  improvementsThisWeek,
  isoWeek,
  matchDiscovery,
  mayStart,
  morningBrief,
  morningNeedsYou,
  parseBauState,
  parseRegister,
  periodOf,
  pieceTokens,
  PieceStatus,
  removeMarks,
  weekKey,
} from '../core/bau';

// November 2026: Sunday the 1st, Monday the 2nd.
const at = (day: number, hh = 9, mm = 0, month = 10) => new Date(2026, month, day, hh, mm);

function register(pieces: unknown[]): BauRegister {
  const { register: r, problems } = parseRegister({ version: 1, pieces });
  assert.deepEqual(problems, []);
  return r;
}

const SCORECARDS = {
  id: 'BAU-011',
  name: 'Impulse + Grocery Scorecards to Client',
  client: 'Client',
  area: 'Client weekly',
  kind: 'work',
  cadence: 'weekly',
  due: { weekday: 2, time: '14:00' },
  checks: [{ id: 'sent', kind: 'sent', role: 'done', pattern: 'Impulse \\+ Grocery Scorecards' }],
  draft: { likeLast: 'Impulse \\+ Grocery Scorecards', subject: 'Impulse + Grocery Scorecards Week {lastWeek}', body: 'Hi all', attach: [{ folder: 'C:\\W\\W{lastWeek}', pattern: 'Grocery_W{lastWeek}.pdf' }] },
};
const BUILD = { id: 'BAU-010', name: 'Scorecard build', cadence: 'weekly', due: { weekday: 1, time: '07:30', graceMinutes: 180 }, checks: [{ kind: 'task', task: '\\Client scorecards build' }], rerun: '\\Client scorecards build', automation: 'automatic' };
const REFRESH = { id: 'BAU-003', name: 'Quarterly KPIs refresh', kind: 'refresh', cadence: 'daily', due: { time: '07:45' }, checks: [{ id: 'failed', kind: 'received', role: 'problem', pattern: 'Quarterly_KPIs.*failed' }] };
const KPI = { id: 'BAU-040', name: 'Rep KPI reports', cadence: 'monthly', due: { workingDay: 4, time: '17:00' }, checks: [{ kind: 'sent', pattern: 'Monthly KPI Report', minCount: 15 }] };
const MANUAL = { id: 'BAU-043', name: 'EPOS Suite', cadence: 'monthly', due: { workingDay: 23, time: '17:00' }, checks: [] };
const GROCERY_REVIEW = { id: 'BAU-086', name: 'Grocery review', kind: 'meeting', cadence: 'monthly', due: { weekday: 3, weekOfMonth: 2, time: '14:30' } };

describe('The BAU register', () => {
  it('reads pieces and says what it left out', () => {
    const { register: r, problems } = parseRegister({
      pieces: [
        SCORECARDS,
        { id: 'BAU-1', name: 'bad id', cadence: 'weekly' },
        { id: 'BAU-020', name: 'bad cadence', cadence: 'hourly' },
        { id: 'BAU-021', name: 'bad regex', cadence: 'weekly', checks: [{ kind: 'sent', pattern: '(' }] },
        { id: 'BAU-022', name: 'bad due', cadence: 'weekly', due: { time: '25:00' } },
        { ...SCORECARDS, name: 'duplicate' },
      ],
    });
    assert.deepEqual(r.pieces.map((p) => p.id), ['BAU-011', 'BAU-021', 'BAU-022']);
    assert.equal(r.pieces[1].checks.length, 0, 'the broken check is dropped, the piece kept');
    assert.equal(r.pieces[2].due, null);
    assert.equal(problems.length, 5);
    const p = r.pieces[0];
    assert.equal(p.kind, 'work');
    assert.equal(p.automation, 'manual');
    assert.equal(p.owner, 'you');
    assert.equal(p.draft?.attach.length, 1);
  });

  it('keeps state through a save and load', () => {
    const s = addMark(emptyBauState(), 'BAU-043', { period: '2026-11', status: 'done', note: 'pushed', by: 'Bearistotle', at: 'x' });
    const back = parseBauState(JSON.parse(JSON.stringify(s)));
    assert.equal(back.marks['BAU-043'][0].note, 'pushed');
    assert.deepEqual(parseBauState('rubbish'), emptyBauState());
  });

  it('a mark made by mistake can be taken back for its period; other periods keep theirs', () => {
    let s = addMark(emptyBauState(), 'BAU-043', { period: '2026-10', status: 'done', note: '', by: 'the owner', at: 'x' });
    s = addMark(s, 'BAU-043', { period: '2026-11', status: 'skipped', note: '', by: 'the owner', at: 'y' });
    const back = removeMarks(s, 'BAU-043', '2026-11');
    assert.deepEqual(back.marks['BAU-043'].map((m) => m.period), ['2026-10']);
    assert.ok(!('BAU-043' in removeMarks(back, 'BAU-043', '2026-10').marks), 'no marks left: the piece drops out');
    assert.equal(removeMarks(s, 'BAU-999', '2026-11').marks['BAU-043'].length, 2, 'another piece is untouched');
  });
});

describe('BAU periods', () => {
  it('daily pieces are off at the weekend', () => {
    const p = periodOf({ cadence: 'daily', due: { time: '07:00' }, anchor: null }, at(7, 10));
    assert.equal(p.off, true);
    assert.equal(p.dueAt, null);
    const weekday = periodOf({ cadence: 'daily', due: { time: '07:00' }, anchor: null }, at(9, 10));
    assert.equal(weekday.key, '2026-11-09');
    assert.deepEqual(weekday.dueAt, at(9, 7, 0));
  });

  it('weekly pieces run Monday to Sunday, keyed by ISO week', () => {
    const p = periodOf({ cadence: 'weekly', due: { weekday: 2, time: '14:00' }, anchor: null }, at(7, 10));
    assert.equal(p.key, '2026-W45');
    assert.deepEqual(p.start, at(2, 0));
    assert.deepEqual(p.dueAt, at(3, 14, 0));
    assert.deepEqual(isoWeek(at(2)), { year: 2026, week: 45 });
    assert.equal(weekKey(new Date(2027, 0, 1)), '2026-W53');
  });

  it('fortnightly and four-weekly pieces follow their anchor, across the clocks going back', () => {
    const piece = { cadence: 'fortnightly' as const, due: { weekday: 1, time: '17:00' }, anchor: '2026-10-12' };
    assert.deepEqual(periodOf(piece, at(7, 10)).start, at(26, 0, 0, 9), 'the fortnight that started 26 Oct');
    assert.deepEqual(periodOf(piece, at(10, 10)).start, at(9, 0));
    const four = { cadence: 'four-weekly' as const, due: { weekday: 1, time: '10:00' }, anchor: '2026-10-05' };
    assert.deepEqual(periodOf(four, at(3)).start, at(2, 0));
    assert.deepEqual(periodOf(four, new Date(2026, 9, 20)).start, new Date(2026, 9, 5));
  });

  it('monthly pieces: a working day, a day of the month, or the nth weekday', () => {
    assert.deepEqual(periodOf({ cadence: 'monthly', due: { workingDay: 4, time: '17:00' }, anchor: null }, at(7)).dueAt, at(5, 17, 0));
    assert.deepEqual(periodOf({ cadence: 'monthly', due: { workingDay: 23, time: '17:00' }, anchor: null }, at(7)).dueAt, at(30, 17, 0), 'past the end: the last working day');
    assert.deepEqual(periodOf({ cadence: 'monthly', due: { day: 31, time: '09:00' }, anchor: null }, at(7)).dueAt, at(30, 9, 0));
    assert.deepEqual(periodOf({ cadence: 'monthly', due: { weekday: 3, weekOfMonth: 2, time: '14:30' }, anchor: null }, at(7)).dueAt, at(11, 14, 30), 'the second Wednesday');
    assert.deepEqual(periodOf({ cadence: 'monthly', due: { weekday: 1, weekOfMonth: 5, time: '09:00' }, anchor: null }, at(7)).dueAt, at(30, 9, 0), 'the last Monday');
    assert.equal(periodOf({ cadence: 'monthly', due: null, anchor: null }, at(7)).key, '2026-11');
  });

  it('quarterly pieces', () => {
    const p = periodOf({ cadence: 'quarterly', due: { monthOfQuarter: 2, day: 15, time: '12:00' }, anchor: null }, at(7));
    assert.equal(p.key, '2026-Q4');
    assert.deepEqual(p.dueAt, at(15, 12, 0));
  });

  it('fills in the date words in templates', () => {
    assert.equal(expand('Week {lastWeek} ({week2}) {month}/{lastMonth} {lastMonthShort} {year} {nope}', at(3)), 'Week 44 (45) November/October Oct 2026 {nope}');
  });

  it('numbers four-weekly periods from the anchor, and starts again after the last one', () => {
    const PERIODS = {
      id: 'BAU-016',
      name: 'Impulse + Grocery period scorecards to Client',
      cadence: 'four-weekly',
      anchor: '2026-11-09',
      numbering: { first: 11, of: 13 },
      due: { weekday: 2, time: '14:00' },
      checks: [{ id: 'decks', kind: 'file', role: 'done', folder: 'C:\\Periods\\Period {number}', pattern: 'Client-*-P{number}.pdf' }],
    };
    const piece = register([PERIODS]).pieces[0];
    assert.deepEqual(piece.numbering, { first: 11, of: 13 });
    const n = (d: Date) => pieceTokens(piece, d).number;
    assert.equal(n(at(10)), '11', 'Tue 10 Nov: the block that starts on the anchor');
    assert.equal(n(at(6, 9, 0, 11)), '11', 'Sun 6 Dec: still the same block');
    assert.equal(n(at(7, 9, 0, 11)), '12', 'Mon 7 Dec: the next one');
    assert.equal(n(new Date(2027, 0, 4, 9)), '13');
    assert.equal(n(new Date(2027, 1, 1, 9)), '1', 'after 13, 1 again');
    assert.equal(n(at(1)), '10', 'before the anchor, counting back (across the clocks going back)');
    assert.equal(pieceTokens(piece, at(10)).number2, '11');
    assert.equal(expand('P{number}, week {lastWeek}', at(10), pieceTokens(piece, at(10))), 'P11, week 45');
    const ask = checkRequests(register([PERIODS]), at(10)).find((a) => a.id === 'BAU-016:decks');
    assert.equal(ask?.folder, 'C:\\Periods\\Period 11');
    assert.equal(ask?.pattern, 'Client-*-P11.pdf');
  });

  it('leaves {number} alone without numbering, and says what is wrong with numbering it can\'t use', () => {
    const plain = register([SCORECARDS]).pieces[0];
    assert.deepEqual(pieceTokens(plain, at(10)), {});
    assert.equal(expand('P{number}', at(10), pieceTokens(plain, at(10))), 'P{number}');
    const { register: r, problems } = parseRegister({
      pieces: [
        { id: 'BAU-090', cadence: 'four-weekly', anchor: '2026-11-09', numbering: { first: 14, of: 13 } },
        { id: 'BAU-091', cadence: 'monthly', numbering: { first: 1, of: 12 } },
        { id: 'BAU-092', cadence: 'four-weekly', numbering: { first: 1, of: 13 } },
      ],
    });
    assert.deepEqual(
      r.pieces.map((p) => p.numbering),
      [null, null, null],
    );
    assert.equal(problems.length, 3);
    assert.match(problems[0], /^BAU-090: numbering needs whole numbers/);
    assert.match(problems[1], /^BAU-091: numbering needs a weekly, fortnightly or four-weekly cadence and an anchor/);
    assert.match(problems[2], /^BAU-092: numbering needs a weekly, fortnightly or four-weekly cadence and an anchor/);
  });

  it('reads due times aloud', () => {
    const r = register([SCORECARDS, KPI, GROCERY_REVIEW, REFRESH]);
    assert.deepEqual(r.pieces.map(dueText), ['Tue 14:00', '4th working day, 17:00', '2nd Wed, 14:30', '07:45 on working days']);
  });

  it('reads checks aloud, in plain words where the register gives them', () => {
    const r = register([SCORECARDS, { ...REFRESH, checks: [{ id: 'failed', kind: 'received', role: 'problem', pattern: 'Quarterly_KPIs.*failed', label: 'Power BI emails that Client_Quarterly_KPIs failed to refresh' }] }]);
    assert.equal(checksText(r.pieces[0]), 'Done when an email like “Impulse + Grocery Scorecards” is sent');
    assert.equal(checksText(r.pieces[1]), 'Problem if Power BI emails that Client_Quarterly_KPIs failed to refresh');
  });
});

describe('BAU status', () => {
  const r = register([SCORECARDS, BUILD, REFRESH, KPI, MANUAL, GROCERY_REVIEW]);
  const piece = (id: string) => r.pieces.find((p) => p.id === id) as BauPiece;
  const status = (id: string, now: Date, answers: Record<string, CheckAnswer> = {}) => {
    const p = piece(id);
    return evaluate(p, periodOf(p, now), answers, [], now);
  };

  it('asks the bridge for each check since the start of its period', () => {
    const asks = checkRequests(r, at(3, 10));
    const sent = asks.find((a) => a.id === 'BAU-011:sent');
    assert.equal(sent?.since, '2026-11-02T00:00:00');
    assert.equal(asks.find((a) => a.id === 'BAU-003:failed')?.since, '2026-11-03T00:00:00');
    assert.equal(asks.find((a) => a.id === 'BAU-010:task1')?.task, '\\Client scorecards build');
  });

  it('a sent email this period means done; none means due on the day, then overdue after the grace', () => {
    assert.equal(status('BAU-011', at(2, 10)).status, 'upcoming');
    assert.equal(status('BAU-011', at(3, 10), { 'BAU-011:sent': { found: false, count: 0 } }).status, 'due');
    const late = status('BAU-011', at(3, 18, 30), { 'BAU-011:sent': { found: false, count: 0 } });
    assert.equal(late.status, 'overdue');
    const done = status('BAU-011', at(3, 18, 30), { 'BAU-011:sent': { found: true, count: 1, subject: 'Impulse + Grocery Scorecards Week 44', at: '2026-11-03T15:10:22' } });
    assert.equal(done.status, 'done');
    assert.match(done.evidence, /Sent “Impulse \+ Grocery Scorecards Week 44” Tue 3 Nov 15:10/);
    const old = status('BAU-011', at(3, 18, 30), { 'BAU-011:sent': { found: true, count: 1, subject: 'Week 43', at: '2026-10-27T15:00:00' } });
    assert.equal(old.status, 'overdue', 'last week\'s email doesn\'t count');
  });

  it("can't-check answers don't read as overdue", () => {
    assert.equal(status('BAU-011', at(3, 18, 30), { 'BAU-011:sent': { error: 'Outlook is busy' } }).status, 'unknown');
  });

  it('fewer emails than the piece needs is started', () => {
    const s = status('BAU-040', at(6), { 'BAU-040:sent1': { found: true, count: 9, at: '2026-11-04T16:00:00', subject: 'October Monthly KPI Report' } });
    assert.equal(s.status, 'started');
    assert.match(s.evidence, /9 of about 15/);
    assert.equal(status('BAU-040', at(6), { 'BAU-040:sent1': { found: true, count: 22, at: '2026-11-06T17:17:37', subject: 'x' } }).status, 'done');
  });

  it('a scheduled task: ran OK, ran and failed, running, or not yet run', () => {
    const key = 'BAU-010:task1';
    assert.equal(status('BAU-010', at(2, 12), { [key]: { found: true, lastRun: '2026-11-02T09:07:36', lastResult: 0, state: 'ready' } }).status, 'done');
    const failed = status('BAU-010', at(2, 12), { [key]: { found: true, lastRun: '2026-11-02T07:30:00', lastResult: 1, lastResultText: 'failed (error 1)', state: 'ready' } });
    assert.equal(failed.status, 'problem');
    assert.match(failed.evidence, /but failed \(error 1\)/);
    assert.equal(status('BAU-010', at(2, 8), { [key]: { found: true, state: 'running', lastRun: '2026-10-26T07:30:00' } }).status, 'started');
    const missed = status('BAU-010', at(2, 11), { [key]: { found: true, lastRun: '2026-10-26T07:30:00', lastResult: 0, nextRun: '2026-11-09T07:30:00' } });
    assert.equal(missed.status, 'overdue');
    assert.match(missed.evidence, /Last ran Mon 26 Oct 07:30; next run Mon 9 Nov 07:30/);
    assert.equal(status('BAU-010', at(2, 9), { [key]: { found: false } }).status, 'problem', 'a missing task is a problem');
  });

  it('a refresh with only a failure check is OK unless the failure email came', () => {
    assert.equal(status('BAU-003', at(3, 7)).status, 'upcoming');
    assert.equal(status('BAU-003', at(3, 9), { 'BAU-003:failed': { found: false, count: 0 } }).status, 'ok');
    const bad = status('BAU-003', at(3, 9), { 'BAU-003:failed': { found: true, count: 2, subject: 'Refresh failed: Client_Quarterly_KPIs has failed to refresh', at: '2026-11-03T07:54:02' } });
    assert.equal(bad.status, 'problem');
    assert.match(bad.evidence, /\(2 this period\)/);
    assert.equal(status('BAU-003', at(7, 9)).status, 'off', 'not at the weekend');
  });

  it("pieces the office can't see need a mark once their time has passed", () => {
    assert.equal(status('BAU-043', at(30, 18)).status, 'due');
    assert.equal(status('BAU-043', at(30, 21, 30)).status, 'unconfirmed');
    const p = piece('BAU-043');
    const marked = evaluate(p, periodOf(p, at(30, 22)), {}, [{ period: '2026-11', status: 'done', note: 'October pushed', by: 'Bearistotle', at: 'x' }], at(30, 22));
    assert.equal(marked.status, 'done');
    assert.match(marked.evidence, /Marked done by Bearistotle: October pushed/);
    const lastMonth = evaluate(p, periodOf(p, at(30, 22)), {}, [{ period: '2026-10', status: 'done', note: '', by: 'you', at: 'x' }], at(30, 22));
    assert.equal(lastMonth.status, 'unconfirmed', "last month's mark doesn't count");
  });

  it('meetings are upcoming, today, then held', () => {
    assert.equal(status('BAU-086', at(10)).status, 'upcoming');
    assert.equal(status('BAU-086', at(11, 9)).status, 'due');
    assert.equal(status('BAU-086', at(11, 15)).status, 'done');
  });

  it('keeps the last status of a finished period, and alerts once per period', () => {
    const s0 = emptyBauState();
    const late: PieceStatus = { pieceId: 'BAU-011', period: '2026-W45', status: 'overdue', dueAt: null, evidence: 'Nothing found yet.', checkedAt: '2026-11-03T18:30:00' };
    const first = applyStatuses(s0, [late], '2026-11-03T18:30:00.000Z');
    assert.equal(first.alerts.length, 1);
    const again = applyStatuses(first.state, [{ ...late, checkedAt: '2026-11-03T19:30:00' }], '2026-11-03T19:30:00.000Z');
    assert.equal(again.alerts.length, 0, 'told once');
    const next = applyStatuses(again.state, [{ ...late, period: '2026-W46', status: 'upcoming' }], '2026-11-09T08:00:00.000Z');
    assert.equal(next.closed.length, 1);
    assert.equal(next.state.history[0].status, 'overdue');
    assert.equal(next.state.statuses['BAU-011'].period, '2026-W46');
  });
});

describe('BAU improvements and briefs', () => {
  const r = register([SCORECARDS, BUILD, REFRESH, KPI, MANUAL, GROCERY_REVIEW]);

  it('looks first at pieces that went wrong or are done by hand, and not at ones improved lately', () => {
    let state = emptyBauState();
    state = { ...state, history: [{ period: '2026-W44', pieceId: 'BAU-011', status: 'overdue', evidence: '', at: '2026-10-30T10:00:00' }] };
    const picked = improvementCandidates(r, state, at(6), 3).map((p) => p.id);
    assert.equal(picked[0], 'BAU-011');
    assert.ok(!picked.includes('BAU-086') || picked.indexOf('BAU-086') > picked.indexOf('BAU-043'), 'meetings come last');
    const done = addImprovement(state, { week: '2026-W45', pieceId: 'BAU-011', title: 't', idea: 'i', why: 'w', firstStep: 'f', forBear: 'barnaby' }, 'A-0001', 'reviewing', at(6).toISOString());
    assert.equal(done.improvement.id, 'I-0001');
    assert.ok(!improvementCandidates(r, done.state, at(6), 6).some((p) => p.id === 'BAU-011'), 'not again within four weeks');
    assert.equal(improvementsThisWeek(done.state, at(6)).length, 1);
  });

  it("a scheduled job that didn't happen is tried again an hour later, not on every tick of the clock", () => {
    const t = at(2, 13, 30).getTime();
    assert.equal(mayStart(undefined, t), true, 'never started: go');
    assert.equal(mayStart(t, t + 40_000), false, 'the next tick');
    assert.equal(mayStart(t, t + BAU_RETRY_MS - 1), false);
    assert.equal(mayStart(t, t + BAU_RETRY_MS), true, 'an hour later');
    assert.equal(BAU_RETRY_MS, 3_600_000);
  });

  it("the morning brief leads with what's late, today's work and today's meetings", () => {
    const lines = r.pieces.map((piece) => ({
      piece,
      status:
        piece.id === 'BAU-011'
          ? ({ pieceId: piece.id, period: '2026-W46', status: 'due', dueAt: '2026-11-10T14:00:00', evidence: 'Nothing found yet.', checkedAt: '' } as PieceStatus)
          : piece.id === 'BAU-010'
            ? ({ pieceId: piece.id, period: '2026-W46', status: 'problem', dueAt: '2026-11-09T07:30:00', evidence: 'Ran Mon 9 Nov 07:30 but failed.', checkedAt: '' } as PieceStatus)
            : undefined,
    }));
    const brief = morningBrief({ now: at(10, 8, 40), lines, triggers: ['BAU-013 ← M-0042 “Banneri Sales 10.11.2026”'], plannerOn: true, prepared: [], takers: ['Barnaby'] });
    const late = brief.indexOf('## Late or broken');
    assert.ok(late > 0 && brief.indexOf('BAU-010') > late && brief.indexOf('BAU-010') < brief.indexOf('## Due today'));
    assert.match(brief, /BAU-010 Scorecard build[^\n]*: Problem \(due Mon 9 Nov 07:30\)\. Ran Mon 9 Nov 07:30 but failed\./, 'the real due date, so nobody has to work it out');
    assert.ok(brief.indexOf('BAU-011', brief.indexOf('## Due today')) > 0);
    assert.match(brief, /M-0042/);
    assert.match(brief, /add_to_planner/);
    assert.equal(morningNeedsYou(lines), true);
    assert.equal(morningNeedsYou(lines.map((l) => ({ ...l, status: l.status ? { ...l.status, status: 'done' as const } : undefined }))), false, 'nothing late or due: the summary stays on the Work board');
  });

  it('matches what discovery found to the pieces that cover it', () => {
    const report = {
      data: {
        mail: {
          sent: { patterns: [{ template: 'impulse + grocery scorecards <period>', cadence: 'weekly', weekday: 'Tue', time: '13:51', examples: ['Impulse + Grocery Scorecards Week 44'], active: true, count: 4 }] },
          received: { patterns: [{ template: 'new stores', cadence: 'fortnightly', weekday: 'Fri', time: '12:37', examples: ['New stores'], active: true, count: 5 }] },
        },
        files: { named: [{ folder: 'W\\W44', name: 'grocery w#.pdf', cadence: 'weekly', examples: ['Grocery_W44.pdf'], active: true, count: 3 }] },
        calendar: [{ subject: 'FW: Grocery review', rhythm: 'monthly', every: 1, days: ['Wed'], from: '2024-04-10', until: '2027-02-28' }],
        tasks: [{ name: '\\Client scorecards build', schedule: 'Weekly', status: 'Ready' }],
      },
    };
    const rows = matchDiscovery(r, report, at(3));
    assert.deepEqual(
      rows.map((x) => [x.source, x.pieceId]),
      [
        ['Sent email', 'BAU-011'],
        ['Received email', null],
        ['Files', null],
        ['Calendar', 'BAU-086'],
        ['Scheduled task', 'BAU-010'],
      ],
    );
  });
});
