import * as fs from 'fs/promises';
import * as path from 'path';
import { appendNoteEntry, estimateTokens, parseNotes } from '../core/memory';
import { isInside, resolveInWorkspace, WorkspaceRoot } from '../core/paths';
import { errorMessage, isRecord, truncate } from '../core/util';

export const READ_DEFAULT_CHARS = 12_000;
export const READ_MAX_CHARS = 30_000;
export const READ_MAX_BYTES = 2 * 1024 * 1024;
export const NOTE_MAX_CHARS = 4_000;
export const BOARD_MAX_CHARS = 500;
export const LIST_MAX_RESULTS = 200;
/** Files that look like they hold secrets: never read, wherever they are. */
export const SECRET_FILE = /^\.env(\..*)?$|\.(pem|pfx|p12|key|kdbx|ppk|keystore)$|^id_(rsa|dsa|ecdsa|ed25519)|(^|[._ -])(secrets?|tokens?|credentials?|passwords?)([._ -]|$)|msal|\.git-credentials$/i;

/** What the tools may touch. Everything that writes goes through these callbacks, which only write inside .teddy-office/. */
export interface ToolEnv {
  roots: readonly WorkspaceRoot[];
  /** Reads in the read-only folders outside the workspace, so far and at most, in this task. */
  outsideReads?: { used: number; max: number };
  findFiles(glob: string, maxResults: number): Promise<string[]>;
  readNotes(): Promise<string>;
  writeNotes(text: string): Promise<void>;
  /** Returns a message for the model; messages starting "Error:" are reported as errors. */
  handoff(to: string, title: string, body: string, email?: string, deliverable?: string): Promise<string>;
  postToBoard(message: string, to: string | null): Promise<string>;
  /** Local "YYYY-MM-DD HH:mm" for notes entries. */
  stamp(): string;
  /** Task-specific tools (email, the Data Desk), by name. */
  extra?: ReadonlyMap<string, (input: unknown) => Promise<ToolOutcome>>;
  /** What's still to do before complete_task is accepted (a post round's unsorted emails, say); null when nothing. */
  beforeComplete?: () => string | null;
  /** Council work: the office's own files (.teddy-office: logs, notes, saved query rows) are out of reach, so a
   * reviewer judges what its brief shows (the work, its files, the emails) instead of wandering through them. */
  hideOffice?: boolean;
}

/** A path inside the office's own folder. */
const OFFICE_PATH = /(^|[\\/])\.teddy-office([\\/]|$)/i;
const OFFICE_HIDDEN = "The office's own files (.teddy-office) are out of reach in council work: judge what your brief shows (the work, its files and the emails it came from).";

export interface ToolOutcome {
  text: string;
  isError?: boolean;
  /** Set by complete_task, and by ask_john_paul (with the question it ends on). */
  complete?: { result: string; needs?: string };
}

const ok = (text: string): ToolOutcome => ({ text });
const fail = (text: string): ToolOutcome => ({ text: `Error: ${text}`, isError: true });

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function int(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.floor(n))) : fallback;
}

export async function runTool(name: string, input: unknown, env: ToolEnv): Promise<ToolOutcome> {
  const args = isRecord(input) ? input : {};
  try {
    switch (name) {
      case 'read_file':
        return await readFileTool(args, env);
      case 'list_files':
        return await listFilesTool(args, env);
      case 'write_notes':
        return await writeNotesTool(args, env);
      case 'handoff': {
        const to = str(args.to).trim();
        const title = str(args.title).trim();
        const body = str(args.body).trim();
        if (!to || !title) {
          return fail('handoff needs "to" (a bear name) and "title".');
        }
        const message = await env.handoff(to, title, body, str(args.email).trim().toUpperCase() || undefined, str(args.deliverable).trim().toLowerCase() || undefined);
        return message.startsWith('Error:') ? { text: message, isError: true } : ok(message);
      }
      case 'post_to_board': {
        const message = str(args.message).trim();
        if (!message) {
          return fail('post_to_board needs a "message".');
        }
        if (message.length > BOARD_MAX_CHARS) {
          return fail(`Board posts must be under ${BOARD_MAX_CHARS} characters; put detail in your result instead.`);
        }
        const to = str(args.to).trim() || null;
        const reply = await env.postToBoard(message, to);
        return reply.startsWith('Error:') ? { text: reply, isError: true } : ok(reply);
      }
      case 'complete_task': {
        const result = str(args.result).trim();
        if (!result) {
          return fail('complete_task needs a "result": the full answer for whoever asked.');
        }
        const held = env.beforeComplete?.();
        if (held) {
          return fail(held);
        }
        return { text: 'Task marked done.', complete: { result } };
      }
      default: {
        const handler = env.extra?.get(name);
        return handler ? await handler(input) : fail(`There is no tool called "${name}".`);
      }
    }
  } catch (err) {
    return fail(`${name} failed: ${errorMessage(err)}`);
  }
}

