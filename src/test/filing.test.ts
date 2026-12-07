import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseRegister } from '../core/bau';
import { DROP_ACTION, fileablesFor, filedLines, filingRules, nameMatches, quotesSender, senderMatches, wholeDrop } from '../core/filing';

// 12 Nov 2026, the owner: "why are the bears doing analysis on Kays EPOS? That Epos file is sent to us and just needs
// to be filed away". Routine data drops are filed by the office, as the BAU register says, and need no bear.

const BANNERN = 'C:\\Users\\you\\Local\\otherclient_kpi_pipeline\\data\\bannern';
const PAIN = 'the agency - Otherclient Systemic Pain by Store Wk ending 08.11.2026 vs Last Year.xlsx';
const VMS = 'the agency - Otherclient VMS by Store Wk ending 08.11.2026 vs Last Year.xlsx';
const ORAL = 'the agency - Otherclient Oral Care by Store Wk ending 08.11.2026 vs Last Year.xlsx';

function register(filing: unknown, extra: Record<string, unknown> = {}) {
  return parseRegister({
    version: 1,
    pieces: [{ id: 'BAU-030', name: 'Bannern EPOS for Otherclient', client: 'Otherclient', kind: 'drop', cadence: 'weekly', due: { weekday: 4, time: '15:00' }, checks: [], filing, ...extra }],
  });
}

const KAY_FILING = {
  from: ['Kay.N.Moss@example.org', 'ella.m.moore@example.org'],
  files: [
    { pattern: 'the agency - Otherclient Systemic Pain by Store Wk ending ??.??.???? vs Last Year.xlsx', folder: BANNERN },
    { pattern: 'the agency - Otherclient VMS by Store Wk ending *.xlsx', folder: `${BANNERN}\\VMS` },
    { pattern: 'the agency - Otherclient Oral Care by Store Wk ending *.xlsx', folder: `${BANNERN}\\Oral Care` },
  ],
};

