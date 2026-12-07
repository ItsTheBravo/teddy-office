// Beartholemew's research rounds: where he looks, how a feed is read, what he's shown and what he's seen before.
// Pure logic, no I/O: the research service fetches, this file makes sense of what comes back.
import { isRecord, localDate, oneLine, truncate } from './util';

export interface Source {
  name: string;
  url: string;
}

/** Public feeds with no key or sign-in, all checked from this PC on 6 Nov 2026. */
export const FEEDS: Record<string, Source> = {
  powerbi: { name: 'Power BI blog', url: 'https://powerbi.microsoft.com/en-us/blog/feed/' },
  fabric: { name: 'Microsoft Fabric blog', url: 'https://blog.fabric.microsoft.com/en-us/blog/feed/' },
  sqlbi: { name: 'SQLBI', url: 'https://www.sqlbi.com/feed/' },
  excel: { name: 'Microsoft Excel blog', url: 'https://techcommunity.microsoft.com/t5/s/gxcuf89792/rss/board?board.id=ExcelBlog' },
  powerautomate: { name: 'Power Automate blog', url: 'https://powerautomate.microsoft.com/en-us/blog/feed/' },
  github: { name: 'The GitHub blog', url: 'https://github.blog/feed/' },
  willison: { name: 'Simon Willison', url: 'https://simonwillison.net/atom/everything/' },
  msresearch: { name: 'Microsoft Research blog', url: 'https://www.microsoft.com/en-us/research/feed/' },
  checkout: { name: 'Checkout (Ireland)', url: 'https://www.checkout.ie/feed' },
  shelflife: { name: 'ShelfLife (Ireland)', url: 'https://www.shelflife.ie/feed/' },
  retailgazette: { name: 'Retail Gazette', url: 'https://www.retailgazette.co.uk/feed/' },
  retaildive: { name: 'Retail Dive', url: 'https://www.retaildive.com/feeds/news/' },
  grocerydive: { name: 'Grocery Dive', url: 'https://www.grocerydive.com/feeds/news/' },
};

export interface Topic {
  id: string;
  name: string;
  feeds: (keyof typeof FEEDS)[];
  /** Keeps only items about this (title or summary), for broad feeds. */
  match?: RegExp;
  /** An arXiv search (export.arxiv.org API syntax). */
  arxiv?: string;
  /** A GitHub repository search; {since} becomes a date about six weeks back. */
  github?: string;
}

/** His topics, in the order he works through them, one per round. */
export const TOPICS: Topic[] = [
  { id: 'powerbi', name: 'Power BI and Microsoft Fabric', feeds: ['powerbi', 'fabric', 'sqlbi'], github: '"power bi" in:name,description pushed:>{since} stars:>20' },
  {
    id: 'retail',
    name: 'Retail and FMCG data (EPOS, field execution, image recognition)',
    feeds: ['checkout', 'shelflife', 'grocerydive', 'retaildive', 'retailgazette'],
    match: /\b(data|insight|analytic|epos|loyalty|shelf|planogram|promotion|price|pricing|range|sales|forecast|ai|technology|digital|retail media|merchandis|field|scan|image|availability)/i,
    arxiv: '(abs:retail OR abs:grocery) AND (abs:shelf OR abs:"point of sale" OR abs:planogram OR abs:"demand forecasting" OR abs:"product recognition")',
  },
  {
    id: 'ai',
    name: 'AI in analytics',
    feeds: ['msresearch', 'willison', 'fabric'],
    match: /\b(data|analytic|analysis|insight|sql|table|spreadsheet|chart|report|agent|copilot|llm|model)/i,
    arxiv: 'abs:"business intelligence" OR (abs:"data analysis" AND abs:"language model") OR abs:"text-to-SQL"',
  },
  {
    id: 'automation',
    name: 'Automation and agents',
    feeds: ['powerautomate', 'github', 'willison'],
    match: /\b(automat|agent|workflow|copilot|mcp|script|python|actions|bot)/i,
    github: 'agent automation in:description pushed:>{since} stars:>500',
  },
  { id: 'excel', name: 'Excel', feeds: ['excel', 'sqlbi'], match: /\b(excel|power query|formula|lambda|pivot|copilot|python in excel|spreadsheet)/i },
  {
    id: 'productivity',
    name: 'Productivity and efficiency',
    feeds: ['github', 'willison', 'powerautomate', 'excel'],
    match: /\b(productiv|efficien|faster|save time|workflow|automat|copilot|tip)/i,
  },
  {
    id: 'clients',
    name: 'Client management and field execution',
    feeds: ['checkout', 'shelflife', 'grocerydive', 'retaildive'],
    match: /\b(supplier|brand|retailer|category|promotion|merchandis|store|field|execution|partnership|range review|listing|availability|insight)/i,
  },
];