async function readFileTool(args: Record<string, unknown>, env: ToolEnv): Promise<ToolOutcome> {
  const requested = str(args.path);
  const resolved = resolveInWorkspace(env.roots, requested);
  if (!resolved.ok) {
    return fail(resolved.error);
  }
  if (SECRET_FILE.test(path.basename(resolved.absPath))) {
    return fail(`"${resolved.relPath}" looks like it holds keys, tokens or passwords, so bears don't read it.`);
  }
  if (env.hideOffice && (OFFICE_PATH.test(resolved.relPath) || OFFICE_PATH.test(resolved.absPath))) {
    return fail(OFFICE_HIDDEN);
  }
  const outside = env.outsideReads;
  if (resolved.root.readOnly && outside) {
    if (outside.used >= outside.max) {
      return fail(`You've read ${outside.max} file${outside.max === 1 ? '' : 's'} outside the workspace in this task, the most allowed. Decide from what you have, and say what you couldn't check.`);
    }
    outside.used++;
  }
  let real: string;
  try {
    real = await fs.realpath(resolved.absPath);
  } catch {
    return fail(`There is no file at "${resolved.relPath}".`);
  }
  const realRoot = await fs.realpath(resolved.root.fsPath).catch(() => resolved.root.fsPath);
  if (!isInside(realRoot, real)) {
    return fail(`"${resolved.relPath}" links to somewhere outside the folders bears can read.`);
  }

  const stat = await fs.stat(real);
  if (stat.isDirectory()) {
    const entries = await fs.readdir(real, { withFileTypes: true });
    const names = entries
      .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
      .sort((a, b) => a.localeCompare(b))
      .slice(0, LIST_MAX_RESULTS);
    return ok(`"${resolved.relPath}" is a folder. It contains:\n${names.join('\n') || '(nothing)'}`);
  }
  if (!stat.isFile()) {
    return fail(`"${resolved.relPath}" isn't a regular file.`);
  }

  const handle = await fs.open(real, 'r');
  let buffer: Buffer;
  try {
    buffer = Buffer.alloc(Math.min(stat.size, READ_MAX_BYTES));
    await handle.read(buffer, 0, buffer.length, 0);
  } finally {
    await handle.close();
  }
  if (buffer.subarray(0, 8000).includes(0)) {
    return fail(`"${resolved.relPath}" is a binary file (for example .pbix, .xlsx or an image). Bears can only read text files.`);
  }

  const text = buffer.toString('utf8');
  const offset = int(args.offset, 0, text.length, 0);
  const maxChars = int(args.maxChars, 200, READ_MAX_CHARS, READ_DEFAULT_CHARS);
  const end = Math.min(text.length, offset + maxChars);
  const cut = stat.size > READ_MAX_BYTES ? ` Only the first ${READ_MAX_BYTES / 1024 / 1024} MB can be read.` : '';
  const header = `File: ${resolved.relPath} (${stat.size.toLocaleString('en-GB')} bytes). Characters ${offset}-${end} of ${text.length}.${cut}`;
  const more = end < text.length ? `\n\n[More follows: call read_file with offset ${end} to continue.]` : '';
  return ok(`${header}\n\n${text.slice(offset, end)}${more}`);
}

async function listFilesTool(args: Record<string, unknown>, env: ToolEnv): Promise<ToolOutcome> {
  const glob = str(args.glob).trim() || '**/*';
  if (path.isAbsolute(glob) || /^[a-zA-Z]:/.test(glob) || glob.split(/[\\/]/).includes('..')) {
    return fail('Use a workspace-relative glob such as "src/**/*.ts".');
  }
  if (env.hideOffice && OFFICE_PATH.test(glob)) {
    return fail(OFFICE_HIDDEN);
  }
  const found = await env.findFiles(glob, LIST_MAX_RESULTS);
  const files = env.hideOffice ? found.filter((f) => !OFFICE_PATH.test(f)) : found;
  if (files.length === 0) {
    return ok(`No files match "${glob}".`);
  }
  const capped = files.length >= LIST_MAX_RESULTS ? `\n[Stopped at ${LIST_MAX_RESULTS} files: use a narrower pattern.]` : '';
  return ok(`${files.length} file(s) match "${glob}":\n${files.join('\n')}${capped}`);
}

