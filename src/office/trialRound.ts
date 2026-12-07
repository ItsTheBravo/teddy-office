import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { ModelService } from '../agent/models';
import { Bridge } from '../bridge/bridge';
import { TrialBridge } from '../bridge/trialBridge';
import { Settings } from '../config';
import { ApprovalBook } from '../core/approvals';
import { digest, MailIndexEntry, parseMailIndex } from '../core/mail';
import { WorkspaceRoot } from '../core/paths';
import { TrialEmail, TrialFindings } from '../core/trial';
import { BearConfig, Task } from '../core/types';
import { isRecord, localDate, nowIso } from '../core/util';
import { OFFICE_DIR, OFFICE_FILES, OfficeStore } from '../store/officeStore';
import { ApprovalService } from './approvalService';
import { BauService } from './bauService';
import { CouncilService } from './councilService';
import { DataDeskService } from './dataDeskService';
import { MailService, roundTask } from './mailService';
import { Phase2 } from './officeTools';
import { PlannerService } from './plannerService';
import { PlanService } from './planService';
import { ResearchService } from './researchService';
import { ServiceHost, ServiceLogger } from './serviceHost';
import { SummaryService } from './summaryService';
import { TaskRunner } from './taskRunner';

/** What a trial needs from the live office. Nothing here is written to, except through the read-only bridge. */
export interface TrialDeps {
  live: OfficeStore;
  bridge: Bridge;
  log: ServiceLogger;
  models: ModelService;
  access: vscode.LanguageModelAccessInformation;
  jsonOnlyModels: Set<string>;
  settings(): Settings;
  roster(): readonly BearConfig[];
  nameOf(id: string | null): string;
  dailyUsed(): number;
  newWorkStatus(): 'queued' | 'proposed';
  roots(): WorkspaceRoot[];
  findFiles(glob: string, maxResults: number): Promise<string[]>;
  shuttingDown(): boolean;
}

export interface TrialRequest {
  emails: readonly string[];
  /** A model for this trial only; empty for the PA's own. */
  model: string;
}

/**
 * Runs Pito's post round on stored emails in a throwaway copy of the office (personas, notes and stored email),
 * with the real model and the same runner and tools as a live round. Drafts and tidying are recorded by
 * TrialBridge instead of reaching Outlook; hand-offs, tickets and notes land in the copy, which is deleted after.
 */
