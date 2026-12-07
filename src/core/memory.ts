// notes.md: each bear's long-term memory. Pure text functions, unit tested.
//
// Layout (all optional, hand edits are tolerated):
//   # Barnaby's notes
//   <preamble>
//   ## Pinned      <- never compacted
//   ## Summary     <- written by compaction
//   ## Log         <- short dated entries appended after every task

export const CHARS_PER_TOKEN = 4;

/** Cheap, deterministic token estimate (about 4 characters per token for English text). */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

export function notesTemplate(name: string): string {
  return [
    `# ${name}'s notes`,
    '',
    `Long-term memory: ${name} reads this before every task. It is kept short and compacted automatically.`,
    '',
    '## Pinned',
    '',
    '_Facts to keep for good. Compaction never touches this section._',
    '',
    '## Log',
    '',
  ].join('\n');
}

export function needsCompaction(notes: string, limitTokens: number): boolean {
  return estimateTokens(notes) > limitTokens;
}

export interface NoteSection {
  /** The full heading line, e.g. "## Pinned". */
  heading: string;
  lines: string[];
}

export interface ParsedNotes {
  title: string | null;
  preamble: string[];
  sections: NoteSection[];
}

export function parseNotes(text: string): ParsedNotes {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let title: string | null = null;
  const preamble: string[] = [];
  const sections: NoteSection[] = [];
  let current: NoteSection | null = null;
  for (const line of lines) {
    if (title === null && current === null && preamble.every((l) => l.trim() === '') && /^#\s+\S/.test(line)) {
      title = line;
      preamble.length = 0;
      continue;
    }
    if (/^##\s+\S/.test(line)) {
      current = { heading: line, lines: [] };
      sections.push(current);
      continue;
    }
    if (current) {
      current.lines.push(line);
    } else {
      preamble.push(line);
    }
  }
  return { title, preamble, sections };
}

export function renderNotes(notes: ParsedNotes): string {
  const out: string[] = [];
  if (notes.title) {
    out.push(notes.title, '');
  }
  out.push(...notes.preamble);
  for (const section of notes.sections) {
    out.push('', section.heading, ...section.lines);
  }
  return (
    out
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .replace(/^\n+/, '')
      .trimEnd() + '\n'
  );
}

const isPinned = (s: NoteSection) => /^##\s+pinned\b/i.test(s.heading);
const isLog = (s: NoteSection) => /^##\s+log\b/i.test(s.heading);

/** Formats free text as one dated bullet; extra lines are indented under it. */
export function formatEntry(text: string, stamp: string, maxChars = 1200): string[] {
  const clean = text.replace(/\r\n/g, '\n').trim().slice(0, maxChars);
  const [first = '', ...rest] = clean.split('\n');
  const lines = [`- ${stamp} · ${first.replace(/^\s*[-*+]\s+/, '').trim()}`];
  for (const line of rest) {
    if (line.trim()) {
      lines.push(`  ${line.trim()}`);
    }
  }
  return lines;
}

/** Appends a dated entry to the "## Log" section, creating it if needed. */
export function appendNoteEntry(notes: string, text: string, stamp: string): string {
  const parsed = parseNotes(notes);
  let log = parsed.sections.find(isLog);
  if (!log) {
    log = { heading: '## Log', lines: [] };
    parsed.sections.push(log);
  }
  while (log.lines.length > 0 && log.lines[log.lines.length - 1].trim() === '') {
    log.lines.pop();
  }
  if (log.lines.length === 0) {
    log.lines.push('');
  }
  log.lines.push(...formatEntry(text, stamp), '');
  return renderNotes(parsed);
}

/** Splits section lines into items: a bullet plus its continuation lines, or a paragraph. */
export function splitItems(lines: readonly string[]): string[][] {
  const items: string[][] = [];
  let current: string[] | null = null;
  for (const line of lines) {
    if (line.trim() === '') {
      current = null;
      continue;
    }
    const startsItem = /^\s?([-*+]|\d+[.)])\s+/.test(line);
    if (startsItem || current === null) {
      current = [line];
      items.push(current);
    } else {
      current.push(line);
    }
  }
  return items;
}

