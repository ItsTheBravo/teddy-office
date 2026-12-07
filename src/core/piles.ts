import { ThreadNews } from './mail';
import { isRecord } from './util';

/**
 * the owner's Inbox folders: every email ends up in one, so the Inbox itself stays empty. Pito picks the pile when
 * he sorts an email; the office moves it to "draft ready" when it saves a reply draft, and to "done" once he answers.
 */
export const PILES = ['needsAction', 'draftReady', 'fyi', 'noAction', 'done'] as const;
export type Pile = (typeof PILES)[number];
export type PileFolders = Record<Pile, string>;

/** The folders the owner set up on 9 Nov 2026. */
export const DEFAULT_PILE_FOLDERS: PileFolders = {
  needsAction: 'Inbox/Needs Action',
  draftReady: 'Inbox/Draft Ready',
  fyi: 'Inbox/FYI',
  noAction: 'Inbox/No Action',
  done: 'Inbox/Done',
};

export const PILE_NAMES: Record<Pile, string> = {
  needsAction: 'needs action',
  draftReady: 'draft ready to check',
  fyi: 'FYI',
  noAction: 'no action needed',
  done: 'done',
};

/** The piles Pito chooses from (sort_email); "draft ready" is the office's own, when it saves a reply draft. */
export const SORT_CHOICES = { needs_action: 'needsAction', fyi: 'fyi', no_action: 'noAction', done: 'done' } as const satisfies Record<string, Pile>;
export type SortChoice = keyof typeof SORT_CHOICES;

/** The settings' folders, with the default for any pile not given; "" switches that pile off (it stays in the Inbox). */
export function parsePileFolders(raw: unknown): PileFolders {
  const given = isRecord(raw) ? raw : {};
  const out = { ...DEFAULT_PILE_FOLDERS };
  for (const pile of PILES) {
    const v = given[pile];
    if (typeof v === 'string') {
      out[pile] = v.trim();
    }
  }
  return out;
}

/** Whether there's anywhere to sort into. */
export function sortingOn(folders: PileFolders): boolean {
  return PILES.some((p) => folders[p] !== '');
}

const normFolder = (path: string): string =>
  path
    .split(/[\\/]+/)
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean)
    .join('/');

/** Which pile a folder is ("Inbox/FYI" is fyi), or null for any other folder. */
export function pileOfFolder(folder: string, folders: PileFolders): Pile | null {
  const wanted = normFolder(folder);
  if (!wanted) {
    return null;
  }
  return PILES.find((p) => folders[p] !== '' && normFolder(folders[p]) === wanted) ?? null;
}

/** FYIs, noise and handled email are marked read as they're filed; what needs action keeps its unread mark. */
export function readOnFiling(pile: Pile): boolean {
  return pile === 'fyi' || pile === 'noAction' || pile === 'done';
}

/** Piles the office watches for the owner's answer: an email in one moves to "done" once he replies after it got there. */
export function awaitsAnswer(pile: Pile | null): boolean {
  return pile === 'needsAction' || pile === 'draftReady';
}

/** the owner's first reply in the thread after a time (ISO), from the thread check; null if none. */
export function answeredSince(news: ThreadNews | string | undefined, since: string): ThreadNews['replies'][number] | null {
  if (!news || typeof news === 'string') {
    return null;
  }
  const from = Date.parse(since);
  return news.replies.find((r) => r.at && Number.isFinite(from) && Date.parse(r.at) > from) ?? null;
}
