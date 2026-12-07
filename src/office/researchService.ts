import { isOpenAt } from '../core/hours';
import {
  arxivUrl,
  emptyResearchState,
  FEEDS,
  FeedItem,
  githubUrl,
  htmlToText,
  IdeaFeedback,
  parseFeed,
  parseGithub,
  parseResearchState,
  pickCandidates,
  recordRound,
  researchBrief,
  ResearchState,
  roundsToday,
  Source,
  Topic,
  TOPICS,
} from '../core/research';
import { BearConfig } from '../core/types';
import { errorMessage, isRecord, nowIso, truncate } from '../core/util';
import { OFFICE_FILES } from '../store/officeStore';
import { every, ServiceHost } from './serviceHost';

interface Page {
  url: string;
  ok: boolean;
  status?: number;
  text?: string;
  error?: string;
}

const USER_AGENT = 'TeddyOffice/0.1 (VS Code extension; research)';
const MAX_PAGE_CHARS = 3_000_000;
const ROUNDS_KEPT = 40;
const PAGE_TEXT = 7_000;

/**
 * Reads public web pages: with Node's fetch first, and through the Python bridge when that fails for network or
 * certificate reasons (a company proxy that inspects HTTPS is trusted by Windows but not by Node's own list).
 */
export class WebReader {
  private viaBridge = false;

  constructor(private readonly host: ServiceHost) {}

  async read(urls: readonly string[]): Promise<Page[]> {
    if (this.viaBridge) {
      return this.bridged(urls);
    }
    const pages = await Promise.all(urls.map((url) => this.direct(url)));
    // No status means the request never got an answer (certificates, proxy, DNS), as opposed to an HTTP error.
    const blocked = pages.filter((p) => !p.ok && p.status === undefined);
    if (blocked.length === 0) {
      return pages;
    }
    if (blocked.length === pages.length) {
      this.viaBridge = true;
      this.host.log.info(`Research: reading the web through the Python bridge (Windows certificates); Node's fetch said: ${blocked[0].error}`);
    }
    const retried = new Map((await this.bridged(blocked.map((p) => p.url))).map((p) => [p.url, p]));
    return pages.map((p) => retried.get(p.url) ?? p);
  }