describe('Filing routine data drops', () => {
  it('reads who sends a drop and where each file goes from the register, and says what it can\'t read', () => {
    const { register: r, problems } = register(KAY_FILING);
    assert.deepEqual(problems, []);
    assert.deepEqual(r.pieces[0].filing?.from, ['kay.n.moss@example.org', 'ella.m.moore@example.org']);
    assert.equal(r.pieces[0].filing?.files.length, 3);
    const rules = filingRules(r.pieces, new Date(2026, 10, 12));
    assert.deepEqual(
      rules.map((x) => [x.pieceId, x.folder]),
      [
        ['BAU-030', BANNERN],
        ['BAU-030', `${BANNERN}\\VMS`],
        ['BAU-030', `${BANNERN}\\Oral Care`],
      ],
    );
    const bad = register({ files: [{ pattern: '*.xlsx', folder: BANNERN }] });
    assert.equal(bad.register.pieces[0].filing, undefined, 'no sender: nothing is filed on the name alone');
    assert.match(bad.problems[0], /BAU-030: filing needs "from"/);
    assert.equal(register(undefined).register.pieces[0].filing, undefined);
    assert.deepEqual(filingRules(register(KAY_FILING, { active: false }).register.pieces, new Date()), [], 'a piece switched off files nothing');
  });

  it("fills in a folder's templates for now", () => {
    const { register: r } = register({ from: ['@example.org'], files: [{ pattern: 'Actuals *.xlsx', folder: 'C:\\Data\\{year}\\{month}' }] });
    assert.equal(filingRules(r.pieces, new Date(2026, 10, 12))[0].folder, 'C:\\Data\\2026\\November');
  });

  it("matches a file only from one of the drop's senders and by its name", () => {
    assert.equal(nameMatches(PAIN, KAY_FILING.files[0].pattern), true);
    assert.equal(nameMatches('the agency - Otherclient Systemic Pain by Store Wk ending 08.11.2026 vs Last Year (2).xlsx', KAY_FILING.files[0].pattern), false, "a copy's name isn't the pipeline's");
    assert.equal(nameMatches('the agency - otherclient vms by store wk ending 08.11.2026 vs last year.XLSX', KAY_FILING.files[1].pattern), true);
    assert.equal(senderMatches('kay.n.moss@example.org', ['kay.n.moss@example.org']), true);
    assert.equal(senderMatches('hana.day@example.org', ['@example.org']), true);
    assert.equal(senderMatches('someone@nototherclient.com', ['@example.org']), false, 'a look-alike domain is not the domain');
    assert.equal(senderMatches('someone@other.ie', ['@example.org', 'kay.n.moss@example.org']), false);
    const rules = filingRules(register(KAY_FILING).register.pieces, new Date());
    const kay = fileablesFor('kay.n.moss@example.org', [PAIN, VMS, ORAL, 'image001.png'], rules);
    assert.deepEqual(
      kay.map((f) => [f.attachment, f.rule.folder]),
      [
        [PAIN, BANNERN],
        [VMS, `${BANNERN}\\VMS`],
        [ORAL, `${BANNERN}\\Oral Care`],
      ],
    );
    assert.deepEqual(fileablesFor('dale.mercer@client.com', [PAIN], rules), [], 'the same file from someone else is left to Pito');
  });

  it("records what was filed where, what was already there, and whether every file was routine data", () => {
    const rules = filingRules(register(KAY_FILING).register.pieces, new Date());
    const fileables = fileablesFor('kay.n.moss@example.org', [PAIN, VMS], rules);
    const lines = filedLines(
      [
        { name: PAIN, folder: BANNERN, saved: true, why: '' },
        { name: VMS, folder: `${BANNERN}\\VMS`, saved: false, why: 'already there' },
      ],
      fileables,
    );
    assert.deepEqual(lines, [`filed as routine data: BAU-030 Bannern EPOS for Otherclient: saved ${PAIN} in ${BANNERN}; already there, left as it was: ${VMS} in ${BANNERN}\\VMS`]);
    const failed = filedLines([{ name: PAIN, folder: BANNERN, saved: false, why: "the folder isn't there" }], fileables);
    assert.match(failed[0], /: not filed: the agency - Otherclient Systemic Pain .* \(the folder isn't there\)$/);
    assert.equal(wholeDrop([PAIN, VMS], [{ name: PAIN, folder: BANNERN, saved: true, why: '' }, { name: VMS, folder: BANNERN, saved: false, why: 'already there' }]), true);
    assert.equal(wholeDrop([PAIN, 'Notes on the week.docx'], [{ name: PAIN, folder: BANNERN, saved: true, why: '' }]), false, 'a file the office didn\'t file is for Pito');
    assert.equal(wholeDrop([PAIN], [{ name: PAIN, folder: BANNERN, saved: false, why: "the folder isn't there" }]), false);
    assert.equal(wholeDrop([], []), false);
    assert.match(DROP_ACTION, /routine data drop/);
  });

  it("hands out a filed data drop only for something its sender asked, in their words", () => {
    const kay = 'Hi John Paul, Please find attached Oral Care, VMS & Systemic Pain weekly unit & value sales by store week ending 08.11.26. Could you check why Swords dropped in Oral Care? Any questions let me know Kay';
    assert.equal(quotesSender('Summarise the attached weekly sales by store, checked against last year', kay), false);
    assert.equal(quotesSender('Kay asks: "Could you check why Swords dropped in Oral Care?" Answer with the store rows.', kay), true);
    assert.equal(quotesSender('Kay asks “could you check why Swords dropped” in the oral care file', kay), true, 'curly quotes, any case');
    assert.equal(quotesSender('"Please find attached"', kay), false, 'three words is too short to be an ask');
    assert.equal(quotesSender('Kay asks: "Could you check why Navan dropped?"', kay), false, 'words she never wrote');
  });
});