export async function runTrialRound(deps: TrialDeps, request: TrialRequest, token: vscode.CancellationToken): Promise<TrialFindings> {
  const pa = deps.roster().find((b) => b.home === 'pa');
  if (!pa) {
    throw new Error('No bear has home "pa" to sort the post. Give one "home": "pa" in teddyOffice.bears.');
  }
  const liveIndex = parseMailIndex(await deps.live.readJson(OFFICE_FILES.mailIndex));
  const wanted = new Set(request.emails.map((id) => id.trim().toUpperCase()));
  const chosen = liveIndex.messages.filter((m) => wanted.has(m.id)).sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
  if (chosen.length === 0) {
    throw new Error(`None of those emails is stored (${[...wanted].join(', ') || 'none given'}). Emails are kept for ${deps.settings().mail.keepDays} days.`);
  }
  const ids = chosen.map((m) => m.id);

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'teddy-office-trial-'));
  try {
    const store = await makeSandbox(deps, dir, ids);
    const byEntry = new Map<string, MailIndexEntry>(chosen.map((m) => [m.entryId, m]));
    const bridge = new TrialBridge(deps.bridge, (entryId) => {
      const m = byEntry.get(entryId);
      return m ? { subject: m.subject, from: m.from } : undefined;
    });
    const live = deps.settings();
    // The council stays out of a trial: what Pito proposes is reported as he made it.
    const settings: Settings = { ...live, mail: { ...live.mail, enabled: true }, council: { ...live.council, enabled: false } };
    const trialPa: BearConfig = { ...pa, model: request.model.trim() || pa.model };
    const roster = deps.roster().map((b) => (b.id === pa.id ? trialPa : b));
    const log: ServiceLogger = {
      info: (m) => deps.log.info(`Trial: ${m}`),
      warn: (m) => deps.log.warn(`Trial: ${m}`),
      error: (m) => deps.log.error(`Trial: ${m}`),
    };
    const host: ServiceHost = {
      store,
      bridge,
      log,
      settings: () => settings,
      roster: () => roster,
      nameOf: (id) => deps.nameOf(id),
      event: () => undefined,
      queueChanged: () => undefined,
      paused: () => false,
      newWorkStatus: () => deps.newWorkStatus(),
      refresh: () => undefined,
      now: () => new Date(),
      roots: () => deps.roots(),
    };
    const mail = new MailService(host);
    const approvals = new ApprovalService(host);
    const p2: Phase2 = {
      host,
      mail,
      dataDesk: new DataDeskService(host),
      approvals,
      plan: new PlanService(host),
      research: new ResearchService(host),
      council: new CouncilService(host, approvals, mail),
      // Planner tasks go to the trial bridge, which only records them.
      planner: new PlannerService(host),
      // No register in the sandbox: Bearistotle's desk stays shut in a trial.
      bau: new BauService(host, approvals, mail),
      // Never started: a trial emails nobody (and the trial bridge refuses mail.notify).
      summary: new SummaryService(host, { inTray: () => [], routine: () => null, sortedSince: () => [] }),
    };
    await Promise.all([p2.mail.load(), p2.dataDesk.load(), p2.approvals.load(), p2.plan.load()]);

    const digests = new Map<string, string>();
    for (const id of ids) {
      const message = await p2.mail.message(id);
      digests.set(id, message ? digest(message) : `${id} (no longer stored)`);
    }
    const brief = roundTask(ids, digests, p2.mail.sorting());
    const task = await store.mutateTasks((q) =>
      q.create({ assignee: pa.id, title: brief.title, body: brief.body, createdBy: pa.id, kind: 'mail', refs: { mail: ids } }, nowIso()),
    );
    const runner = new TaskRunner({
      store,
      log,
      models: deps.models,
      access: deps.access,
      jsonOnlyModels: deps.jsonOnlyModels,
      settings: () => settings,
      roster: () => roster,
      nameOf: (id) => deps.nameOf(id),
      // The trial's tokens are real, so they count against the day's budget too.
      dailyUsed: () => deps.dailyUsed() + store.getState(pa.id).tokensUsedToday,
      setBear: async (id, patch) => {
        await store.patchState(id, patch);
      },
      progress: () => undefined,
      roots: () => deps.roots(),
      findFiles: (glob, max) => deps.findFiles(glob, max),
      queueChanged: () => undefined,
      shuttingDown: () => deps.shuttingDown(),
      event: () => undefined,
      phase2: () => p2,
      taskFinished: async () => undefined,
      councilTakes: () => false,
    });
    await runner.run(trialPa, task.id, token);
    return await collect(store, bridge, pa, task.id, ids, deps.nameOf);
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * The copy: every bear's persona and notes as they are now, and the stored email (these emails unsorted). The
 * corkboard starts empty: when emails are tried again, the live board's posts about them would steer the bear.
 */
async function makeSandbox(deps: TrialDeps, dir: string, ids: readonly string[]): Promise<OfficeStore> {
  const root = path.join(dir, OFFICE_DIR);
  const roster = deps.roster();
  for (const bear of roster) {
    const bearDir = path.join(root, 'bears', bear.id);
    await fs.mkdir(bearDir, { recursive: true });
    await fs.writeFile(path.join(bearDir, 'persona.md'), await deps.live.readPersona(bear.id), 'utf8');
    await fs.writeFile(path.join(bearDir, 'notes.md'), await deps.live.readNotes(bear.id), 'utf8');
  }
  await fs.cp(path.join(deps.live.root, 'mail'), path.join(root, 'mail'), { recursive: true });
  const quiet: ServiceLogger = { info: () => undefined, warn: (m) => deps.log.warn(`Trial: ${m}`), error: (m) => deps.log.error(`Trial: ${m}`) };
  const store = new OfficeStore(dir, quiet);
  await store.ensureLayout(roster, () => '');
  await store.load(roster.map((b) => b.id));
  // Start these emails afresh, so everything recorded against them afterwards is the trial's.
  const index = parseMailIndex(await store.readJson(OFFICE_FILES.mailIndex));
  const fresh = new Set(ids);
  await store.writeJson(OFFICE_FILES.mailIndex, {
    ...index,
    messages: index.messages.map((m) => (fresh.has(m.id) ? { ...m, status: 'new', actions: [] } : m)),
  });
  return store;
}

async function collect(
  store: OfficeStore,
  bridge: TrialBridge,
  pa: BearConfig,
  taskId: string,
  ids: readonly string[],
  nameOf: (id: string | null) => string,
): Promise<TrialFindings> {
  const task = store.tasks.get(taskId);
  const index = parseMailIndex(await store.readJson(OFFICE_FILES.mailIndex));
  const entryToId = new Map(index.messages.map((m) => [m.entryId, m.id]));
  const log = (await store.readLog(pa.id, 400)).filter((e) => e.taskId === taskId);
  const notes = (await store.readJsonl(OFFICE_FILES.briefing, 200)).flatMap((n) =>
    isRecord(n) && typeof n.text === 'string' ? [{ text: n.text, emailId: typeof n.emailId === 'string' ? n.emailId : null }] : [],
  );
  const approvals = ApprovalBook.parse(await store.readJson(OFFICE_FILES.approvals)).all();
  const inTrial = new Set(ids);
  const emails: TrialEmail[] = ids.flatMap((id) => {
    const m = index.messages.find((x) => x.id === id);
    return m
      ? [{ id, receivedAt: m.receivedAt, from: m.from, subject: m.subject, actions: m.actions, notes: notes.filter((n) => n.emailId === id).map((n) => n.text) }]
      : [];
  });
  const handoffs = store.tasks
    .all()
    .filter((t: Task) => t.parentId === taskId)
    .map((t) => ({ id: t.id, to: nameOf(t.assignee), title: t.title, body: t.body, email: t.refs?.mail?.[0] ?? null, waits: t.status === 'proposed' }));
  const model = log.find((e) => e.type === 'model' && e.text.startsWith('Using '))?.text.slice('Using '.length) ?? 'no model';
  return {
    at: `${localDate()} ${new Date().toTimeString().slice(0, 5)}`,
    bear: pa.name,
    model,
    outcome: describeEnd(task),
    result: task?.status === 'done' ? task.result : null,
    steps: task?.steps ?? 0,
    tokens: task?.tokensUsed ?? 0,
    emails,
    handoffs,
    tickets: approvals.filter((a) => a.kind === 'dd.ticket').map((a) => ({ id: a.id, title: a.title, text: a.text })),
    drafts: bridge.drafts.map((d) => ({ email: entryToId.get(d.entryId) ?? null, body: d.body, replyAll: d.replyAll })),
    replies: approvals
      .filter((a) => a.kind === 'mail.reply')
      .map((a) => ({ id: a.id, email: typeof a.payload.email === 'string' ? a.payload.email : null, about: typeof a.payload.about === 'string' ? a.payload.about : a.text })),
    planner: bridge.planned.map((p) => ({ ...p })),
    otherNotes: notes.filter((n) => !n.emailId || !inTrial.has(n.emailId)).map((n) => n.text),
    stepLog: log.filter((e) => e.type !== 'task_start').map((e) => e.text),
  };
}

function describeEnd(task: Task | undefined): string {
  switch (task?.status) {
    case 'done':
      return 'done';
    case 'waiting':
      return `stopped: ${task.note ?? 'a limit was hit'}`;
    case 'failed':
      return `failed: ${task.note ?? 'unknown error'}`;
    case 'stopped':
      return 'stopped by you';
    case 'queued':
      return `didn't run: ${task.note ?? 'no model was available'}`;
    default:
      return task ? task.status : 'the task went missing';
  }
}
