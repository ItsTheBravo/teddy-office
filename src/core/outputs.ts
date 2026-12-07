/**
 * Where the files the bears make go. A workbook is written in the office's own folder first; on the owner's OK it
 * moves to the client's ad-hoc folder (an existing "Ad-Hoc …" folder, or "AD HOC") under the folder of client folders,
 * never over another file.
 */
import { oneLine, truncate } from './util';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// Characters Windows won't have in a file name (control characters are dropped separately).
const UNSAFE = /[\\/:*?"<>|]+/g;
const NAME_CHARS = 110;

/** "Client - Banneri SD distribution - 12 Nov 2026.xlsx", safe for a file name. */
export function workbookName(client: string, title: string, when: Date): string {
  const clean = (s: string) =>
    [...s]
      .filter((c) => c.charCodeAt(0) >= 32)
      .join('')
      .replace(UNSAFE, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  const day = `${when.getDate()} ${MONTHS[when.getMonth()]} ${when.getFullYear()}`;
  // A bear reusing an earlier file's name as the title mustn't double its client, date or extension.
  let named = clean(title).replace(/\.xlsx$/i, '').trim();
  if (named.toLowerCase().endsWith(day.toLowerCase())) {
    named = named.slice(0, -day.length).replace(/[\s\-–]+$/, '');
  }
  const prefix = `${clean(client)} - `.toLowerCase();
  if (clean(client) && named.toLowerCase().startsWith(prefix)) {
    named = named.slice(prefix.length).trim();
  }
  const head = [clean(client), named].filter(Boolean).join(' - ').slice(0, NAME_CHARS).trim();
  return `${head || 'Workbook'} - ${day}.xlsx`;
}

/** The name, or "name (2).xlsx", "name (3).xlsx"… when it's taken (compared without case, as Windows does). */
export function freeName(taken: Iterable<string>, name: string): string {
  const used = new Set([...taken].map((t) => t.toLowerCase()));
  if (!used.has(name.toLowerCase())) {
    return name;
  }
  const dot = name.lastIndexOf('.');
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  for (let n = 2; ; n++) {
    const next = `${stem} (${n})${ext}`;
    if (!used.has(next.toLowerCase())) {
      return next;
    }
  }
}

/** The client's own ad-hoc folder when it has one ("Ad-Hoc Requests", "Ad Hoc Analysis"), or "AD HOC". */
export function adHocFolderName(subfolders: readonly string[]): string {
  return subfolders.find((f) => /^ad[\s-]?hoc\b/i.test(f.trim())) ?? 'AD HOC';
}

/** Folders that are clients: everything but the team's own ("@ Timesheets @") and year folders. */
export function clientFolderNames(folders: readonly string[]): string[] {
  return folders.filter((f) => !/^[@\d]/.test(f.trim())).sort((a, b) => a.localeCompare(b));
}

/** The folder a client's work goes to: its name, or another name for it from the setting ("Client" is "Vendor"). */
export function resolveClientFolder(client: string, folders: readonly string[], aliases: Readonly<Record<string, string>>): { folder: string } | { error: string } {
  const wanted = client.trim().toLowerCase();
  if (!wanted) {
    return { error: 'Say which client the file is for.' };
  }
  const direct = folders.find((f) => f.toLowerCase() === wanted);
  if (direct) {
    return { folder: direct };
  }
  const alias = Object.entries(aliases).find(([k]) => k.toLowerCase() === wanted)?.[1];
  const aliased = alias ? folders.find((f) => f.toLowerCase() === alias.toLowerCase()) : undefined;
  if (aliased) {
    return { folder: aliased };
  }
  const names = [...folders, ...Object.keys(aliases)];
  return { error: `There's no client folder "${client}". The clients are: ${names.join(', ')}.` };
}

// Words that say the requester wants a file back, not a written answer.
const WANTS_FILE = /\b(excel|xlsx|spreadsheet|workbook|store list|list of (the )?(stores|outlets|products|skus|accounts|lines)|in the same format)\b/i;

/** A request that plainly asks for a file back (an Excel, a spreadsheet, a store list): the bear owes a workbook. */
export function wantsWorkbook(text: string): boolean {
  return WANTS_FILE.test(text);
}

const SHOW_CHARS = 9_000;

/** A table as tab-separated text for a bear: the header, then rows, each value cut short, within a character budget. */
export function tableText(columns: readonly string[], rows: readonly (readonly unknown[])[], maxChars = SHOW_CHARS): string {
  const cell = (v: unknown) => truncate(oneLine(v === null || v === undefined ? '' : String(v)), 80);
  const lines = [columns.map(cell).join('\t')];
  let used = lines[0].length;
  for (const row of rows) {
    const line = row.map(cell).join('\t');
    if (used + line.length + 1 > maxChars) {
      lines.push(`… (${rows.length - (lines.length - 1)} more rows not shown)`);
      break;
    }
    lines.push(line);
    used += line.length + 1;
  }
  return lines.join('\n');
}