export interface FeedItem {
  source: string;
  title: string;
  url: string;
  /** ISO time, or null if the feed didn't say. */
  published: string | null;
  summary: string;
}

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', ndash: '–', mdash: '—',
  rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', bull: '•', middot: '·', copy: '©', reg: '®', trade: '™', euro: '€', pound: '£',
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === '#') {
      const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : whole;
    }
    return ENTITIES[code.toLowerCase()] ?? whole;
  });
}

function unwrap(text: string): string {
  return text.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
}

/** Tags out, entities decoded, white space collapsed. */
export function plainText(html: string): string {
  return oneLine(decodeEntities(unwrap(html).replace(/<[^>]*>/g, ' ')));
}

function tag(block: string, name: string): string | null {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i').exec(block);
  return m ? unwrap(m[1]) : null;
}

function linkOf(block: string): string | null {
  const text = tag(block, 'link');
  if (text && /^\s*https?:\/\//i.test(text)) {
    return decodeEntities(text.trim());
  }
  let fallback: string | null = null;
  for (const m of block.matchAll(/<link\b([^>]*?)\/?>/gi)) {
    const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(m[1])?.[1];
    const rel = /\brel\s*=\s*["']([^"']+)["']/i.exec(m[1])?.[1];
    if (!href) {
      continue;
    }
    if (!rel || rel === 'alternate') {
      return decodeEntities(href);
    }
    fallback ??= decodeEntities(href);
  }
  const id = tag(block, 'id') ?? tag(block, 'guid');
  return id && /^\s*https?:\/\//i.test(id) ? id.trim() : fallback;
}