/**
 * Splits notes into what compaction must keep (title, Pinned section, and the preamble if it is short)
 * and what it may rewrite or trim. A long preamble (hand-written notes with no headings) is compactable,
 * otherwise such notes could never shrink.
 */
function partsForCompaction(notes: string, targetTokens: number): { fixed: ParsedNotes; items: string[][]; text: string } {
  const parsed = parseNotes(notes);
  const preambleText = parsed.preamble.join('\n').trim();
  const keepPreamble = estimateTokens(preambleText) <= Math.floor(targetTokens / 4);
  const rest = parsed.sections.filter((s) => !isPinned(s));
  const fixed: ParsedNotes = {
    title: parsed.title,
    preamble: keepPreamble ? parsed.preamble : [],
    sections: parsed.sections.filter(isPinned),
  };
  const items = [...(keepPreamble ? [] : splitItems(parsed.preamble)), ...rest.flatMap((s) => splitItems(s.lines))];
  const restText = rest.length ? renderNotes({ title: null, preamble: [], sections: rest }).trim() : '';
  const text = [keepPreamble ? '' : preambleText, restText].filter(Boolean).join('\n\n');
  return { fixed, items, text };
}

/** Prompt asking the bear's model to summarise its own notes. */
export function compactionPrompt(bearName: string, notes: string, targetTokens: number): string {
  const words = Math.max(50, Math.round(targetTokens * 0.7));
  return [
    `You are ${bearName}, tidying your own long-term notes because they have grown too long.`,
    `Rewrite the notes below as short Markdown bullet points: about ${words} words at most.`,
    'Keep lasting facts about the user, the workspace and its files, preferences, decisions and their reasons, and unfinished work.',
    'Drop routine task logs, duplicates, and anything that no longer matters.',
    'Your Pinned section is kept separately, so do not repeat it.',
    'Reply with the bullet points only: no headings and no introduction.',
    '',
    '--- NOTES ---',
    partsForCompaction(notes, targetTokens).text,
    '--- END OF NOTES ---',
  ].join('\n');
}

function cleanSummary(summary: string): string {
  return summary
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter((l) => !/^\s*```/.test(l) && !/^\s*#/.test(l))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Rebuilds the notes from a model-written summary: the title, Pinned section and a short preamble are kept,
 * the summary replaces everything else, and a fresh empty Log follows. Returns null for an empty summary.
 */
export function applySummary(notes: string, summary: string, stamp: string, targetTokens: number): string | null {
  const clean = cleanSummary(summary);
  if (!clean) {
    return null;
  }
  const { fixed } = partsForCompaction(notes, targetTokens);
  fixed.sections.push(
    { heading: `## Summary (compacted ${stamp})`, lines: ['', ...clean.split('\n'), ''] },
    { heading: '## Log', lines: [''] },
  );
  return renderNotes(fixed);
}

/**
 * Compaction without a model: keeps the title, Pinned section and a short preamble, then as many of the
 * newest items as fit in targetTokens, with a dated line saying how many older items were trimmed.
 */
export function fallbackCompact(notes: string, targetTokens: number, stamp: string): string {
  const { fixed, items } = partsForCompaction(notes, targetTokens);

  const markerFor = (n: number) => `- ${stamp} · ${n} older note${n === 1 ? '' : 's'} trimmed to keep these notes short.`;
  const overhead = estimateTokens(renderNotes(fixed)) + estimateTokens(`\n## Log\n\n${markerFor(items.length)}\n`);
  let room = targetTokens - overhead;
  const kept: string[][] = [];
  for (let i = items.length - 1; i >= 0; i--) {
    const cost = estimateTokens(items[i].join('\n') + '\n');
    if (cost > room) {
      break;
    }
    kept.unshift(items[i]);
    room -= cost;
  }

  const dropped = items.length - kept.length;
  const logLines = [''];
  if (dropped > 0) {
    logLines.push(markerFor(dropped));
  }
  for (const item of kept) {
    logLines.push(...item);
  }
  logLines.push('');
  fixed.sections.push({ heading: '## Log', lines: logLines });
  return renderNotes(fixed);
}
