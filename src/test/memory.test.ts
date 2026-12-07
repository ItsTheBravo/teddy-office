import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  appendNoteEntry,
  applySummary,
  compactionPrompt,
  estimateTokens,
  fallbackCompact,
  needsCompaction,
  notesTemplate,
  parseNotes,
  renderNotes,
} from '../core/memory';

const STAMP = '2026-11-04 21:50';

/** Notes with a pinned fact and `n` log entries of roughly 25 tokens each. */
function longNotes(n: number): string {
  let notes = notesTemplate('Barnaby').replace(
    '_Facts to keep for good. Compaction never touches this section._',
    '- The user prefers DIVIDE() over the / operator.',
  );
  for (let i = 1; i <= n; i++) {
    notes = appendNoteEntry(notes, `T-${String(i).padStart(4, '0')} done: entry number ${i} about measures and tables.`, STAMP);
  }
  return notes;
}

describe('notes.md basics', () => {
  it('estimates about four characters per token', () => {
    assert.equal(estimateTokens(''), 0);
    assert.equal(estimateTokens('abcd'), 1);
    assert.equal(estimateTokens('abcde'), 2);
    assert.equal(estimateTokens('x'.repeat(8000)), 2000);
  });

  it('starts from a template with Pinned and Log sections, and round-trips unchanged', () => {
    const template = notesTemplate('Beatrix');
    const parsed = parseNotes(template);
    assert.equal(parsed.title, "# Beatrix's notes");
    assert.deepEqual(
      parsed.sections.map((s) => s.heading),
      ['## Pinned', '## Log'],
    );
    assert.equal(renderNotes(parsed), template);
  });

  it('appends dated entries under ## Log, oldest first', () => {
    let notes = notesTemplate('Barnaby');
    notes = appendNoteEntry(notes, 'first', STAMP);
    notes = appendNoteEntry(notes, 'second\nwith detail', STAMP);
    const log = notes.slice(notes.indexOf('## Log'));
    assert.equal(log, `## Log\n\n- ${STAMP} · first\n- ${STAMP} · second\n  with detail\n`);
  });

  it('adds a Log section to hand-written notes that have none', () => {
    const notes = appendNoteEntry('Remember the sales model is in PBIP.', 'new fact', STAMP);
    assert.match(notes, /^Remember the sales model is in PBIP\.\n\n## Log\n\n- 2026-11-04 21:50 · new fact\n$/);
  });

  it('only asks for compaction past the limit', () => {
    assert.equal(needsCompaction('x'.repeat(8000), 2000), false);
    assert.equal(needsCompaction('x'.repeat(8004), 2000), true);
  });
});

describe('memory compaction', () => {
  it('fallback keeps the title, preamble and Pinned section, and the newest entries, under the target', () => {
    const notes = longNotes(200);
    assert.ok(needsCompaction(notes, 2000), 'fixture should be over the limit');
    const compacted = fallbackCompact(notes, 1000, STAMP);

    assert.ok(estimateTokens(compacted) <= 1000, `got ${estimateTokens(compacted)} tokens`);
    assert.ok(compacted.startsWith("# Barnaby's notes\n\nLong-term memory"));
    assert.ok(compacted.includes('## Pinned\n\n- The user prefers DIVIDE() over the / operator.'));
    assert.ok(compacted.includes('entry number 200 '), 'newest entry kept');
    assert.ok(!compacted.includes('entry number 1 '), 'oldest entry dropped');
    const dropped = Number(/(\d+) older notes trimmed/.exec(compacted)?.[1]);
    const kept = (compacted.match(/entry number \d+ /g) ?? []).length;
    assert.equal(dropped + kept, 200);
  });

  it('fallback keeps everything when the notes already fit', () => {
    const notes = longNotes(3);
    const compacted = fallbackCompact(notes, 2000, STAMP);
    assert.ok(!compacted.includes('trimmed'));
    assert.equal((compacted.match(/entry number/g) ?? []).length, 3);
  });

  it('fallback copes with notes that have no headings at all', () => {
    const notes = Array.from({ length: 100 }, (_, i) => `Paragraph ${i} ${'words '.repeat(10)}`).join('\n\n');
    const compacted = fallbackCompact(notes, 300, STAMP);
    assert.ok(estimateTokens(compacted) <= 300);
    assert.ok(compacted.includes('Paragraph 99 '));
    assert.ok(compacted.includes('## Log'));
  });

  it('a model summary replaces everything except the title, preamble and Pinned section', () => {
    const notes = longNotes(50);
    const summary = '```markdown\n# Summary\n- Sales model: DimDate is the date table.\n- User wants plain-English explanations.\n```';
    const compacted = applySummary(notes, summary, STAMP, 1000);
    assert.ok(compacted);
    assert.ok(compacted.includes('## Pinned\n\n- The user prefers DIVIDE()'));
    assert.ok(compacted.includes(`## Summary (compacted ${STAMP})\n\n- Sales model: DimDate is the date table.\n- User wants plain-English explanations.`));
    assert.ok(compacted.trimEnd().endsWith('## Log'), 'starts a fresh, empty log');
    assert.ok(!compacted.includes('```'), 'code fences stripped');
    assert.ok(!compacted.includes('# Summary\n'), 'headings in the summary are stripped');
    assert.ok(!compacted.includes('entry number'));
  });

  it('an empty model summary is rejected so the caller falls back', () => {
    assert.equal(applySummary(longNotes(5), '  \n```\n```\n', STAMP, 1000), null);
  });

  it('a compacted file keeps working: new entries land in the fresh Log', () => {
    const compacted = applySummary(longNotes(10), '- one fact', STAMP, 1000)!;
    const next = appendNoteEntry(compacted, 'after compaction', STAMP);
    assert.ok(next.trimEnd().endsWith(`## Log\n\n- ${STAMP} · after compaction`));
  });

  it('a long hand-written preamble is summarised, not kept word for word', () => {
    const notes = `# My notes\n\n${Array.from({ length: 60 }, (_, i) => `Fact ${i}: ${'detail '.repeat(8)}`).join('\n\n')}\n`;
    const prompt = compactionPrompt('Barnaby', notes, 1000);
    assert.ok(prompt.includes('Fact 0:') && prompt.includes('Fact 59:'));
    const compacted = applySummary(notes, '- Facts 0 to 59 are about detail.', STAMP, 1000)!;
    assert.ok(compacted.startsWith('# My notes\n\n## Summary'));
    assert.ok(!compacted.includes('Fact 0:'));
  });

  it('the compaction prompt includes the log but not the Pinned section', () => {
    const prompt = compactionPrompt('Barnaby', longNotes(3), 1000);
    assert.ok(prompt.includes('entry number 3'));
    assert.ok(!prompt.includes('DIVIDE()'));
    assert.ok(prompt.includes('You are Barnaby'));
  });
});
