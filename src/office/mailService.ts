import { BridgeError } from '../bridge/bridge';
import { DROP_ACTION, FILED_ACTION_PREFIX, fileablesFor, filedLines, FiledFile, FilingRule, wholeDrop } from '../core/filing';
import { addFetched, digest, emptyMailIndex, FetchedMail, fetchFrom, knownSince, markSorted, MailIndex, MailIndexEntry, MailMessage, parseMailIndex, parseMailMessage, pruneMail, recordAction, ThreadNews } from '../core/mail';
import { awaitsAnswer, Pile, pileOfFolder, readOnFiling, sortingOn } from '../core/piles';
import { isOwnSummary, OWN_SUMMARY_ACTION } from '../core/summary';
import { BearConfig, Task } from '../core/types';
import { errorMessage, localDate, nowIso, truncate } from '../core/util';
import { OFFICE_FILES } from '../store/officeStore';
import { MailView } from './protocol';
import { every, ServiceHost } from './serviceHost';

interface FetchAnswer {
  messages: FetchedMail[];
  more: boolean;
  checkedAt: string;
  /** Seconds the bridge waited for Outlook to bring in new mail, after starting it. */
  waitedForSync?: number;
  inbox: { count: number; unread: number };
}

const FETCH_MAX = 40;
const FOLDER_CACHE_MS = 30 * 60_000;
/** Signature logos and pasted pictures: they don't stop an email being a routine data drop. */
const PICTURE = /\.(png|jpe?g|gif|bmp|emz|wmz)$/i;

/**
 * Pito's post round: every few minutes he walks to the post box, the bridge reads new Inbox mail through
 * hidden classic Outlook, and the new emails become one "sort the post" task for him. He then reads what he
 * needs, hands work to the other bears, saves reply drafts and tidies (if allowed). Nothing is ever sent.
 */
export class MailService {
  private index: MailIndex = emptyMailIndex();
  private round: Promise<void> | null = null;
  private folderCache: { at: number; folders: string[] } | null = null;
  private warnedNoPa = false;
  private timer: { dispose(): void } | undefined;
  private afterCheck: (() => Promise<void>) | null = null;
  private filingRules: () => FilingRule[] = () => [];

  constructor(private readonly host: ServiceHost) {}

  async load(): Promise<void> {
    this.index = parseMailIndex(await this.host.store.readJson(OFFICE_FILES.mailIndex));
  }

  start(): void {
    this.timer = every(() => this.tick(), 15_000);
  }

  dispose(): void {
    this.timer?.dispose();
  }

  /** The PA bear (home "pa"): Pito in the default office. */
  pa(): BearConfig | undefined {
    return this.host.roster().find((b) => b.home === 'pa');
  }

  view(): MailView {
    const s = this.host.settings().mail;
    const today = this.index.today.date === localDate(this.host.now()) ? this.index.today.count : 0;
    return { enabled: s.enabled, checking: this.round !== null, lastCheckedAt: this.index.lastCheckedAt, lastError: this.index.lastError, today, tidy: s.tidy };
  }

  /** Re-reads the index after a hand edit. */
  async reload(): Promise<void> {
    await this.load();
    this.host.refresh('mail');
  }

  /** Checks now whether a round is due (settings changed, or the office just opened). */
  poke(): Promise<void> {
    return this.tick();
  }

  private async tick(): Promise<void> {
    const s = this.host.settings().mail;
    if (!s.enabled || this.round || this.host.paused()) {
      return;
    }
    const last = Date.parse(this.index.lastCheckedAt ?? '') || 0;
    if (this.host.now().getTime() - last >= s.checkEveryMinutes * 60_000) {
      await this.checkNow();
    }
  }

  /** A post round now (the timer, Check Mail Now, or Pito dropped at the post box). */
  checkNow(): Promise<void> {
    if (!this.round) {
      this.round = this.doRound().finally(() => {
        this.round = null;
        this.host.refresh('mail');
      });
      this.host.refresh('mail');
    }
    return this.round;
  }

