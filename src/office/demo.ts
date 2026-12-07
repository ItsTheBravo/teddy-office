// Demo mode: fake statuses, board posts and events so you can watch every animation without calling Copilot.
// Nothing here is written to disk.
import { BearStatus } from '../core/types';
import { BearView, BoardItemView, OfficeEvent } from './protocol';

interface Line {
  status: BearStatus;
  text: string;
}

const ROLE_LINES: { match: RegExp; lines: Line[] }[] = [
  {
    match: /data|dax|power ?bi|power query|analyst/i,
    lines: [
      { status: 'thinking', text: "Why doesn't this total add up to the rows above it?" },
      { status: 'working', text: 'Rewriting [Sales LY] with DATEADD over the marked date table…' },
      { status: 'working', text: 'Profiling the store list in Power Query: three duplicate store IDs.' },
      { status: 'waiting', text: 'Which week should the comparison start from?' },
      { status: 'error', text: 'Circular dependency in [Margin %]! Untangling it…' },
    ],
  },
  {
    match: /present|slide|deck/i,
    lines: [
      { status: 'thinking', text: 'What is the one thing the audience should remember?' },
      { status: 'working', text: 'Drafting slide 3: "Availability up 4 points since May".' },
      { status: 'working', text: 'A slope chart beats a pie chart here.' },
      { status: 'waiting', text: 'Can I have the Q3 margin figure before I go on?' },
      { status: 'error', text: 'Seventeen bullets on one slide. That cannot be right.' },
    ],
  },
  {
    match: /review|code/i,
    lines: [
      { status: 'thinking', text: 'Is this error swallowed on purpose?' },
      { status: 'working', text: 'refresh.py line 88 opens a file and never closes it.' },
      { status: 'working', text: 'Writing up two high and three low findings…' },
      { status: 'waiting', text: 'Is the hard-coded path on line 12 intentional?' },
      { status: 'error', text: 'This function is 400 lines long. I need a sit down.' },
    ],
  },
];

const GENERIC: Line[] = [
  { status: 'thinking', text: 'Hmm, where to start…' },
  { status: 'working', text: 'Reading the brief…' },
  { status: 'working', text: 'Typing up the answer…' },
  { status: 'waiting', text: 'Could you check this before I carry on?' },
  { status: 'error', text: 'Oh dear, that file is binary.' },
];

const CALM: Line[] = [
  { status: 'idle', text: 'All done. Ready for the next one.' },
  { status: 'sleeping', text: 'Zzz… honey… zzz…' },
];

/** The order each bear walks through, so every state (and animation) comes round. */
const SEQUENCE: BearStatus[] = ['working', 'thinking', 'waiting', 'working', 'error', 'idle', 'sleeping'];

const BOARD_LINES = [
  'Numbers are ready for the deck: availability up 4 points.',
  'Could you check this measure handles blanks?',
  'Slide outline drafted; three charts need data.',
  'Reviewed the refresh script: two fixes suggested.',
  'Margin by banner, please, for slide 4.',
];

function linesFor(role: string): Line[] {
  return ROLE_LINES.find((r) => r.match.test(role))?.lines ?? GENERIC;
}

export class DemoDriver {
  private timer: ReturnType<typeof setInterval> | undefined;
  private tick = 0;
  private readonly positions = new Map<string, number>();
  private readonly overrides = new Map<string, { status: BearStatus; statusText: string; step: number }>();
  private readonly fakeBoard: BoardItemView[] = [];

  constructor(
    private readonly onChange: () => void,
    private readonly onEvent: (e: OfficeEvent) => void = () => undefined,
  ) {}

  get active(): boolean {
    return this.timer !== undefined;
  }

  start(getBears: () => BearView[]): void {
    if (this.timer) {
      return;
    }
    this.tick = 0;
    // Spread the bears out along the sequence so they start in different states.
    getBears().forEach((bear, i) => {
      this.positions.set(bear.id, (i * 2) % SEQUENCE.length);
      this.show(bear);
    });
    this.timer = setInterval(() => this.step(getBears()), 1800);
    this.onChange();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
    }
    this.timer = undefined;
    this.positions.clear();
    this.overrides.clear();
    this.fakeBoard.length = 0;
    this.onChange();
  }

  /** Overlays the fake status on a real bear view. */
  applyBear(view: BearView): BearView {
    const o = this.overrides.get(view.id);
    if (!this.active || !o) {
      return view;
    }
    const busy = o.status === 'thinking' || o.status === 'working';
    return {
      ...view,
      status: o.status,
      statusText: o.statusText,
      held: false,
      heldTask: null,
      run: busy ? { steps: o.step, maxSteps: 8, tokens: o.step * 1800, maxTokens: 20000 } : null,
    };
  }

  applyBoard(real: BoardItemView[]): BoardItemView[] {
    return this.active ? [...real, ...this.fakeBoard].slice(-30) : real;
  }

  private step(bears: BearView[]): void {
    if (bears.length === 0) {
      return;
    }
    this.tick++;
    const index = this.tick % bears.length;
    const bear = bears[index];
    const before = this.overrides.get(bear.id)?.status;
    this.positions.set(bear.id, ((this.positions.get(bear.id) ?? index) + 1) % SEQUENCE.length);
    this.show(bear);
    const after = this.overrides.get(bear.id)?.status;
    if (after === 'working' && before !== 'working' && before !== 'thinking') {
      this.onEvent({ kind: 'taskStarted', bearId: bear.id, title: 'Demo task', createdBy: 'you' });
    } else if (after === 'idle' && (before === 'working' || before === 'thinking' || before === 'error')) {
      this.onEvent({ kind: 'taskEnded', bearId: bear.id, title: 'Demo task', outcome: 'done', createdBy: 'you' });
    }
    if (bears.length > 1 && this.tick % 4 === 0) {
      const from = bears[index];
      const to = bears[(index + 1) % bears.length];
      const text = BOARD_LINES[(this.tick / 4) % BOARD_LINES.length];
      this.fakeBoard.push({
        id: `demo-${this.tick}`,
        ts: new Date().toISOString(),
        from: { id: from.id, name: from.name, fur: from.fur },
        to: { id: to.id, name: to.name, fur: to.fur },
        text,
        kind: this.tick % 12 === 0 ? 'done' : 'handoff',
        taskId: null,
      });
      if (this.fakeBoard.length > 12) {
        this.fakeBoard.shift();
      }
      this.onEvent({ kind: this.tick % 12 === 0 ? 'post' : 'handoff', bearId: from.id, otherId: to.id, title: text });
    }
    this.onChange();
  }

  private show(bear: BearView): void {
    const position = this.positions.get(bear.id) ?? 0;
    const status = SEQUENCE[position];
    const pool = [...linesFor(bear.role), ...CALM].filter((l) => l.status === status);
    const line = pool[(this.tick + position) % pool.length] ?? { status, text: '' };
    const previous = this.overrides.get(bear.id);
    this.overrides.set(bear.id, { status, statusText: line.text, step: Math.min(8, (previous?.step ?? 0) + 1) });
  }
}
