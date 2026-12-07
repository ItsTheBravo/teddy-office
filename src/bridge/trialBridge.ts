import { isRecord } from '../core/util';
import { Bridge, BridgeError } from './bridge';

/** Bridge commands that only read: a trial may make them for real. */
export const TRIAL_READ_ONLY: ReadonlySet<string> = new Set(['check', 'mail.folders', 'mail.thread', 'mail.inbox', 'dd.options', 'dd.tickets', 'dd.ticket', 'planner.check']);

/**
 * The bridge for a trial post round: records Outlook changes (drafts, tidying) and Planner tasks instead of making
 * them, with the answers a real bridge would give; read-only calls go to the real bridge; anything else is refused.
 */
export class TrialBridge implements Bridge {
  readonly drafts: { entryId: string; body: string; replyAll: boolean }[] = [];
  readonly tidied: { entryId: string; action: string; folder: string }[] = [];
  readonly planned: { title: string; due: string | null; notes: string }[] = [];

  constructor(
    private readonly real: Bridge,
    private readonly describe: (entryId: string) => { subject: string; from: string } | undefined,
  ) {}

  async call<T>(command: string, request: Record<string, unknown>, timeoutMs?: number): Promise<T> {
    if (command === 'planner.addTask') {
      const text = (k: string) => (typeof request[k] === 'string' ? (request[k] as string) : '');
      this.planned.push({ title: text('title'), due: text('due') || null, notes: text('notes') });
      return { taskId: `trial-${this.planned.length}`, plan: text('plan'), bucket: text('bucket'), title: text('title'), due: text('due') || null, assignedTo: 'the owner' } as T;
    }
    if (command === 'mail.draft') {
      const replyTo = isRecord(request.replyTo) ? request.replyTo : {};
      const entryId = typeof replyTo.entryId === 'string' ? replyTo.entryId : '';
      this.drafts.push({ entryId, body: typeof request.body === 'string' ? request.body : '', replyAll: request.replyAll === true });
      const original = this.describe(entryId);
      return { draftId: `trial-${this.drafts.length}`, subject: `RE: ${original?.subject ?? ''}`.trim(), to: original?.from ?? '' } as T;
    }
    if (command === 'mail.tidy') {
      const entryId = typeof request.entryId === 'string' ? request.entryId : '';
      const folder = typeof request.folder === 'string' ? request.folder : '';
      this.tidied.push({ entryId, action: typeof request.action === 'string' ? request.action : '', folder });
      return { entryId, storeId: request.storeId, folder: folder || undefined } as T;
    }
    if (TRIAL_READ_ONLY.has(command)) {
      return this.real.call<T>(command, request, timeoutMs);
    }
    throw new BridgeError('input', `A trial round doesn't run ${command}.`);
  }
}