  private async direct(url: string): Promise<Page> {
    try {
      const response = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(20_000), redirect: 'follow' });
      const text = (await response.text()).slice(0, MAX_PAGE_CHARS);
      return response.ok ? { url, ok: true, status: response.status, text } : { url, ok: false, status: response.status, error: `HTTP ${response.status}` };
    } catch (err) {
      const cause = isRecord(err) && isRecord(err.cause) ? ` (${String(err.cause.code ?? err.cause.message ?? '')})` : '';
      return { url, ok: false, error: `${errorMessage(err)}${cause}` };
    }
  }

  private async bridged(urls: readonly string[]): Promise<Page[]> {
    try {
      const got = await this.host.bridge.call<{ pages: Page[] }>('web.fetch', { urls, timeoutSeconds: 20 }, 120_000);
      return got.pages;
    } catch (err) {
      return urls.map((url) => ({ url, ok: false, error: errorMessage(err) }));
    }
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

/**
 * Beartholemew's research rounds. Every hour in your working hours (by default) he's given the new items on his
 * next topic from blogs, news feeds, arXiv and GitHub; he reads what looks useful and pins ideas for you on the
 * corkboard and in your in-tray, where one click gives an idea to a bear as a task.
 */
export class ResearchService {
  private state: ResearchState = emptyResearchState();
  private timer: { dispose(): void } | undefined;
  private starting: Promise<string> | null = null;
  private readonly web: WebReader;

  constructor(private readonly host: ServiceHost) {
    this.web = new WebReader(host);
  }

  async load(): Promise<void> {
    this.state = parseResearchState(await this.host.store.readJson(OFFICE_FILES.researchState));
  }

  start(): void {
    this.timer = every(() => this.tick(), 50_000);
  }

  dispose(): void {
    this.timer?.dispose();
  }

  /** The research bear (home "research"): Beartholemew in the default office. */
  bear(): BearConfig | undefined {
    return this.host.roster().find((b) => b.home === 'research');
  }

  poke(): Promise<void> {
    return this.tick();
  }

  private hasOpenRound(bear: BearConfig): boolean {
    return this.host.store.tasks.all().some((t) => t.assignee === bear.id && t.kind === 'research' && (t.status === 'queued' || t.status === 'in_progress'));
  }

  private async tick(): Promise<void> {
    const settings = this.host.settings();
    const s = settings.research;
    const bear = this.bear();
    if (!s.enabled || !bear || this.host.paused() || this.starting) {
      return;
    }
    const now = this.host.now();
    if (s.workingHoursOnly && !isOpenAt(now, settings.hours)) {
      return;
    }
    if (roundsToday(this.state, now) >= s.maxPerDay || this.hasOpenRound(bear)) {
      return;
    }
    const last = Date.parse(this.state.lastRoundAt ?? '') || 0;
    if (now.getTime() - last >= s.everyMinutes * 60_000) {
      await this.startRound(bear);
    }
  }

  /** Research Now: a round straight away, whatever the hour or today's count (but one at a time). */
  async runNow(): Promise<string> {
    const bear = this.bear();
    if (!bear) {
      return 'no bear has "home": "research" to do the research.';
    }
    if (!this.host.settings().research.enabled) {
      return 'research is off (teddyOffice.research.enabled).';
    }
    if (this.hasOpenRound(bear)) {
      return `${bear.name} is already on a research round.`;
    }
    return this.startRound(bear);
  }

  private startRound(bear: BearConfig): Promise<string> {
    this.starting ??= this.doStart(bear)
      .catch((err) => {
        this.host.log.warn(`Research round couldn't start: ${errorMessage(err)}`);
        return `${bear.name} couldn't start a round: ${errorMessage(err)}`;
      })
      .finally(() => {
        this.starting = null;
      });
    return this.starting;
  }

  private async doStart(bear: BearConfig): Promise<string> {
    const s = this.host.settings().research;
    const now = this.host.now();
    const topic = TOPICS[this.state.topicIndex % TOPICS.length];
    const { items, read, failed } = await this.gather(topic, now);
    const candidates = pickCandidates(items, this.state.seen, now, {});
    // The clock moves on even when there's nothing new (or nothing could be read), so a round isn't retried every
    // minute; only a round with something to read counts against the day.
    this.state = recordRound(this.state, candidates, now, candidates.length > 0);
    await this.host.store.writeJson(OFFICE_FILES.researchState, this.state);
    if (candidates.length === 0) {
      const what = read === 0 ? `couldn't read any of the sources on ${topic.name}` : `found nothing new on ${topic.name}`;
      this.host.log.info(`Research: ${bear.name} ${what}${failed.length ? ` (unreadable: ${failed.join(', ')})` : ''}.`);
      return `${bear.name} ${what}.`;
    }
    const body = researchBrief({ topic, round: roundsToday(this.state, now), maxRounds: s.maxPerDay, candidates, feedback: await this.feedback() });
    const task = await this.host.store.mutateTasks((q) =>
      q.create({ assignee: bear.id, title: `Research: ${topic.name}`, body, createdBy: bear.id, kind: 'research' }, nowIso()),
    );
    await this.saveRound(task.id, candidates);
    this.host.log.info(
      `Research: ${bear.name} has ${candidates.length} new item(s) on ${topic.name} from ${read} source(s) (${task.id})${failed.length ? `; unreadable: ${failed.join(', ')}` : ''}.`,
    );
    this.host.queueChanged();
    return `${bear.name} is reading ${candidates.length} new item(s) on ${topic.name}.`;
  }

  private async gather(topic: Topic, now: Date): Promise<{ items: FeedItem[]; read: number; failed: string[] }> {
    const feeds: Source[] = [...topic.feeds.map((id) => FEEDS[id]), ...this.host.settings().research.extraFeeds.map((url) => ({ name: hostOf(url), url }))];
    const extra = [...(topic.arxiv ? [arxivUrl(topic.arxiv)] : []), ...(topic.github ? [githubUrl(topic.github, now)] : [])];
    const pages = await this.web.read([...feeds.map((f) => f.url), ...extra]);
    const items: FeedItem[] = [];
    const failed: string[] = [];
    let read = 0;
    for (const page of pages) {
      if (!page.ok || !page.text) {
        failed.push(hostOf(page.url));
        continue;
      }
      read++;
      if (page.url.startsWith('https://export.arxiv.org/')) {
        items.push(...parseFeed(page.text, 'arXiv'));
      } else if (page.url.startsWith('https://api.github.com/')) {
        try {
          items.push(...parseGithub(JSON.parse(page.text)));
        } catch {
          failed.push('GitHub search');
        }
      } else {
        // Broad feeds are kept to the topic; the arXiv and GitHub searches already are.
        const feed = feeds.find((f) => f.url === page.url);
        items.push(...parseFeed(page.text, feed?.name ?? hostOf(page.url)).filter((i) => !topic.match || topic.match.test(`${i.title} ${i.summary}`)));
      }
    }
    return { items, read, failed };
  }

  private async feedback(): Promise<IdeaFeedback[]> {
    const raw = await this.host.store.readJsonl(OFFICE_FILES.researchFeedback, 12);
    return raw.flatMap((f) =>
      isRecord(f) && typeof f.title === 'string' && (f.verdict === 'taken' || f.verdict === 'passed') ? [{ ts: String(f.ts ?? ''), title: f.title, verdict: f.verdict }] : [],
    );
  }

  /** Each round's list, so read_source and post_idea can find item n. Keeps the last ROUNDS_KEPT rounds. */
  private async saveRound(taskId: string, candidates: readonly FeedItem[]): Promise<void> {
    await this.host.store.withFileLock(OFFICE_FILES.researchRounds, async () => {
      const raw = await this.host.store.readJson(OFFICE_FILES.researchRounds);
      const rounds = isRecord(raw) ? { ...raw } : {};
      rounds[taskId] = candidates;
      const keys = Object.keys(rounds).sort();
      for (const old of keys.slice(0, Math.max(0, keys.length - ROUNDS_KEPT))) {
        delete rounds[old];
      }
      await this.host.store.writeJson(OFFICE_FILES.researchRounds, rounds);
    });
  }

  /** Item n (from 1) of a round's list. */
  async candidate(taskId: string, n: number): Promise<FeedItem | null> {
    const raw = await this.host.store.readJson(OFFICE_FILES.researchRounds);
    const list = isRecord(raw) && Array.isArray(raw[taskId]) ? (raw[taskId] as unknown[]) : [];
    const item = Number.isInteger(n) && n >= 1 ? list[n - 1] : undefined;
    return isRecord(item) && typeof item.url === 'string' && typeof item.title === 'string' ? (item as unknown as FeedItem) : null;
  }

  /** A page's readable text. */
  async readPage(url: string): Promise<string> {
    const [page] = await this.web.read([url]);
    if (!page?.ok || !page.text) {
      throw new Error(`couldn't read ${url}: ${page?.error ?? 'no text came back'}.`);
    }
    return /^\s*[[{]/.test(page.text) ? truncate(page.text, PAGE_TEXT) : htmlToText(page.text, PAGE_TEXT);
  }
}
