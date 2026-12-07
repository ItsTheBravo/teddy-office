import { isRecord, nowIso } from '../core/util';
import { OFFICE_FILES } from '../store/officeStore';
import { ServiceHost } from './serviceHost';

/** What the bridge says it added. */
export interface PlannerAdded {
  taskId: string;
  plan: string;
  bucket: string;
  title: string;
  due: string | null;
  assignedTo: string;
}

/** One line of planner.jsonl: a task the office added to the owner's Planner. */
export interface PlannerRecord {
  ts: string;
  bearId: string;
  taskId: string | null;
  email: string | null;
  title: string;
  due: string | null;
  plannerTaskId: string;
  plan: string;
  bucket: string;
}

/** The same action isn't added twice within this many days. */
const REPEAT_DAYS = 14;
const RECORDS_READ = 300;

export function sameAction(a: string, b: string): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return norm(a) === norm(b);
}

/**
 * the owner's own actions, added to his Planner plan (the team board in settings), assigned to him. It goes through
 * the bridge with the Data Desk's silent sign-in, so it needs the Data Desk folder. Every task added is recorded in
 * planner.jsonl; the office never changes or deletes a Planner task.
 */
export class PlannerService {
  constructor(private readonly host: ServiceHost) {}

  /** Why Pito can't add to Planner now, or null when he can. */
  unavailable(): string | null {
    const s = this.host.settings();
    if (!s.planner.enabled) {
      return 'Planner is switched off (teddyOffice.planner.enabled).';
    }
    if (!s.dataDesk.folder) {
      return 'Planner uses the Data Desk sign-in: set teddyOffice.dataDesk.folder.';
    }
    return null;
  }

  enabled(): boolean {
    return this.unavailable() === null;
  }

  where(): string {
    const s = this.host.settings().planner;
    return `"${s.plan}", bucket "${s.bucket}"`;
  }

  async records(): Promise<PlannerRecord[]> {
    const raw = await this.host.store.readJsonl(OFFICE_FILES.planner, RECORDS_READ);
    return raw.filter((r): r is PlannerRecord => isRecord(r) && typeof r.title === 'string' && typeof r.ts === 'string');
  }

  /** An earlier task with the same action, added in the last two weeks. */
  async addedBefore(title: string, now = new Date()): Promise<PlannerRecord | undefined> {
    const since = now.getTime() - REPEAT_DAYS * 86_400_000;
    return (await this.records()).find((r) => Date.parse(r.ts) >= since && sameAction(r.title, title));
  }

  async addTask(input: { title: string; due: string | null; notes: string; email: string | null; bearId: string; taskId: string | null }): Promise<PlannerAdded> {
    const why = this.unavailable();
    if (why) {
      throw new Error(why);
    }
    const s = this.host.settings();
    const added = await this.host.bridge.call<PlannerAdded>(
      'planner.addTask',
      { folder: s.dataDesk.folder, plan: s.planner.plan, bucket: s.planner.bucket, title: input.title, due: input.due ?? '', notes: input.notes },
      120_000,
    );
    const record: PlannerRecord = {
      ts: nowIso(),
      bearId: input.bearId,
      taskId: input.taskId,
      email: input.email,
      title: added.title,
      due: added.due,
      plannerTaskId: added.taskId,
      plan: added.plan,
      bucket: added.bucket,
    };
    await this.host.store.appendJsonl(OFFICE_FILES.planner, record);
    this.host.log.info(`Added "${added.title}" to Planner (${added.plan}, ${added.bucket})${added.due ? `, due ${added.due}` : ''}.`);
    return added;
  }

  /** Checks the plan and bucket in settings can be reached. */
  async check(): Promise<{ plan: string; bucket: string }> {
    const why = this.unavailable();
    if (why) {
      throw new Error(why);
    }
    const s = this.host.settings();
    return this.host.bridge.call<{ plan: string; bucket: string }>('planner.check', { folder: s.dataDesk.folder, plan: s.planner.plan, bucket: s.planner.bucket }, 120_000);
  }
}