  private async doRound(): Promise<void> {
    const { store, bridge, log } = this.host;
    const s = this.host.settings().mail;
    const pa = this.pa();
    if (!s.enabled) {
      return;
    }
    if (!pa) {
      if (!this.warnedNoPa) {
        this.warnedNoPa = true;
        log.warn('Email is on, but no bear has home "pa" to sort it. Give a bear "home": "pa" in teddyOffice.bears.');
      }
      return;
    }
    this.host.event({ kind: 'mailCheck', bearId: pa.id });
    let answer: FetchAnswer;
    const since = fetchFrom(this.index, this.host.now());
    try {
      answer = await bridge.call<FetchAnswer>(
        'mail.fetch',
        {
          since,
          lookbackHours: s.firstLookbackHours,
          max: FETCH_MAX,
          knownEntryIds: knownSince(this.index, since),
          attachmentText: s.attachmentText,
          maxBodyChars: 15_000,
          maxHistoryChars: 4_000,
          maxAttachmentChars: 15_000,
          maxAttachments: 8,
        },
        240_000,
      );
    } catch (err) {
      await this.saveIndex((i) => ({ ...i, lastCheckedAt: nowIso(), lastError: errorMessage(err) }));
      this.host.event({ kind: 'mailBack', bearId: pa.id, count: 0, error: true });
      log.warn(`Pito couldn't read the post: ${errorMessage(err)}`);
      return;
    }
    let added: MailMessage[] = [];
    let own: MailMessage[] = [];
    await this.saveIndex(async (current) => {
      const merged = addFetched(current, answer.messages, localDate(this.host.now()));
      for (const message of merged.added) {
        await store.writeJson(`mail/messages/${message.id}.json`, message);
      }
      // The office's own summary email comes back into the Inbox: it's recorded, never given to Pito.
      own = merged.added.filter((m) => isOwnSummary(m));
      let index = merged.index;
      for (const m of own) {
        index = recordAction(index, m.id, OWN_SUMMARY_ACTION);
      }
      index = markSorted(
        index,
        own.map((m) => m.id),
      );
      const pruned = pruneMail(index, s.keepDays, this.host.now());
      for (const id of pruned.removed) {
        await store.removeFile(`mail/messages/${id}.json`);
      }
      added = merged.added.filter((m) => !own.includes(m));
      return { ...pruned.index, lastCheckedAt: nowIso(), lastError: null };
    });
    log.info(
      `Post round: ${added.length} new email(s)${own.length ? ` (and ${own.length} of the office's own summaries, left alone)` : ''}${answer.more ? ', with more to fetch' : ''}. Inbox: ${
        answer.inbox.unread
      } unread of ${answer.inbox.count}.${answer.waitedForSync ? ` (Waited ${answer.waitedForSync} s for Outlook to sync.)` : ''}`,
    );
    this.host.event({ kind: 'mailBack', bearId: pa.id, count: added.length });
    if (added.length > 0) {
      await this.fileDrops(added);
      await this.queueRounds(pa, added);
    }
    await this.fileOwnSummaries().catch((err: unknown) => log.warn(`Filing the office's earlier summaries: ${errorMessage(err)}`));
    if (this.afterCheck) {
      await this.afterCheck().catch((err: unknown) => log.warn(`After the post round: ${errorMessage(err)}`));
    }
    if (answer.more) {
      setTimeout(() => void this.checkNow(), 5_000);
    }
  }

  /** Runs after each look at the post (the office clears reply drafts the owner's own reply has made stale). */
  onChecked(fn: () => Promise<void>): void {
    this.afterCheck = fn;
  }

  /** Where routine data drops go (the BAU register's filing), read fresh for each round. */
  useFiling(rules: () => FilingRule[]): void {
    this.filingRules = rules;
  }

  /**
   * New email bringing a routine data drop (Kay's weekly Bannern EPOS, say): its files are saved where the owner keeps
   * them, never over another file, and the email records it, so Pito sees it's handled and hands nothing out.
   */
  private async fileDrops(added: readonly MailMessage[]): Promise<void> {
    const rules = this.filingRules();
    if (rules.length === 0) {
      return;
    }
    for (const m of added) {
      const names = m.attachments.map((a) => a.name).filter((n) => !PICTURE.test(n));
      const fileables = fileablesFor(m.from.address, names, rules);
      const entry = this.entry(m.id);
      if (fileables.length === 0 || !entry) {
        continue;
      }
      try {
        const done = await this.host.bridge.call<{ files: FiledFile[]; entryId: string }>(
          'mail.fileAttachments',
          { entryId: entry.entryId, storeId: entry.storeId, receivedAt: entry.receivedAt, subject: entry.subject, files: fileables.map((f) => ({ name: f.attachment, folder: f.rule.folder })) },
          120_000,
        );
        const lines = filedLines(done.files, fileables);
        const moved = done.entryId && done.entryId !== entry.entryId ? { entryId: done.entryId, storeId: entry.storeId } : undefined;
        for (const [i, line] of lines.entries()) {
          await this.record(m.id, line, i === 0 ? moved : undefined);
        }
        if (wholeDrop(names, done.files)) {
          await this.record(m.id, DROP_ACTION);
        }
        this.host.log.info(`${this.describe(m.id)}: ${lines.join(' ')}`);
      } catch (err) {
        this.host.log.warn(`Filing the data files in ${this.describe(m.id)}: ${errorMessage(err)}`);
      }
    }
  }

  /** A routine data drop: every file in it was filed by the office (filed now, or already there). */
  isDataDrop(id: string): boolean {
    return this.actionsOn(id).includes(DROP_ACTION);
  }

  /** What the office filed from an email, for Pito's digest; '' when it filed nothing. */
  filedNote(id: string): string {
    const actions = this.actionsOn(id);
    const lines = actions.filter((a) => a.startsWith(FILED_ACTION_PREFIX)).map((a) => a.slice(FILED_ACTION_PREFIX.length));
    if (lines.length === 0) {
      return '';
    }
    const whole = actions.includes(DROP_ACTION)
      ? ' Every file in it is routine data, now filed where it belongs: it needs no task, summary or check, unless the sender asks for something in their own words.'
      : '';
    return `Filed by the office: ${lines.join('; ')}.${whole}`;
  }

  private withFiled(id: string, text: string): string {
    const note = this.filedNote(id);
    return note ? `${text}\n${note}` : text;
  }

  /** Read-modify-write of the mail index, one at a time. */
  private async saveIndex(change: (index: MailIndex) => MailIndex | Promise<MailIndex>): Promise<void> {
    const { store } = this.host;
    await store.withFileLock(OFFICE_FILES.mailIndex, async () => {
      const current = parseMailIndex(await store.readJson(OFFICE_FILES.mailIndex));
      this.index = await change(current);
      await store.writeJson(OFFICE_FILES.mailIndex, this.index);
    });
  }

  /** New mail joins Pito's waiting post round, or starts new ones (at most maxPerRound emails each). */
  private async queueRounds(pa: BearConfig, added: MailMessage[]): Promise<void> {
    const max = this.host.settings().mail.maxPerRound;
    const news = await this.checkThreads(added.map((m) => m.id));
    const digests = new Map(added.map((m) => [m.id, this.withFiled(m.id, digest(m, news.get(m.id)))]));
    const joinable = (t: Task) => t.kind === 'mail' && !t.title.startsWith(RESORT_TITLE) && (t.refs?.mail?.length ?? 0) < max;
    const waitingNow = this.host.store.tasks.queuedFor(pa.id).find(joinable);
    for (const id of waitingNow?.refs?.mail ?? []) {
      if (!digests.has(id)) {
        const message = await this.message(id);
        digests.set(id, message ? this.withFiled(id, digest(message)) : `${id} (no longer stored)`);
      }
    }
    const now = nowIso();
    // Checked again inside the lock: the waiting round may have started in the meantime.
    await this.host.store.mutateTasks((q) => {
      let rest = added.map((m) => m.id);
      const waiting = q.queuedFor(pa.id).find((t) => joinable(t) && (t.refs?.mail ?? []).every((id) => digests.has(id)));
      if (waiting) {
        const room = max - (waiting.refs?.mail?.length ?? 0);
        const ids = [...(waiting.refs?.mail ?? []), ...rest.slice(0, room)];
        q.addMailRefs(waiting.id, rest.slice(0, room), roundTitle(ids.length), roundBody(ids, digests, this.sorting()), now);
        rest = rest.slice(room);
      }
      while (rest.length > 0) {
        const ids = rest.slice(0, max);
        q.create({ assignee: pa.id, title: roundTitle(ids.length), body: roundBody(ids, digests, this.sorting()), createdBy: pa.id, kind: 'mail', refs: { mail: ids } }, now);
        rest = rest.slice(max);
      }
    });
    this.host.queueChanged();
  }

  /**
   * Today's emails go through Pito again, with his current rules (after you change them, say): one round per
   * maxPerRound emails, each email shown with what was already done and what has happened in its thread since, so he
   * adds only what's missing. Returns how many emails.
   */
  async resortToday(notesFor: (emailId: string) => string[], describe: (action: string) => string = (a) => a): Promise<number> {
    const today = localDate(this.host.now());
    const ids = this.index.messages
      .filter((m) => m.receivedAt && localDate(new Date(m.receivedAt)) === today)
      .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt))
      .map((m) => m.id);
    return this.resortEmails(ids, notesFor, describe, `Today's emails, sorted earlier (${ids.length}). Go through them again with your current rules and add only what's missing: mostly work to hand out to the bears.`);
  }

  /**
   * These emails go through Pito again (the requests that never got going, say), each with what was already done
   * and what has happened in its thread since. Returns how many emails.
   */
  async resortEmails(ids: readonly string[], notesFor: (emailId: string) => string[], describe: (action: string) => string, intro: string): Promise<number> {
    const pa = this.pa();
    if (!pa) {
      throw new Error('No bear has home "pa" to sort the post.');
    }
    const known = ids.filter((id) => this.entry(id));
    if (known.length === 0) {
      return 0;
    }
    const news = await this.checkThreads(known);
    const blocks = new Map<string, string>();
    for (const id of known) {
      const message = await this.message(id);
      const done = [...this.actionsOn(id).map(describe), ...notesFor(id).map((n) => `briefing note "${truncate(n, 200)}"`)];
      blocks.set(id, `${message ? digest(message, news.get(id)) : `${id} (no longer stored)`}\nAlready done by the office: ${done.length ? done.join('; ') : 'nothing'}`);
    }
    const max = this.host.settings().mail.maxPerRound;
    const now = nowIso();
    await this.host.store.mutateTasks((q) => {
      for (let i = 0; i < known.length; i += max) {
        const chunk = known.slice(i, i + max);
        q.create(
          { assignee: pa.id, title: `${RESORT_TITLE}: ${chunk.length} email${chunk.length === 1 ? '' : 's'}`, body: resortBody(chunk, blocks, intro, this.sorting()), createdBy: pa.id, kind: 'mail', refs: { mail: chunk } },
          now,
        );
      }
    });
    this.host.log.info(`${pa.name} is sorting ${known.length} email(s) again with his current rules.`);
    this.host.queueChanged();
    return known.length;
  }

  /**
   * What has happened in each email's thread since it arrived (the owner's replies, others' later messages, his
   * other emails to the sender), from Sent Items and the mail folders, saved on the stored email for read_email. An
   * email the check couldn't reach gets the reason instead.
   */
  async checkThreads(ids: readonly string[]): Promise<Map<string, ThreadNews | string>> {
    const found = new Map<string, ThreadNews | string>();
    const messages = (await Promise.all(ids.map((id) => this.message(id)))).filter((m): m is MailMessage => m !== null);
    if (messages.length === 0) {
      return found;
    }
    const emails = messages.map((m) => ({
      id: m.id,
      entryId: this.entry(m.id)?.entryId ?? m.entryId,
      entryIds: [m.entryId],
      conversationId: m.conversationId,
      subject: m.subject,
      receivedAt: m.receivedAt,
      from: m.from,
    }));
    try {
      const answer = await this.host.bridge.call<{ threads: Record<string, Partial<ThreadNews>>; checkedAt: string }>('mail.thread', { emails }, THREAD_TIMEOUT_MS);
      for (const m of messages) {
        const t = answer.threads?.[m.id];
        if (!t) {
          continue;
        }
        const news: ThreadNews = { replies: t.replies ?? [], later: t.later ?? [], toSender: t.toSender ?? [], checkedAt: answer.checkedAt };
        found.set(m.id, news);
        await this.host.store.writeJson(`mail/messages/${m.id}.json`, { ...m, thread: news });
      }
    } catch (err) {
      for (const m of messages) {
        found.set(m.id, errorMessage(err));
      }
      this.host.log.warn(`Pito couldn't check Sent Items for ${messages.length} email(s): ${errorMessage(err)}`);
    }
    return found;
  }

  async message(id: string): Promise<MailMessage | null> {
    if (!/^M-\d+$/.test(id)) {
      return null;
    }
    return parseMailMessage(await this.host.store.readJson(`mail/messages/${id}.json`));
  }

  entry(id: string): MailIndexEntry | undefined {
    return this.index.messages.find((m) => m.id === id);
  }

  /** The task this email is already with, for this bear, if it's still going or done; null if none. */
  handedTo(id: string, bearName: string): string | null {
    for (const action of this.entry(id)?.actions ?? []) {
      const m = /^task (T-\d+) for (.+)$/.exec(action);
      const status = m && m[2] === bearName ? this.host.store.tasks.get(m[1])?.status : undefined;
      if (m && status && status !== 'stopped' && status !== 'failed') {
        return m[1];
      }
    }
    return null;
  }

  /** What's already been done with an email ("reply draft saved", "Data Desk ticket proposed (A-0003)"…). */
  actionsOn(id: string): readonly string[] {
    return this.entry(id)?.actions ?? [];
  }

  /** Emails received in the last `hours`, newest first (at most 60). */
  recent(hours: number): MailIndexEntry[] {
    const from = new Date(this.host.now().getTime() - hours * 3_600_000).toISOString();
    return this.index.messages
      .filter((m) => m.receivedAt >= from)
      .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
      .slice(0, 60);
  }

  /** The whole index, for the Work board. */
  all(): readonly MailIndexEntry[] {
    return this.index.messages;
  }

  async record(id: string, action: string, moved?: { entryId: string; storeId: string; folder?: string; at?: string }): Promise<void> {
    await this.saveIndex((i) => recordAction(i, id, action, moved));
  }

  /** After a post round finishes: its emails are sorted. */
  async roundFinished(task: Task, done: boolean): Promise<void> {
    if (task.kind === 'mail' && done && task.refs?.mail?.length) {
      await this.saveIndex((i) => markSorted(i, task.refs?.mail ?? []));
    }
  }

  /** Saves a reply in Outlook Drafts, and moves the email to "draft ready to check" when sorting is on. Never sends. */
  async draftReply(id: string, body: string, replyAll: boolean): Promise<{ draftId: string; subject: string; to: string }> {
    const entry = this.entry(id);
    if (!entry) {
      throw new Error(`There's no email ${id}.`);
    }
    const saved = await this.host.bridge.call<{ draftId: string; subject: string; to: string }>('mail.draft', {
      replyTo: { entryId: entry.entryId, storeId: entry.storeId },
      replyAll,
      body,
    });
    await this.record(id, `reply draft saved${replyAll ? ' (reply all)' : ''}`);
    await this.file(id, 'draftReady').catch((err: unknown) => this.host.log.warn(`${id}: the draft is saved, but the email couldn't be moved to its folder: ${errorMessage(err)}`));
    return saved;
  }

  async tidy(id: string, action: 'markRead' | 'flag' | 'move', folder: string): Promise<string> {
    const entry = this.entry(id);
    if (!entry) {
      throw new Error(`There's no email ${id}.`);
    }
    const done = await this.host.bridge.call<{ entryId: string; storeId?: string; folder?: string }>('mail.tidy', {
      entryId: entry.entryId,
      storeId: entry.storeId,
      action,
      folder,
    });
    const what = action === 'markRead' ? 'marked read' : action === 'flag' ? 'flagged' : `filed in ${done.folder ?? folder}`;
    await this.record(
      id,
      what,
      action === 'move' && done.entryId ? { entryId: done.entryId, storeId: done.storeId ?? entry.storeId, folder: done.folder ?? folder, at: nowIso() } : undefined,
    );
    return what;
  }

  /** Whether email is sorted into the owner's folders: email and tidying on, and at least one folder set. */
  sorting(): boolean {
    const s = this.host.settings().mail;
    return s.enabled && s.tidy && sortingOn(s.sortFolders);
  }

  /** The pile an email is in, from the folder the office last filed it into; null if it hasn't filed it. */
  pileOf(id: string): Pile | null {
    const filed = this.entry(id)?.filed;
    return filed ? pileOfFolder(filed.folder, this.host.settings().mail.sortFolders) : null;
  }

  /** Whether the office has filed it (or found it already gone from the Inbox). */
  isFiled(id: string): boolean {
    return this.entry(id)?.filed !== undefined;
  }

  /**
   * Files an email into a pile's folder; FYIs, noise and handled email are marked read first. Returns what was done,
   * or null when sorting or that pile is off. An email that has gone from where the office left it (the owner moved
   * or deleted it) is noted, so the office stops trying.
   */
  async file(id: string, pile: Pile): Promise<string | null> {
    const folder = this.host.settings().mail.sortFolders[pile];
    if (!this.sorting() || !folder) {
      return null;
    }
    const entry = this.entry(id);
    if (!entry) {
      throw new Error(`There's no email ${id}.`);
    }
    if (this.pileOf(id) === pile) {
      return `already in ${folder}`;
    }
    try {
      if (readOnFiling(pile) && !entry.actions.includes('marked read')) {
        await this.tidy(id, 'markRead', '');
      }
      return await this.tidy(id, 'move', folder);
    } catch (err) {
      if (err instanceof BridgeError && err.code === 'gone') {
        await this.record(id, 'gone from where the office left it (moved or deleted by the owner)', { entryId: entry.entryId, storeId: entry.storeId, folder: '', at: nowIso() });
        return 'it had already been moved or deleted, so it was left where it is';
      }
      throw err;
    }
  }

  /** Emails waiting for the owner's answer (needs action, or a draft to check), newest filed first: at most 40. */
  awaitingAnswer(): MailIndexEntry[] {
    const folders = this.host.settings().mail.sortFolders;
    return this.index.messages
      .filter((m) => m.filed && awaitsAnswer(pileOfFolder(m.filed.folder, folders)))
      .sort((a, b) => (b.filed?.at ?? '').localeCompare(a.filed?.at ?? ''))
      .slice(0, 40);
  }

  /** The office's own summaries: all but the newest go to FYI, so the Inbox keeps only the latest. Returns how many. */
  async fileOwnSummaries(): Promise<number> {
    if (!this.sorting() || !this.host.settings().mail.sortFolders.fyi) {
      return 0;
    }
    const own = this.index.messages.filter((m) => m.actions.includes(OWN_SUMMARY_ACTION) && !m.filed).sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
    let filed = 0;
    for (const m of own.slice(1)) {
      if ((await this.file(m.id, 'fyi'))?.startsWith('filed in')) {
        filed++;
      }
    }
    return filed;
  }

  /**
   * Sort My Inbox: every email still sitting in the Inbox goes through Pito again, who puts each in its folder and
   * adds only what's missing; the office's earlier summaries go to FYI. Emails older than the office's copies are
   * left where they are.
   */
  async sortInbox(notesFor: (emailId: string) => string[], describe: (action: string) => string): Promise<{ emails: number; older: number; summaries: number }> {
    if (!this.sorting()) {
      throw new Error('Sorting is off: turn on teddyOffice.mail.tidy, with folders in teddyOffice.mail.sortFolders.');
    }
    const listed = await this.host.bridge.call<{ emails: { entryId: string }[] }>('mail.inbox', { max: 300 }, 120_000);
    const byEntry = new Map(this.index.messages.map((m) => [m.entryId, m]));
    const known = listed.emails.map((e) => byEntry.get(e.entryId)).filter((m): m is MailIndexEntry => m !== undefined);
    const summaries = await this.fileOwnSummaries();
    const ids = known
      .filter((m) => !m.actions.includes(OWN_SUMMARY_ACTION))
      .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt))
      .map((m) => m.id);
    const older = listed.emails.length - known.length;
    const emails = ids.length
      ? await this.resortEmails(
          ids,
          notesFor,
          describe,
          `These ${ids.length} email(s) are still sitting in the owner's Inbox. Put each one in its folder with sort_email, and add only what's missing.`,
        )
      : 0;
    if (older > 0) {
      this.host.log.info(`Sort My Inbox: ${older} email(s) in the Inbox are older than the office's copies (or the office never fetched them), so they're left where they are.`);
    }
    return { emails, older, summaries };
  }

  async folders(): Promise<string[]> {
    if (this.folderCache && this.host.now().getTime() - this.folderCache.at < FOLDER_CACHE_MS) {
      return this.folderCache.folders;
    }
    const found = await this.host.bridge.call<{ folders: string[] }>('mail.folders', {});
    this.folderCache = { at: this.host.now().getTime(), folders: found.folders };
    return found.folders;
  }

  /** For the briefing: what Pito did with the mail since a time (not the office's own summaries). */
  sortedSince(since: string | null): MailIndexEntry[] {
    return this.index.messages.filter((m) => (!since || m.receivedAt >= since) && m.actions.length > 0 && !m.actions.includes(OWN_SUMMARY_ACTION));
  }

  describe(id: string): string {
    const e = this.entry(id);
    return e ? `${e.id} from ${truncate(e.from, 60)}: “${truncate(e.subject, 80)}”` : id;
  }
}

