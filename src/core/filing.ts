// Routine data drops (a weekly EPOS file, monthly actuals) need filing where the owner keeps them, not a bear: the
// office files them by itself, as the BAU register's "filing" says, and Pito's hand-off of one needs the sender's own
// ask. Pure logic, no I/O.
import { BauPiece, expand, pieceTokens } from './bau';

export interface FilingRule {
  pieceId: string;
  pieceName: string;
  /** Senders, lower case: an address, or "@domain". */
  from: string[];
  /** A * ? file name pattern. */
  pattern: string;
  /** The folder, with its templates filled in for now. */
  folder: string;
}

export interface Fileable {
  attachment: string;
  rule: FilingRule;
}

/** What the office records on an email it filed: every file of it ("routine data") or only some. */
export const DROP_ACTION = 'routine data drop: filed by the office';
export const FILED_ACTION_PREFIX = 'filed as routine data: ';

/** The register's routine data drops that say who sends them and where their files go (active pieces only). */
export function filingRules(pieces: readonly BauPiece[], now: Date): FilingRule[] {
  return pieces.flatMap((p) =>
    p.active && p.filing
      ? p.filing.files.map((f) => ({ pieceId: p.id, pieceName: p.name, from: p.filing?.from ?? [], pattern: f.pattern, folder: expand(f.folder, now, pieceTokens(p, now)) }))
      : [],
  );
}

/** A * ? pattern against a file name, ignoring case and spaces at the ends. */
export function nameMatches(name: string, pattern: string): boolean {
  const body = pattern
    .trim()
    .split('')
    .map((ch) => (ch === '*' ? '.*' : ch === '?' ? '.' : ch.replace(/[.+^${}()|[\]\\]/g, '\\$&')))
    .join('');
  return new RegExp(`^${body}$`, 'i').test(name.trim());
}

/** The sender is one of these: the same address, or an address at "@domain". */
export function senderMatches(address: string, from: readonly string[]): boolean {
  const a = address.trim().toLowerCase();
  return !!a && from.some((f) => (f.startsWith('@') ? a.endsWith(f) : a === f));
}

/** For each attachment, the first rule that files it: from one of its senders, and named like its pattern. */
export function fileablesFor(sender: string, attachments: readonly string[], rules: readonly FilingRule[]): Fileable[] {
  return attachments.flatMap((attachment) => {
    const rule = rules.find((r) => senderMatches(sender, r.from) && nameMatches(attachment, r.pattern));
    return rule ? [{ attachment, rule }] : [];
  });
}

/** What the bridge said about one file. */
export interface FiledFile {
  name: string;
  folder: string;
  saved: boolean;
  why: string;
}

/** One line per piece for the email's record and Pito's digest: what was filed where, and what was already there. */
export function filedLines(files: readonly FiledFile[], fileables: readonly Fileable[]): string[] {
  const byPiece = new Map<string, { name: string; saved: string[]; there: string[]; failed: string[] }>();
  for (const f of files) {
    const rule = fileables.find((x) => x.attachment.toLowerCase() === f.name.toLowerCase())?.rule;
    const key = rule?.pieceId ?? '';
    const entry = byPiece.get(key) ?? { name: rule ? `${rule.pieceId} ${rule.pieceName}` : 'routine data', saved: [], there: [], failed: [] };
    const where = `${f.name} in ${f.folder}`;
    if (f.saved) {
      entry.saved.push(where);
    } else if (f.why === 'already there') {
      entry.there.push(where);
    } else {
      entry.failed.push(`${f.name} (${f.why || 'not saved'})`);
    }
    byPiece.set(key, entry);
  }
  return [...byPiece.values()].map((e) =>
    [
      `${FILED_ACTION_PREFIX}${e.name}`,
      e.saved.length ? `: saved ${e.saved.join('; ')}` : '',
      e.there.length ? `${e.saved.length ? '; ' : ': '}already there, left as it was: ${e.there.join('; ')}` : '',
      e.failed.length ? `${e.saved.length || e.there.length ? '; ' : ': '}not filed: ${e.failed.join('; ')}` : '',
    ].join(''),
  );
}

/** Every attachment of the email is filed (saved now, or already there): the email is a routine data drop. */
export function wholeDrop(attachments: readonly string[], files: readonly FiledFile[]): boolean {
  const filed = new Set(files.filter((f) => f.saved || f.why === 'already there').map((f) => f.name.toLowerCase()));
  return attachments.length > 0 && attachments.every((a) => filed.has(a.toLowerCase()));
}

const words = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/**
 * Whether a hand-off quotes the sender: a passage in quotes, at least four words long, found word for word in the
 * email. A routine data drop is only handed out for something its sender asked, in their words.
 */
export function quotesSender(handoff: string, emailText: string): boolean {
  const said = ` ${words(emailText)} `;
  const quoted = handoff.match(/["“”]([^"“”]+)["“”]/g) ?? [];
  return quoted.some((q) => {
    const w = words(q);
    return w.split(' ').length >= 4 && said.includes(` ${w} `);
  });
}
