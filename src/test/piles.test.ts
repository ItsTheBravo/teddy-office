import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { emptyMailIndex, MailIndex, parseMailIndex, recordAction, ThreadNews } from '../core/mail';
import { answeredSince, awaitsAnswer, DEFAULT_PILE_FOLDERS, parsePileFolders, pileOfFolder, PILES, readOnFiling, SORT_CHOICES, sortingOn } from '../core/piles';

const news = (...at: (string | null)[]): ThreadNews => ({
  replies: at.map((a) => ({ at: a, subject: 'RE: P11 report', preview: 'Attached.', attachments: [], to: 'Jordan' })),
  later: [],
  toSender: [],
  checkedAt: '2026-11-12T11:30:00Z',
});

describe("the owner's folders: every email ends up in one", () => {
  it('uses five default folders, with any pile moved or switched off in the setting', () => {
    assert.deepEqual(parsePileFolders(undefined), DEFAULT_PILE_FOLDERS);
    assert.deepEqual(Object.values(DEFAULT_PILE_FOLDERS), ['Inbox/Needs Action', 'Inbox/Draft Ready', 'Inbox/FYI', 'Inbox/No Action', 'Inbox/Done']);
    const custom = parsePileFolders({ fyi: ' Inbox/Read later ', noAction: '', done: 42, other: 'x' });
    assert.deepEqual([custom.fyi, custom.noAction, custom.done, custom.needsAction], ['Inbox/Read later', '', 'Inbox/Done', 'Inbox/Needs Action']);
    assert.equal(sortingOn(custom), true);
    assert.equal(sortingOn(parsePileFolders(Object.fromEntries(PILES.map((p) => [p, ''])))), false, 'every pile switched off: no sorting');
  });

  it('knows which pile a folder is, whatever its case or slashes; a pile that is switched off matches nothing', () => {
    assert.equal(pileOfFolder('Inbox/FYI', DEFAULT_PILE_FOLDERS), 'fyi');
    assert.equal(pileOfFolder('inbox\\needs action\\', DEFAULT_PILE_FOLDERS), 'needsAction');
    assert.equal(pileOfFolder('Inbox/Clients', DEFAULT_PILE_FOLDERS), null);
    assert.equal(pileOfFolder('', DEFAULT_PILE_FOLDERS), null);
    assert.equal(pileOfFolder('Inbox/No Action', { ...DEFAULT_PILE_FOLDERS, noAction: '' }), null);
  });

  it("marks FYIs, noise and handled email read as they're filed; watches what needs action or a draft for his answer", () => {
    assert.deepEqual(
      PILES.map((p) => [p, readOnFiling(p), awaitsAnswer(p)]),
      [
        ['needsAction', false, true],
        ['draftReady', false, true],
        ['fyi', true, false],
        ['noAction', true, false],
        ['done', true, false],
      ],
    );
    assert.equal(awaitsAnswer(null), false);
    assert.deepEqual(Object.values(SORT_CHOICES), ['needsAction', 'fyi', 'noAction', 'done'], 'Pito never picks "draft ready": the office does, when it saves a draft');
  });

  it("counts only his replies after the email got to its folder as an answer; a failed check counts as none", () => {
    const filedAt = '2026-11-12T10:00:00Z';
    assert.equal(answeredSince(news('2026-11-12T09:59:00Z'), filedAt), null, 'a reply from before it was filed (a holding reply Pito saw) is not an answer');
    assert.equal(answeredSince(news('2026-11-12T09:59:00Z', '2026-11-12T10:20:00Z'), filedAt)?.at, '2026-11-12T10:20:00Z');
    assert.equal(answeredSince(news(null), filedAt), null);
    assert.equal(answeredSince("couldn't check Sent Items", filedAt), null);
    assert.equal(answeredSince(undefined, filedAt), null);
  });

  it('the mail index remembers where the office filed an email and when, and follows it to its new id', () => {
    const index: MailIndex = {
      ...emptyMailIndex(),
      messages: [{ id: 'M-0076', entryId: 'e76', storeId: 's', receivedAt: '2026-11-11T12:53:29Z', from: 'Jordan', subject: 'P11 report', attachments: 0, status: 'sorted', actions: [] }],
    };
    const filed = recordAction(index, 'M-0076', 'filed in Inbox/Needs Action', { entryId: 'e76-moved', storeId: 's', folder: 'Inbox/Needs Action', at: '2026-11-12T11:00:00Z' });
    assert.deepEqual(filed.messages[0].filed, { folder: 'Inbox/Needs Action', at: '2026-11-12T11:00:00Z' });
    assert.equal(filed.messages[0].entryId, 'e76-moved');
    const read = recordAction(filed, 'M-0076', 'marked read');
    assert.deepEqual(read.messages[0].filed, filed.messages[0].filed, 'other actions keep it');
    assert.deepEqual(parseMailIndex(JSON.parse(JSON.stringify(read))).messages[0].filed, filed.messages[0].filed);
    const broken = parseMailIndex({ messages: [{ ...read.messages[0], filed: { folder: 3 } }] });
    assert.equal(broken.messages[0].filed, undefined, 'a hand-edited filed that makes no sense is dropped');
  });
});