function isoOf(text: string | null): string | null {
  if (!text) {
    return null;
  }
  const t = Date.parse(text.trim());
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

/** Items from an RSS 2.0 or Atom feed (arXiv's API answers in Atom too). */
export function parseFeed(xml: string, source: string): FeedItem[] {
  const blocks = [...xml.matchAll(/<(item|entry)\b[\s\S]*?<\/\1>/gi)].map((m) => m[0]);
  const items: FeedItem[] = [];
  for (const block of blocks) {
    const title = plainText(tag(block, 'title') ?? '');
    const url = linkOf(block);
    if (!title || !url) {
      continue;
    }
    const summary = plainText(tag(block, 'description') ?? tag(block, 'summary') ?? tag(block, 'content:encoded') ?? tag(block, 'content') ?? '');
    const published = isoOf(tag(block, 'pubDate') ?? tag(block, 'published') ?? tag(block, 'dc:date') ?? tag(block, 'updated'));
    items.push({ source, title: truncate(title, 200), url, published, summary: truncate(summary, 600) });
  }
  return items;
}

/** Repositories from a GitHub search answer. */
export function parseGithub(json: unknown, source = 'GitHub'): FeedItem[] {
  const list = isRecord(json) && Array.isArray(json.items) ? json.items : [];
  return list.flatMap((r) => {
    if (!isRecord(r) || typeof r.full_name !== 'string' || typeof r.html_url !== 'string') {
      return [];
    }
    const stars = typeof r.stargazers_count === 'number' ? ` · ${r.stargazers_count.toLocaleString('en-GB')} stars` : '';
    return [
      {
        source,
        title: `${r.full_name}${stars}`,
        url: r.html_url,
        published: isoOf(typeof r.pushed_at === 'string' ? r.pushed_at : null),
        summary: truncate(oneLine(typeof r.description === 'string' ? r.description : ''), 600),
      },
    ];
  });
}

export function arxivUrl(query: string, max = 8): string {
  return `https://export.arxiv.org/api/query?search_query=${encodeURIComponent(query)}&sortBy=submittedDate&sortOrder=descending&max_results=${max}`;
}

export function githubUrl(query: string, now: Date): string {
  const since = new Date(now.getTime() - 42 * 86_400_000).toISOString().slice(0, 10);
  return `https://api.github.com/search/repositories?q=${encodeURIComponent(query.replace('{since}', since))}&sort=stars&order=desc&per_page=6`;
}

/** Ignores tracking bits, so the same article seen twice counts once. */
export function urlKey(url: string): string {
  try {
    const u = new URL(url);
    for (const p of [...u.searchParams.keys()]) {
      if (/^(utm_|ocid$|cmp$|fbclid$|gclid$)/i.test(p)) {
        u.searchParams.delete(p);
      }
    }
    u.hash = '';
    return u.toString().replace(/\/$/, '').toLowerCase();
  } catch {
    return url.trim().toLowerCase();
  }
}

/**
 * What he's shown this round: items he hasn't seen, on the topic, no older than maxAgeDays (when dated), newest
 * first, at most perSource from any one source and max in all.
 */
export function pickCandidates(
  items: readonly FeedItem[],
  seen: Readonly<Record<string, string>>,
  now: Date,
  opts: { max?: number; perSource?: number; maxAgeDays?: number; match?: RegExp } = {},
): FeedItem[] {
  const max = opts.max ?? 12;
  const perSource = opts.perSource ?? 4;
  const oldest = now.getTime() - (opts.maxAgeDays ?? 30) * 86_400_000;
  const keys = new Set<string>();
  const fresh = items.filter((item) => {
    const key = urlKey(item.url);
    if (seen[key] || keys.has(key)) {
      return false;
    }
    keys.add(key);
    if (item.published && Date.parse(item.published) < oldest) {
      return false;
    }
    return !opts.match || opts.match.test(`${item.title} ${item.summary}`);
  });
  fresh.sort((a, b) => (b.published ?? '').localeCompare(a.published ?? ''));
  const perCount = new Map<string, number>();
  const picked: FeedItem[] = [];
  for (const item of fresh) {
    const n = perCount.get(item.source) ?? 0;
    if (n >= perSource) {
      continue;
    }
    perCount.set(item.source, n + 1);
    picked.push(item);
    if (picked.length >= max) {
      break;
    }
  }
  return picked;
}

export interface ResearchState {
  version: 1;
  lastRoundAt: string | null;
  today: { date: string; count: number };
  /** The next topic, as an index into TOPICS. */
  topicIndex: number;
  /** urlKey → when he was first shown it. */
  seen: Record<string, string>;
}

export function emptyResearchState(): ResearchState {
  return { version: 1, lastRoundAt: null, today: { date: '', count: 0 }, topicIndex: 0, seen: {} };
}

export function parseResearchState(raw: unknown): ResearchState {
  if (!isRecord(raw)) {
    return emptyResearchState();
  }
  const today = isRecord(raw.today) && typeof raw.today.date === 'string' && typeof raw.today.count === 'number' ? { date: raw.today.date, count: raw.today.count } : { date: '', count: 0 };
  const seen: Record<string, string> = {};
  if (isRecord(raw.seen)) {
    for (const [k, v] of Object.entries(raw.seen)) {
      if (typeof v === 'string') {
        seen[k] = v;
      }
    }
  }
  return {
    version: 1,
    lastRoundAt: typeof raw.lastRoundAt === 'string' ? raw.lastRoundAt : null,
    today,
    topicIndex: typeof raw.topicIndex === 'number' && raw.topicIndex >= 0 ? Math.floor(raw.topicIndex) : 0,
    seen,
  };
}

/** Records a round: shown items are seen, the topic moves on, today's count goes up. Old "seen" entries go after 60 days. */
export function recordRound(state: ResearchState, shown: readonly FeedItem[], now: Date, counted: boolean): ResearchState {
  const nowIso = now.toISOString();
  const cutoff = new Date(now.getTime() - 60 * 86_400_000).toISOString();
  const seen: Record<string, string> = {};
  for (const [k, v] of Object.entries(state.seen)) {
    if (v >= cutoff) {
      seen[k] = v;
    }
  }
  for (const item of shown) {
    seen[urlKey(item.url)] ??= nowIso;
  }
  const date = localDate(now);
  const count = (state.today.date === date ? state.today.count : 0) + (counted ? 1 : 0);
  return { version: 1, lastRoundAt: nowIso, today: { date, count }, topicIndex: (state.topicIndex + 1) % TOPICS.length, seen };
}

export function roundsToday(state: ResearchState, now: Date): number {
  return state.today.date === localDate(now) ? state.today.count : 0;
}

export interface IdeaFeedback {
  ts: string;
  title: string;
  verdict: 'taken' | 'passed';
}

/** The brief for a research round. */
export function researchBrief(input: { topic: Topic; round: number; maxRounds: number; candidates: readonly FeedItem[]; feedback: readonly IdeaFeedback[] }): string {
  const lines: string[] = [`Research round ${input.round} of up to ${input.maxRounds} today. Topic: ${input.topic.name}.`];
  const taken = input.feedback.filter((f) => f.verdict === 'taken').map((f) => `"${truncate(f.title, 80)}"`);
  const passed = input.feedback.filter((f) => f.verdict === 'passed').map((f) => `"${truncate(f.title, 80)}"`);
  if (taken.length || passed.length) {
    lines.push('', 'What the owner made of your recent ideas:');
    if (taken.length) {
      lines.push(`- Turned into tasks: ${taken.join(', ')}`);
    }
    if (passed.length) {
      lines.push(`- Not for him: ${passed.join(', ')}`);
    }
  }
  lines.push('', `New items (${input.candidates.length}), newest first:`);
  input.candidates.forEach((c, i) => {
    const when = c.published ? ` · ${c.published.slice(0, 10)}` : '';
    lines.push(`${i + 1}. [${c.source}${when}] ${c.title}`);
    if (c.summary) {
      lines.push(`   ${truncate(c.summary, 300)}`);
    }
  });
  lines.push(
    '',
    'Pick at most two that could genuinely help the owner\'s work soon. Read an item with read_source (its number) before you post an idea about it, and post each idea with post_idea. If none is worth his time, say so in complete_task: that\'s fine.',
  );
  return lines.join('\n');
}

/** Readable text from a web page: scripts, styles and page furniture out, the article (if marked) kept. */
export function htmlToText(html: string, max = 7000): string {
  let body = html.replace(/<(script|style|noscript|svg|nav|header|footer|form|aside)\b[\s\S]*?<\/\1>/gi, ' ');
  const article = /<article\b[\s\S]*?<\/article>/i.exec(body)?.[0] ?? /<main\b[\s\S]*?<\/main>/i.exec(body)?.[0];
  if (article && article.length > 500) {
    body = article;
  }
  const text = decodeEntities(
    body
      .replace(/<(br|\/p|\/li|\/h[1-6]|\/div|\/tr|\/section)\b[^>]*>/gi, '\n')
      .replace(/<li\b[^>]*>/gi, '\n- ')
      .replace(/<[^>]*>/g, ' '),
  )
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
  return truncate(text, max);
}
