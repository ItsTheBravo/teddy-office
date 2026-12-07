import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BridgeError } from '../bridge/bridge';
import { InTrayItem } from '../office/protocol';
import { ServiceHost } from '../office/serviceHost';
import { SummaryService } from '../office/summaryService';

// Tuesday 10 November 2026.
const at = (hh: number, mm = 0, ss = 0) => new Date(2026, 10, 10, hh, mm, ss);

interface Request {
  subject: string;
  html: string;
  earlier?: { since: string; subjects: string[] };
}

interface Saved {
  date: string;
  sent: string[];
  lastSentAt: string | null;
  told: string[];
  pending: { slot: string; at: string; subject: string; told: string[] }[];
}

type Answer = (request: Request) => unknown;

// As when the PC sleeps mid-send: the email may have gone, but the office stopped waiting for the answer.
const timedOut: Answer = () => {
  throw new BridgeError('timeout', 'mail.notify took longer than 180 seconds, so it was stopped.');
};
const sent: Answer = () => ({ to: 'owner@example.com', outbox: 'empty' });
const wentAfterAll: Answer = (r) => ({ already: true, subject: r.earlier?.subjects[0], sentAt: at(13, 0, 40).toISOString(), where: 'sent' });

/** The summary service in a stand-in office: one finished result in the in-tray, and a bridge that answers in turn. */
function office(answers: Answer[], saved: Saved | null = null) {
  let clock = at(13, 0, 30);
  let file: unknown = saved;
  const calls: Request[] = [];
  const lines: string[] = [];
  const task = { id: 'T-0001', title: 'ImageVendor findings', result: '57 of 91 Bannern stores visited.', finishedAt: at(12).toISOString(), updatedAt: at(12).toISOString() };
  const host = {
    store: {
      readJson: async () => file,
      writeJson: async (_name: string, data: unknown) => {
        file = JSON.parse(JSON.stringify(data));
      },
      tasks: { get: (id: string) => (id === task.id ? task : undefined) },
    },
    bridge: {
      call: async (command: string, request: Record<string, unknown>) => {
        assert.equal(command, 'mail.notify');
        calls.push(request as unknown as Request);
        const answer = answers.shift();
        assert.ok(answer, 'the bridge was asked once too often');
        return answer(request as unknown as Request);
      },
    },
    log: { info: (m: string) => lines.push(m), warn: (m: string) => lines.push(`warn: ${m}`), error: (m: string) => lines.push(`error: ${m}`) },
    settings: () => ({ summary: { enabled: true, times: ['09:30', '13:00', '16:30'] }, hours: { days: [1, 2, 3, 4, 5] } }),
    now: () => clock,
  } as unknown as ServiceHost;
  const result: InTrayItem = { key: 'task:T-0001', kind: 'result', title: 'ImageVendor findings', bearId: 'barnaby', bearName: 'Barnaby', note: null, updatedAt: at(12).toISOString(), taskId: 'T-0001' };
  const service = new SummaryService(host, { inTray: () => [result], routine: () => null, sortedSince: () => [] });
  return {
    service,
    calls,
    lines,
    saved: () => file as Saved,
    setClock: (d: Date) => {
      clock = d;
    },
  };
}

describe('The summary email: a try the office gave up on', () => {
  it('is written down first; the scheduled retry finds it went after all, records it, and nothing goes twice', async () => {
    const o = office([timedOut, wentAfterAll]);
    await o.service.load();
    await assert.rejects(o.service.send('13:00'), /took longer than 180 seconds/);
    const first = o.calls[0];
    assert.deepEqual(Object.keys(first).sort(), ['html', 'subject'], 'a first try names no earlier one');
    assert.deepEqual(
      o.saved().pending.map((p) => [p.slot, p.at, p.subject, p.told]),
      [['13:00', at(13, 0, 30).toISOString(), first.subject, ['T-0001']]],
    );
    assert.equal(o.saved().lastSentAt, null, 'not known to have gone');
    assert.ok(o.lines.some((l) => /^warn: The 13:00 summary couldn't be sent: .*Trying again in 10 minutes\.$/.test(l)));

    o.setClock(at(13, 10, 30));
    const line = await o.service.send('13:00');
    assert.equal(o.calls.length, 2, 'no second email');
    assert.deepEqual(o.calls[1].earlier, { since: at(13, 0, 30).toISOString(), subjects: [first.subject] });
    assert.equal(line, `“${first.subject}” had gone after all, at 13:00, so it wasn't sent again`);
    const s = o.saved();
    assert.deepEqual([s.sent, s.told, s.pending, s.lastSentAt], [['09:30', '13:00'], ['T-0001'], [], at(13, 0, 30).toISOString()]);
    assert.deepEqual(o.service.view().sentToday, ['09:30', '13:00']);
  });

  it('asked for now, an earlier try that went is recorded, and a summary of what is new since still goes', async () => {
    const o = office([timedOut, wentAfterAll, sent]);
    await o.service.load();
    await assert.rejects(o.service.send('now'));
    o.setClock(at(13, 2));
    const line = await o.service.send('now');
    assert.equal(o.calls.length, 3);
    const fresh = o.calls[2];
    assert.deepEqual(Object.keys(fresh).sort(), ['html', 'subject'], 'nothing in doubt any more');
    assert.ok(!fresh.html.includes('ImageVendor findings'), 'what the first one told is not told again');
    assert.match(line, /^“[^”]+” had gone after all, at 13:00, so it wasn't sent again; “Teddy Office summary, 13:02: [^”]+” sent to owner@example\.com$/);
    assert.deepEqual(o.saved().pending, []);
  });

  it("is followed by one that goes when it didn't; a try from an earlier day isn't looked for", async () => {
    const yesterday = { slot: '16:30', at: new Date(2026, 10, 9, 16, 30).toISOString(), subject: 'Teddy Office summary, 16:30: 1 needs you, 2 done', told: ['T-0009'] };
    const refused: Answer = () => {
      throw new BridgeError('outlook', "Couldn't reach classic Outlook.");
    };
    const unchecked: Answer = () => ({ to: 'owner@example.com', outbox: 'empty', unchecked: "couldn't look in Sent Items for the earlier try: offline" });
    const o = office([refused, unchecked], { date: '2026-11-09', sent: ['09:30', '13:00', '16:30'], lastSentAt: null, told: [], pending: [yesterday] });
    await o.service.load();
    await assert.rejects(o.service.send('13:00'), /classic Outlook/);
    assert.deepEqual(Object.keys(o.calls[0]).sort(), ['html', 'subject'], "yesterday's try isn't looked for");
    assert.deepEqual(o.saved().pending.map((p) => p.slot), ['13:00'], "yesterday's try is dropped");
    o.setClock(at(13, 10, 30));
    const line = await o.service.send('13:00');
    assert.deepEqual(o.calls[1].earlier?.subjects, [o.calls[0].subject]);
    assert.match(line, /” sent to owner@example\.com$/);
    assert.ok(o.lines.includes("warn: Summary: couldn't look in Sent Items for the earlier try: offline. If that one went after all, you have it twice."));
    const s = o.saved();
    assert.deepEqual([s.date, s.sent, s.pending, s.told, s.lastSentAt], ['2026-11-10', ['09:30', '13:00'], [], ['T-0001'], at(13, 10, 30).toISOString()]);
  });
});