function roundTitle(count: number): string {
  return `Sort the post: ${count} new email${count === 1 ? '' : 's'}`;
}

/** Re-sort rounds keep their own brief: new mail never joins one. */
const RESORT_TITLE = 'Sort the post again';
/** Reading Sent Items and every mail folder back to the oldest email can take a while on a big mailbox. */
const THREAD_TIMEOUT_MS = 180_000;

const SINCE_RULE =
  "First look at \"Since it arrived\" under each email: if the owner has already sent what was asked, or someone else in the thread has done it, it's handled: create nothing for it, mark it read if tidying is on, and say \"already handled\" and what showed it. A reply that only says he'll look into it doesn't count.";

/** With sorting on, every email ends up in one of the owner's folders, so his Inbox stays empty. */
const SORT_RULE =
  'Then put every email in its folder with sort_email, once you have done what it needs: needs_action (work you handed to a bear, a Data Desk request, a reply question, or something only he can do), fyi, no_action (noise) or done (already handled). His Inbox should be empty when you finish.';

function resortBody(ids: readonly string[], blocks: ReadonlyMap<string, string>, intro: string, sorting = false): string {
  return [
    intro,
    SINCE_RULE,
    "What the office already did is listed under each email. Don't repeat it: no second note, flag, Planner task, reply question or ticket for the same thing.",
    ...(sorting ? [SORT_RULE] : []),
    '',
    ids.map((id) => blocks.get(id) ?? `${id} (no longer stored)`).join('\n\n'),
    '',
    'Finish with complete_task: one short line per email saying what you added, "already handled", or "nothing more".',
  ].join('\n');
}

function roundBody(ids: readonly string[], digests: ReadonlyMap<string, string>, sorting = false): string {
  return [
    `New emails in the owner's Inbox, oldest first (${ids.length}):`,
    '',
    ids.map((id) => digests.get(id) ?? `${id} (no longer stored)`).join('\n\n'),
    '',
    SINCE_RULE,
    'Sort the rest as your persona says: hand out the work in them so the bears start now, and log data-team requests on the Data Desk too.',
    ...(sorting ? [SORT_RULE] : []),
    'Finish with complete_task: one short line per email saying what you did with it.',
  ].join('\n');
}

/** A post round's task for these emails: the same title and brief the post box gives Pito. */
export function roundTask(ids: readonly string[], digests: ReadonlyMap<string, string>, sorting = false): { title: string; body: string } {
  return { title: roundTitle(ids.length), body: roundBody(ids, digests, sorting) };
}