async function writeNotesTool(args: Record<string, unknown>, env: ToolEnv): Promise<ToolOutcome> {
  const text = str(args.text).trim();
  if (!text) {
    return fail('write_notes needs some "text".');
  }
  if (text.length > NOTE_MAX_CHARS) {
    return fail(`That's too long for notes (keep it under ${NOTE_MAX_CHARS} characters). Save only what's worth remembering.`);
  }
  const current = await env.readNotes();
  let next: string;
  if (args.mode === 'replace') {
    // Keep the existing title so the file still says whose notes they are.
    const title = parseNotes(current).title;
    next = /^#\s/.test(text) || !title ? text : `${title}\n\n${text}`;
  } else {
    next = appendNoteEntry(current, text, env.stamp());
  }
  await env.writeNotes(next);
  return ok(`Saved. Your notes are now about ${estimateTokens(next)} tokens.`);
}

/** Short, friendly status text for the speech bubble while a tool runs. */
export function describeToolCall(name: string, input: unknown): string {
  const args = isRecord(input) ? input : {};
  switch (name) {
    case 'read_file':
      return `Reading ${truncate(path.basename(str(args.path)) || 'a file', 40)}…`;
    case 'list_files':
      return `Looking for ${truncate(str(args.glob) || 'files', 40)}…`;
    case 'write_notes':
      return 'Jotting in my notes…';
    case 'handoff':
      return `Passing “${truncate(str(args.title), 40)}” to ${str(args.to) || 'a colleague'}…`;
    case 'post_to_board':
      return 'Pinning a note to the board…';
    case 'complete_task':
      return 'Wrapping up…';
    case 'read_email':
      return `Reading ${str(args.id) || 'an email'}…`;
    case 'draft_reply':
      return `Drafting a reply to ${str(args.id) || 'an email'}…`;
    case 'tidy_email':
      return args.action === 'move' ? `Filing ${str(args.id)}…` : args.action === 'flag' ? `Flagging ${str(args.id)}…` : `Marking ${str(args.id)} read…`;
    case 'list_mail_folders':
      return 'Checking the folders…';
    case 'note_for_briefing':
      return 'Noting that for the briefing…';
    case 'propose_data_desk_ticket':
      return 'Writing up a Data Desk ticket for your OK…';
    case 'read_ticket':
      return 'Reading the ticket…';
    case 'propose_ticket_action':
      return 'Drafting a ticket update for your OK…';
    case 'list_emails':
      return 'Looking through the post…';
    case 'read_source':
      return `Reading item ${typeof args.n === 'number' ? args.n : ''}…`.replace(' …', '…');
    case 'post_idea':
      return 'Pinning an idea on the corkboard…';
    default:
      return `Using ${name}…`;
  }
}

/** One-line summary of a tool call for log.jsonl. */
export function summarizeToolCall(name: string, input: unknown, outcome: ToolOutcome): string {
  const args = isRecord(input) ? input : {};
  const detail =
    name === 'read_file'
      ? str(args.path)
      : name === 'list_files'
        ? str(args.glob)
        : name === 'handoff'
          ? `${str(args.to)}: ${str(args.title)}${str(args.email) ? ` (${str(args.email)})` : ''}`
          : name === 'post_to_board'
            ? str(args.message)
            : name === 'read_email' || name === 'draft_reply'
              ? str(args.id)
              : name === 'tidy_email'
                ? `${str(args.id)} ${str(args.action)}${str(args.folder) ? ` ${str(args.folder)}` : ''}`
                : name === 'propose_ticket_action'
                  ? str(args.action)
                  : name === 'propose_data_desk_ticket'
                    ? str(args.title)
                    : name === 'note_for_briefing'
                      ? `${str(args.email) ? `${str(args.email)}: ` : ''}${truncate(str(args.text), 120)}`
                      : name === 'read_source'
                        ? `item ${typeof args.n === 'number' ? args.n : '?'}`
                        : name === 'post_idea'
                          ? `${str(args.title)} (for ${str(args.forBear)})`
                          : '';
  const status = outcome.isError ? ` -> ${truncate(outcome.text, 160)}` : '';
  return truncate(`${name}${detail ? ` ${detail}` : ''}${status}`, 300);
}
