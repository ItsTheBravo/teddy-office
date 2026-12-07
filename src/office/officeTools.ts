import * as fsSync from 'fs';
import * as fs from 'fs/promises';
import * as path from 'path';
import { SECRET_FILE, ToolOutcome } from '../agent/tools';
import { eventText, ideaText, improvementText, ticketText } from '../core/approvals';
import { BAU_CADENCES, BAU_KINDS, CADENCE_WORDS, checksText, dueText, STATUS_WORDS } from '../core/bau';
import { currentRound, VERDICTS } from '../core/council';
import { clientList, EFFORT, NEEDED_BY, resolveClient, TICKET_ACTIONS, TicketAction } from '../core/dataDesk';
import { emailForModel, localTime } from '../core/mail';
import { clientFolderNames, resolveClientFolder, tableText, workbookName } from '../core/outputs';
import { resolveInWorkspace } from '../core/paths';
import { SORT_CHOICES, SortChoice } from '../core/piles';
import { ToolSpec } from '../core/prompt';
import { BearConfig, resultIsYours, Task, USER_ID } from '../core/types';
import { errorMessage, isRecord, nowIso, oneLine, truncate } from '../core/util';
import { ApprovalService } from './approvalService';
import { BauService } from './bauService';
import { CouncilService } from './councilService';
import { DataDeskService } from './dataDeskService';
import { MailService } from './mailService';
import { PlanService } from './planService';
import { PlannerService } from './plannerService';
import { ResearchService } from './researchService';
import { ServiceHost } from './serviceHost';
import { SummaryService } from './summaryService';

export interface Phase2 {
  host: ServiceHost;
  mail: MailService;
  dataDesk: DataDeskService;
  approvals: ApprovalService;
  plan: PlanService;
  research: ResearchService;
  council: CouncilService;
  planner: PlannerService;
  bau: BauService;
  summary: SummaryService;
}

export type ToolHandler = (args: Record<string, unknown>) => Promise<ToolOutcome>;

export interface ExtraTools {
  specs: ToolSpec[];
  handlers: Map<string, ToolHandler>;
  /** Extra sections for the briefing. */
  context: string[];
  /** The PA may attach an email to a handoff. */
  handoffEmail: boolean;
  /** What's still to do before complete_task is accepted; null when nothing. */
  beforeComplete?: () => string | null;
}

const LIMITS = { drafts: 6, tidy: 25, notes: 12, proposals: 4, ideas: 2, reads: 4, planner: 6, bauDrafts: 3, marks: 30, reruns: 3, pieces: 5 };
const READ_EMAIL_CHARS = 12_000;
const DRAFT_MAX = 6_000;

const ok = (text: string): ToolOutcome => ({ text });
const fail = (text: string): ToolOutcome => ({ text: `Error: ${text}`, isError: true });
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
/** An improvement's own title: "Improve BAU-015: " is added once, whatever the bear wrote. */
const improvementTitle = (title: string): string => title.replace(/^(\s*Improve\s+BAU-\d+\s*:\s*)+/i, '').trim();

function spec(name: string, description: string, properties: ToolSpec['inputSchema']['properties'], required: string[], example: Record<string, unknown>): ToolSpec {
  return { name, description, inputSchema: { type: 'object', properties, required }, example };
}

/** The phase 2 tools this bear gets for this task, with their handlers and briefing notes. */
export async function buildExtraTools(p: Phase2, bear: BearConfig, task: Task): Promise<ExtraTools> {
  const settings = p.host.settings();
  const isPa = bear.home === 'pa';
  const isBau = p.bau.isBear(bear);
  const mailOn = settings.mail.enabled;
  const taskMail = task.refs?.mail ?? [];
  const ticketId = task.refs?.ticket ?? null;
  const specs: ToolSpec[] = [];
  const handlers = new Map<string, ToolHandler>();
  const context: string[] = [];
  const used = { drafts: 0, tidy: 0, notes: 0, proposals: 0, ideas: 0, reads: 0, planner: 0, bauDrafts: 0, marks: 0, reruns: 0, pieces: 0 };
  let beforeComplete: (() => string | null) | undefined;
  // Messages, ideas and improvements go to the council first when it reviews them; then to the owner's in-tray.
  const toCouncil = (kind: 'dd.event' | 'dd.ticket' | 'research.idea' | 'bau.improvement') => p.council.takesApproval(kind);
  const proposed = async (approval: Parameters<ApprovalService['create']>[0]) => {
    const reviewing = toCouncil(approval.kind as 'dd.event' | 'dd.ticket' | 'research.idea' | 'bau.improvement');
    const created = await p.approvals.create(approval, reviewing ? 'reviewing' : 'waiting');
    if (reviewing) {
      await p.council.startApproval(created);
    }
    // A new ticket is logged by itself (in TEST mode) once the council has checked it; anything else waits for his OK.
    const logs = approval.kind === 'dd.ticket' && settings.dataDesk.autoLog;
    if (logs && !reviewing) {
      void p.approvals.autoLog(created.id);
    }
    return {
      approval: created,
      where: logs
        ? reviewing
          ? 'the council checks it, then the office logs it by itself'
          : 'the office logs it now'
        : reviewing
          ? "the council reviews it first, then it waits in the owner's in-tray for his OK"
          : "it waits in the owner's in-tray for his OK",
    };
  };

  if ((mailOn && isPa) || taskMail.length > 0) {
    specs.push(
      spec(
        'read_email',
        isPa
          ? 'Read one of the emails Pito fetched (ids like M-0042): headers, the newest message and attachment previews. attachment: n gives one attachment\'s full text; includeThread adds the earlier messages.'
          : 'Read an email this task came from: headers, the newest message and attachment previews. attachment: n gives one attachment\'s full text.',
        {
          id: { type: 'string', description: 'Email id, for example "M-0042".' },
          attachment: { type: 'number', description: 'Optional: an attachment number, for its full text.' },
          maxChars: { type: 'number', description: 'Optional: read at most this many characters (1000 or more). For a first look at a big attachment: its headers and first rows.' },
          includeThread: { type: 'boolean', description: 'Optional: include the earlier messages in the thread.' },
        },
        ['id'],
        { id: taskMail[0] ?? 'M-0001' },
      ),
    );
    handlers.set('read_email', async (a) => {
      const id = str(a.id).toUpperCase();
      if (!isPa && !taskMail.includes(id)) {
        return fail(`You can only read the email(s) this task came from: ${taskMail.join(', ')}.`);
      }
      const message = await p.mail.message(id);
      if (!message) {
        return fail(`There's no stored email ${id}. Emails are kept for ${settings.mail.keepDays} days.`);
      }
      const attachment = typeof a.attachment === 'number' ? Math.floor(a.attachment) : undefined;
      const maxChars = typeof a.maxChars === 'number' && a.maxChars > 0 ? Math.max(1000, Math.min(READ_EMAIL_CHARS, Math.floor(a.maxChars))) : READ_EMAIL_CHARS;
      const text = emailForModel(message, { attachment, includeThread: a.includeThread === true, maxChars });
      return text.startsWith('Error:') ? { text, isError: true } : ok(text);
    });
    if (taskMail.length > 0 && task.kind !== 'mail') {
      context.push(
        `# Emails for this task\n\nThis task came from ${taskMail.map((id) => p.mail.describe(id)).join('; ')}. Read it with read_email, and an attachment's full text with read_email and attachment: n.\n\nAttachments can be big, and every step re-sends everything you've read: read only what you need (maxChars gives a first look at the headers and first rows), read several at once, and finish in as few steps as you can.\n\nYour result goes to the owner's in-tray, so make it ready to use: a draft he can send, numbers he can quote, an outline he can build. You can't reply to anyone yourself.`,
      );
    }
  }

  if (mailOn && isPa && task.kind !== 'mail') {
    specs.push(
      spec(
        'list_emails',
        "List the emails Pito has fetched from the owner's Inbox, newest first, with what has been done with each (notes, hand-offs, drafts, tickets, tidying).",
        { hours: { type: 'number', description: 'How far back, in hours (default 24, at most 336).' } },
        [],
        { hours: 24 },
      ),
    );
    handlers.set('list_emails', async (a) => {
      const hours = typeof a.hours === 'number' && a.hours > 0 ? Math.min(336, a.hours) : 24;
      const lines = p.mail.recent(hours).map((e) => {
        const notes = p.plan.notesFor(e.id).map((n) => `note: ${truncate(n, 160)}`);
        const done = [...e.actions, ...notes];
        return `- ${e.id} · ${localTime(e.receivedAt)} · ${truncate(e.from, 60)} · “${truncate(e.subject, 90)}” · ${done.length ? done.join('; ') : e.status === 'new' ? 'not sorted yet' : 'left as it is'}`;
      });
      return ok(lines.length ? `Emails from the last ${hours} hours (newest first):\n${lines.join('\n')}` : `No emails in the last ${hours} hours.`);
    });
  }

  if (mailOn && isPa && task.kind === 'mail') {
    // In a post round Pito never drafts on his own: he asks the owner whether an email needs a reply.
    specs.push(
      spec(
        'propose_reply',
        "Ask the owner whether an email needs a reply drafted. It waits in his in-tray (Draft a reply, or No reply needed); if he says yes, you draft it then. Only for an email that needs an answer from him that no bear is preparing.",
        {
          id: { type: 'string', description: 'The email, for example "M-0042".' },
          about: { type: 'string', description: 'One line: what the reply would cover.' },
        },
        ['id', 'about'],
        { id: 'M-0042', about: "Confirm the Otherclient store list is right and say the new stores start next week." },
      ),
    );
    handlers.set('propose_reply', async (a) => {
      const id = str(a.id).toUpperCase();
      const about = truncate(oneLine(str(a.about)), 300);
      const message = await p.mail.message(id);
      if (!message) {
        return fail(`There's no stored email ${id}.`);
      }
      if (!about) {
        return fail('Say in "about" what the reply would cover.');
      }
      const actions = p.mail.actionsOn(id);
      if (actions.some((x) => x.startsWith('reply draft saved'))) {
        return fail(`A reply draft for ${id} is already in the owner's Drafts.`);
      }
      const asked = actions.map((x) => /^reply question asked \((A-\d+)\)/.exec(x)?.[1]).find((aid) => aid && p.approvals.statusOf(aid) === 'waiting');
      if (asked) {
        return fail(`the owner has already been asked about a reply to ${id} (${asked}).`);
      }
      if (used.drafts >= LIMITS.drafts) {
        return fail(`That's ${LIMITS.drafts} reply questions in this task; note the rest for the briefing.`);
      }
      used.drafts++;
      const approval = await p.approvals.create({
        kind: 'mail.reply',
        bearId: bear.id,
        taskId: task.id,
        title: `Reply to ${message.from.name || message.from.address}: ${truncate(message.subject || '(no subject)', 80)}`,
        text: about,
        payload: { email: id, about },
      });
      await p.mail.record(id, `reply question asked (${approval.id})`);
      return ok(`Asked as ${approval.id}: the owner decides in his in-tray whether you draft a reply.`);
    });
  }

  if (mailOn && isPa) {
    if (task.kind !== 'mail') {
      specs.push(
        spec(
          'draft_reply',
          "Save a reply to an email in the owner's Outlook Drafts, for him to check and send. It is never sent by you. Write the whole reply in his voice, plain text, ready to send.",
          {
            id: { type: 'string', description: 'The email to reply to, for example "M-0042".' },
            body: { type: 'string', description: 'The reply text (greeting to sign-off).' },
            replyAll: { type: 'boolean', description: 'Reply to everyone on the email (default false).' },
          },
          ['id', 'body'],
          { id: 'M-0042', body: 'Hi Ada,\n\nThanks, I\'ll have the numbers to you by Friday.\n\nthe owner' },
        ),
      );
    }
    handlers.set('draft_reply', async (a) => {
      if (task.kind === 'mail') {
        return fail("In a post round you don't draft replies: ask the owner with propose_reply.");
      }
      const id = str(a.id).toUpperCase();
      const body = typeof a.body === 'string' ? a.body.trim() : '';
      if (!body) {
        return fail('draft_reply needs the reply text in "body".');
      }
      if (body.length > DRAFT_MAX) {
        return fail(`Keep a reply under ${DRAFT_MAX} characters.`);
      }
      if (p.mail.actionsOn(id).some((x) => x.startsWith('reply draft saved'))) {
        return fail(`A reply draft for ${id} is already in the owner's Drafts.`);
      }
      if (used.drafts >= LIMITS.drafts) {
        return fail(`You've saved ${LIMITS.drafts} drafts in this task; that's the limit. Note the rest for the briefing.`);
      }
      const saved = await p.mail.draftReply(id, body, a.replyAll === true);
      used.drafts++;
      // Files the owner OK'd go on the draft (the office attaches them; nothing is sent).
      const files = id === taskMail[0] ? (task.refs?.attach ?? []) : [];
      let draftId = saved.draftId;
      let attached: string[] = [];
      let attachProblem = '';
      if (files.length) {
        try {
          const done = await p.host.bridge.call<{ draftId: string; attached: string[] }>('mail.attach', { draftId, files }, 120_000);
          draftId = done.draftId || draftId;
          attached = done.attached;
          await p.mail.record(id, `files attached to the draft: ${attached.join(', ') || 'already on it'}`);
        } catch (err) {
          attachProblem = errorMessage(err);
          p.host.log.warn(`${id}: the draft is saved, but the files couldn't be attached: ${attachProblem}`);
        }
      }
      await p.approvals.create({
        kind: 'mail.draft',
        bearId: bear.id,
        taskId: task.id,
        title: `Draft reply in your Outlook Drafts: ${truncate(saved.subject || '(no subject)', 80)}${attached.length ? ` (${attached.length} attached)` : ''}`,
        text: attached.length ? `${body}\n\nAttached: ${attached.join(', ')}` : attachProblem ? `${body}\n\nThe files couldn't be attached (${attachProblem}): attach them yourself from ${files.join('; ')}` : body,
        payload: { email: id, draftId, to: saved.to, ...(files.length ? { files } : {}) },
      });
      return ok(
        `Saved in the owner's Outlook Drafts ("${saved.subject}", to ${saved.to || 'the sender'})${attached.length ? `, with ${attached.join(', ')} attached` : attachProblem ? `, but the files couldn't be attached (${attachProblem}): say so in your result` : ''}. It isn't sent: he checks it and sends it.`,
      );
    });

    if (settings.mail.tidy) {
      specs.push(
        spec(
          'tidy_email',
          'Tidy an email in the owner\'s Inbox: markRead (an FYI that needs nothing), flag (needs him personally), or move it into an existing folder. Never deletes.',
          {
            id: { type: 'string', description: 'Email id, for example "M-0042".' },
            action: { type: 'string', enum: ['markRead', 'flag', 'move'], description: 'What to do.' },
            folder: { type: 'string', description: 'For move: a folder path from list_mail_folders, for example "Inbox/Clients/Client".' },
          },
          ['id', 'action'],
          { id: 'M-0042', action: 'markRead' },
        ),
        spec('list_mail_folders', "List the folders in the owner's mailbox that emails can be filed into.", {}, [], {}),
      );
      handlers.set('tidy_email', async (a) => {
        const action = str(a.action);
        if (action !== 'markRead' && action !== 'flag' && action !== 'move') {
          return fail('action must be markRead, flag or move.');
        }
        if (action === 'move' && !str(a.folder)) {
          return fail('move needs a "folder" from list_mail_folders.');
        }
        if (used.tidy >= LIMITS.tidy) {
          return fail(`That's ${LIMITS.tidy} tidy-ups in this task; leave the rest for the next round.`);
        }
        const what = await p.mail.tidy(str(a.id).toUpperCase(), action, str(a.folder));
        used.tidy++;
        return ok(`Done: ${what}.`);
      });
      handlers.set('list_mail_folders', async () => {
        const folders = await p.mail.folders();
        return ok(folders.length ? `Folders you can file into:\n${folders.join('\n')}` : 'There are no folders to file into besides the Inbox.');
      });
    }

    // Every email ends up in one of the owner's folders, so the Inbox stays empty.
    if (isPa && p.mail.sorting()) {
      const folders = settings.mail.sortFolders;
      const choices = (Object.keys(SORT_CHOICES) as SortChoice[]).filter((c) => folders[SORT_CHOICES[c]] !== '');
      const sortedHere = new Set<string>();
      specs.push(
        spec(
          'sort_email',
          `Put an email in its folder in the owner's mailbox, once you've done what it needs. ${choices
            .map((c) => `${c}: "${folders[SORT_CHOICES[c]]}"`)
            .join('; ')}. needs_action is for anything still to happen (work you handed to a bear, a Data Desk request, a reply question, something only he can do); fyi for things worth knowing; no_action for noise (newsletters, notifications, automatic replies); done for what's already handled. FYI, no-action and done emails are marked read. Never deletes.`,
          {
            id: { type: 'string', description: 'Email id, for example "M-0042".' },
            pile: { type: 'string', enum: choices, description: 'Which folder.' },
          },
          ['id', 'pile'],
          { id: 'M-0042', pile: choices[0] ?? 'fyi' },
        ),
      );
      handlers.set('sort_email', async (a) => {
        const id = str(a.id).toUpperCase();
        const choice = str(a.pile) as SortChoice;
        if (!choices.includes(choice)) {
          return fail(`pile must be one of ${choices.join(', ')}.`);
        }
        if (used.tidy >= LIMITS.tidy) {
          return fail(`That's ${LIMITS.tidy} tidy-ups in this task; leave the rest for the next round.`);
        }
        const done = await p.mail.file(id, SORT_CHOICES[choice]);
        used.tidy++;
        sortedHere.add(id);
        return ok(done ? `${id}: ${done}.` : `${id}: that folder is switched off, so it stays in the Inbox.`);
      });
      if (task.kind === 'mail' && taskMail.length) {
        let reminded = false;
        // Asked once: an email that can't be sorted mustn't keep the round from finishing.
        beforeComplete = () => {
          const left = taskMail.filter((id) => !sortedHere.has(id) && !p.mail.isFiled(id));
          if (left.length === 0 || reminded) {
            return null;
          }
          reminded = true;
          return `Before you finish, put ${left.join(', ')} in ${left.length === 1 ? 'its folder' : 'their folders'} with sort_email, so the owner's Inbox is empty. Then finish with complete_task.`;
        };
      }
    }

    if (settings.dataDesk.enabled && settings.dataDesk.folder) {
      const options = await p.dataDesk.ticketOptions();
      const types = options?.requestTypes ?? [];
      const clients = options?.clients ?? [];
      specs.push(
        spec(
          'propose_data_desk_ticket',
          "Log a request from an email on the Data Desk (a data team request someone sent the owner by email). The council checks it, then the office logs it by itself. Hand the work itself to a bear as well: the ticket doesn't start anyone.",
          {
            email: { type: 'string', description: 'The email it came from, for example "M-0042".' },
            title: { type: 'string', description: 'A short title for the request.' },
            details: { type: 'string', description: "What they need, in the requester's own words where possible." },
            requestType: types.length ? { type: 'string', enum: types, description: 'The kind of request.' } : { type: 'string', description: 'The kind of request.' },
            neededBy: { type: 'string', enum: NEEDED_BY, description: 'When they need it.' },
            client: clients.length
              ? { type: 'string', enum: clients.map((c) => c.id), description: `The client's code on the Data Desk: ${clientList(clients)}. Leave it out only when no client fits.` }
              : { type: 'string', description: 'Optional: the client\'s code on the Data Desk.' },
            broken: { type: 'boolean', description: 'Something is broken or wrong.' },
            clientWaiting: { type: 'boolean', description: 'A client is waiting on it.' },
          },
          ['email', 'title', 'details', 'requestType', 'neededBy'],
          { email: 'M-0042', title: 'Store list for Otherclient', details: '...', requestType: types[0] ?? 'Data pull or analysis', neededBy: 'this_week', client: clients[0]?.id ?? 'OTHERCLIENT' },
        ),
      );
      handlers.set('propose_data_desk_ticket', async (a) => {
        if (used.proposals >= LIMITS.proposals) {
          return fail(`That's ${LIMITS.proposals} proposals in this task.`);
        }
        const id = str(a.email).toUpperCase();
        const message = await p.mail.message(id);
        if (!message) {
          return fail(`There's no stored email ${id}.`);
        }
        const earlier = p.mail
          .actionsOn(id)
          .map((x) => /^Data Desk ticket proposed \((A-\d+)\)/.exec(x)?.[1])
          .find((aid) => aid && !['discarded', 'failed'].includes(p.approvals.statusOf(aid) ?? ''));
        if (earlier) {
          return fail(`A ticket was already proposed for ${id} (${earlier}); don't propose it twice.`);
        }
        const neededBy = str(a.neededBy);
        if (!NEEDED_BY.includes(neededBy)) {
          return fail(`neededBy must be one of ${NEEDED_BY.join(', ')}.`);
        }
        if (types.length && !types.includes(str(a.requestType))) {
          return fail(`requestType must be one of: ${types.join('; ')}.`);
        }
        const client = clients.length ? resolveClient(str(a.client), clients) : { id: str(a.client).toUpperCase() };
        if ('error' in client) {
          return fail(client.error);
        }
        const payload = {
          title: str(a.title),
          details: str(a.details),
          requestType: str(a.requestType),
          neededByChoice: neededBy,
          clientId: client.id,
          isBroken: a.broken === true,
          clientWaiting: a.clientWaiting === true,
          requesterEmail: message.from.address,
          requesterName: message.from.name || message.from.address,
          email: id,
        };
        if (!payload.title || !payload.requesterEmail.includes('@')) {
          return fail('A ticket needs a title, and the email needs a sender address.');
        }
        used.proposals++;
        const { approval, where } = await proposed({
          kind: 'dd.ticket',
          bearId: bear.id,
          taskId: task.id,
          title: `Log on the Data Desk for ${payload.requesterName}: ${truncate(payload.title, 70)}`,
          text: ticketText(payload),
          payload,
        });
        await p.mail.record(id, `Data Desk ticket proposed (${approval.id})`);
        return ok(`Proposed as ${approval.id}: ${where}.`);
      });
    }

    context.push(
      '# Email\n\n' +
        [
          "Email is connected: you fetch the owner's Inbox at the post box. You can read emails, add notes to his morning briefing, save reply drafts in his Outlook Drafts (never send), and hand work to the other bears with handoff (pass the email id).",
          settings.mail.tidy
            ? p.mail.sorting() && isPa
              ? "You also keep his Inbox empty: every email you sort goes into one of his folders with sort_email (it marks FYIs, noise and handled email read), and you flag what needs him with tidy_email. You never delete."
              : 'You may also tidy his Inbox: mark FYIs read, flag what needs him, and file into existing folders. You never delete.'
            : 'Leave his Inbox as it is: tidying is switched off.',
          settings.dataDesk.enabled
            ? "A data-team request that arrives by email: hand the work to the right bear, so it starts now, and log it on the Data Desk with propose_data_desk_ticket (the council checks it, then the office logs it). The requester doesn't see Data Desk tickets yet."
            : '',
          p.bau.active()
            ? `Power BI "Refresh failed" alerts, data files that didn't arrive and anything about the owner's routine reports go to ${p.bau.bear()?.name ?? 'the BAU bear'} with handoff (he looks after the BAU register). Never mark a refresh failure read as noise.`
            : '',
        ]
          .filter(Boolean)
          .join('\n'),
    );
  }

  if ((mailOn && isPa) || isBau) {
    specs.push(
      spec(
        'note_for_briefing',
        "Add a line to the owner's morning briefing: something he should know that needs no task (an FYI, a decision made, a meeting moved).",
        { text: { type: 'string', description: 'One or two sentences.' }, email: { type: 'string', description: 'Optional: the email it came from.' } },
        ['text'],
        { text: 'Kai moved the QBR to Thursday 10:00.', email: 'M-0042' },
      ),
    );
    handlers.set('note_for_briefing', async (a) => {
      if (used.notes >= LIMITS.notes) {
        return fail(`That's ${LIMITS.notes} briefing notes from this task: keep the rest for your result.`);
      }
      const emailId = str(a.email).toUpperCase() || null;
      const earlier = emailId ? p.plan.notesFor(emailId) : [];
      if (earlier.length) {
        return ok(`${emailId} is already in the briefing ("${truncate(earlier[earlier.length - 1], 120)}"), so nothing was added.`);
      }
      const reply = await p.plan.addNote(str(a.text), emailId);
      used.notes++;
      return reply.startsWith('Error:') ? { text: reply, isError: true } : ok(reply);
    });
  }

  if ((isPa || isBau) && p.planner.enabled()) {
    specs.push(
      spec(
        'add_to_planner',
        `Add one of the owner's own actions to his Planner (${p.planner.where()}), assigned to him, with a due date. Only for things he must do himself: a decision, a sign-off, a call, a reply only he can give. Work a bear can do goes to that bear with handoff instead. The plan is the team's board, so keep the title and notes short and plain.`,
        {
          title: { type: 'string', description: 'The action, verb first, under 100 characters: "Sign off the Otherclient store list".' },
          due: { type: 'string', description: 'When it is due, as YYYY-MM-DD. Leave it out only if there is truly no date.' },
          notes: { type: 'string', description: 'One or two sentences: what it is about and what done looks like. No pasted email text.' },
          email: { type: 'string', description: 'The email it came from, for example "M-0042".' },
        },
        ['title'],
        { title: 'Sign off the Otherclient store list', due: '2026-11-10', notes: 'Ada needs his OK before the list goes to the client.', email: 'M-0042' },
      ),
    );
    handlers.set('add_to_planner', async (a) => {
      const title = oneLine(str(a.title));
      if (!title) {
        return fail('add_to_planner needs a "title".');
      }
      const due = str(a.due);
      if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) {
        return fail('"due" must be a date as YYYY-MM-DD.');
      }
      const emailId = str(a.email).toUpperCase() || null;
      if (emailId) {
        if (!p.mail.all().some((e) => e.id === emailId)) {
          return fail(`There's no stored email ${emailId}.`);
        }
        const earlier = p.mail.actionsOn(emailId).find((x) => x.startsWith('Planner task added'));
        if (earlier) {
          return fail(`${emailId} already has a Planner task (${earlier.replace('Planner task added: ', '')}); don't add it twice.`);
        }
      }
      const before = await p.planner.addedBefore(title);
      if (before) {
        return fail(`"${before.title}" was already added to Planner on ${before.ts.slice(0, 10)}.`);
      }
      if (used.planner >= LIMITS.planner) {
        return fail(`That's ${LIMITS.planner} Planner tasks from this task: put the rest in the briefing.`);
      }
      used.planner++;
      const notes = [truncate(str(a.notes), 600), emailId ? `From ${p.mail.describe(emailId)}.` : '', `Added by ${bear.name} (Teddy Office).`].filter(Boolean).join('\n\n');
      try {
        const added = await p.planner.addTask({ title: truncate(title, 200), due: due || null, notes, email: emailId, bearId: bear.id, taskId: task.id });
        if (emailId) {
          await p.mail.record(emailId, `Planner task added: ${truncate(added.title, 100)}${added.due ? ` (due ${added.due})` : ''}`);
        }
        return ok(`Added to the owner's Planner ("${added.plan}", ${added.bucket}): "${added.title}"${added.due ? `, due ${added.due}` : ''}, assigned to ${added.assignedTo || 'him'}.`);
      } catch (err) {
        return fail(`Planner didn't take it (${errorMessage(err)}). Put it in the briefing instead.`);
      }
    });
    context.push(
      `# Planner\n\nthe owner's own actions go on his Planner (${p.planner.where()}) with add_to_planner, assigned to him with a due date: decisions, sign-offs, calls and replies only he can give. Work a bear can do still goes to that bear with handoff; an FYI goes in the briefing. One Planner task per email at most.`,
    );
  }

  if (ticketId && settings.dataDesk.enabled && settings.dataDesk.folder) {
    const reachRequester = settings.dataDesk.requesterMessages;
    specs.push(
      spec('read_ticket', 'Read this task\'s Data Desk ticket and its timeline: the questions, answers and updates so far.', {}, [], {}),
    );
    if (reachRequester) {
      specs.push(
        spec(
        'propose_ticket_action',
        'Propose an action on this task\'s Data Desk ticket: ask the requester a question, send them an update, mark it started, or mark it done (with the effort). It waits for the owner\'s OK in his in-tray before it reaches anyone.',
        {
          action: { type: 'string', enum: Object.keys(TICKET_ACTIONS), description: 'question, update, start or done.' },
          message: { type: 'string', description: 'For question and update: what the requester reads. For done: the resolution.' },
          effort: { type: 'string', enum: EFFORT, description: 'For done: how long it took.' },
        },
        ['action'],
        { action: 'question', message: 'Which stores should the list include?' },
        ),
      );
    }
    handlers.set('read_ticket', async () => {
      const detail = await p.dataDesk.ticket(ticketId);
      const t = detail.ticket;
      const timeline = detail.timeline.map((e) => `- ${e.at ? e.at.slice(0, 16).replace('T', ' ') : ''} ${e.type}${e.by ? ` (${e.by})` : ''}${e.message ? `: ${truncate(e.message, 600)}` : ''}${e.value ? ` [${e.value}]` : ''}`);
      return ok([`${t.ticketId} (${t.status}, ${t.priority || 'no priority'})${detail.mode === 'test' ? ' TEST mode' : ''}`, `Title: ${t.title}`, `Requester: ${t.requesterName} <${t.requesterEmail}>`, '', t.details || t.summary, '', 'Timeline:', ...(timeline.length ? timeline : ['(nothing yet)'])].join('\n'));
    });
    handlers.set('propose_ticket_action', async (a) => {
      if (!reachRequester) {
        return fail("The requester doesn't see Data Desk tickets yet: put what you need from them in your result for the owner.");
      }
      const action = str(a.action) as TicketAction;
      if (!(action in TICKET_ACTIONS)) {
        return fail(`action must be one of ${Object.keys(TICKET_ACTIONS).join(', ')}.`);
      }
      const message = typeof a.message === 'string' ? a.message.trim() : '';
      if (action !== 'start' && !message) {
        return fail(action === 'done' ? 'Marking done needs the resolution in "message".' : 'This needs the text for the requester in "message".');
      }
      const effort = str(a.effort);
      if (action === 'done' && !EFFORT.includes(effort)) {
        return fail(`Marking done needs "effort": one of ${EFFORT.join(', ')}.`);
      }
      if (used.proposals >= LIMITS.proposals) {
        return fail(`That's ${LIMITS.proposals} proposals in this task.`);
      }
      used.proposals++;
      const words = { question: 'Ask the requester', update: 'Send the requester an update', start: 'Mark started', done: 'Mark done' }[action];
      const { approval, where } = await proposed({
        kind: 'dd.event',
        bearId: bear.id,
        taskId: task.id,
        title: `${words} on ${ticketId}`,
        text: eventText(TICKET_ACTIONS[action], message, effort),
        payload: { ticketId, eventType: TICKET_ACTIONS[action], message, effort },
      });
      return ok(`Proposed as ${approval.id}: ${where}, before anything reaches the requester.`);
    });
    context.push(
      `# Data Desk ticket\n\nThis task is ticket ${ticketId}${p.dataDesk.mode() === 'test' ? ' (TEST mode)' : ''}. read_ticket shows the timeline. ${
        reachRequester
          ? 'To reach the requester or move the ticket along, use propose_ticket_action: the owner OKs it first.'
          : "The requester doesn't see Data Desk tickets yet, so nothing goes to them: if you need something from them, say what in your result and the owner will ask."
      }`,
    );
  }

  if (task.kind === 'research' && bear.home === 'research') {
    const takers = p.host
      .roster()
      .filter((b) => b.home !== 'council' && b.id !== bear.id)
      .map((b) => b.name);
    specs.push(
      spec('read_source', 'Read item n of your list in full: the article, paper or repository page, as text.', { n: { type: 'number', description: 'The item number from your list.' } }, ['n'], { n: 1 }),
      spec(
        'post_idea',
        "Pin an idea for the owner on the corkboard and put it in his in-tray, where one click gives it to the bear you name as a task. At most two a round, and only from an item you've read.",
        {
          title: { type: 'string', description: 'A short name for the idea.' },
          idea: { type: 'string', description: 'What it is, in one or two sentences.' },
          why: { type: 'string', description: "Why it matters for the owner's work, specifically." },
          firstStep: { type: 'string', description: 'A small first step the bear could take from here.' },
          source: { type: 'number', description: 'The item number it comes from.' },
          forBear: { type: 'string', enum: takers, description: 'Who would take the first step.' },
        },
        ['title', 'idea', 'why', 'firstStep', 'source', 'forBear'],
        { title: 'Visual calculations for share of shelf', idea: '...', why: '...', firstStep: '...', source: 1, forBear: takers[0] ?? 'Barnaby' },
      ),
    );
    const readItems = new Set<number>();
    handlers.set('read_source', async (a) => {
      const n = typeof a.n === 'number' ? Math.floor(a.n) : NaN;
      const item = await p.research.candidate(task.id, n);
      if (!item) {
        return fail(`There's no item ${a.n} in this round's list.`);
      }
      if (used.reads >= LIMITS.reads) {
        return fail(`That's ${LIMITS.reads} items read this round: decide from what you have.`);
      }
      used.reads++;
      const text = await p.research.readPage(item.url);
      readItems.add(n);
      return ok(`${item.title}\n${item.source}${item.published ? `, ${item.published.slice(0, 10)}` : ''}\n${item.url}\n\n${text}`);
    });
    handlers.set('post_idea', async (a) => {
      const n = typeof a.source === 'number' ? Math.floor(a.source) : NaN;
      const item = await p.research.candidate(task.id, n);
      if (!item) {
        return fail(`"source" must be an item number from this round's list.`);
      }
      if (!readItems.has(n)) {
        return fail(`Read item ${n} with read_source first, so the idea rests on what it actually says.`);
      }
      if (used.ideas >= LIMITS.ideas) {
        return fail(`That's ${LIMITS.ideas} ideas this round: keep the rest for your result.`);
      }
      const target = p.host.roster().find((b) => b.name.toLowerCase() === str(a.forBear).toLowerCase() && b.home !== 'council' && b.id !== bear.id);
      if (!target) {
        return fail(`forBear must be one of ${takers.join(', ')}.`);
      }
      const fields = {
        title: str(a.title),
        idea: str(a.idea),
        why: str(a.why ?? a.whyItMatters ?? a.why_it_matters),
        firstStep: str(a.firstStep ?? a.first_step),
      };
      const missing = Object.entries(fields)
        .filter(([, v]) => !v)
        .map(([k]) => k);
      if (missing.length) {
        return fail(`post_idea is missing ${missing.map((k) => `"${k}"`).join(', ')}: an idea needs a title, the idea, why it matters and a first step.`);
      }
      used.ideas++;
      const { approval } = await proposed({
        kind: 'research.idea',
        bearId: bear.id,
        taskId: task.id,
        title: `Idea: ${truncate(fields.title, 90)}`,
        text: ideaText(fields, target.name, { title: item.title, name: item.source, url: item.url }),
        payload: { ...fields, bear: target.id, url: item.url, sourceTitle: item.title, sourceName: item.source, summary: truncate(item.summary, 600) },
      });
      if (approval.status === 'reviewing') {
        // The council pins the ideas it passes.
        return ok(`Sent to the council as ${approval.id}. If it passes, it's pinned on the corkboard and goes to the owner's in-tray, ready to give to ${target.name}.`);
      }
      const text = truncate(oneLine(`💡 ${fields.title}: ${fields.idea} (${item.source})`), 400);
      await p.host.store.appendBoard({ from: bear.id, to: USER_ID, kind: 'post', text, taskId: task.id });
      p.host.event({ kind: 'post', bearId: bear.id, otherId: USER_ID, taskId: task.id, title: text });
      p.host.refresh('board');
      return ok(`Pinned on the corkboard and in the owner's in-tray as ${approval.id}, ready to give to ${target.name}.`);
    });
    context.push(
      "# Research round\n\nYour list of new items is in the task. read_source reads one in full; post_idea pins an idea for the owner (only from an item you've read). Ideas he takes become tasks for the bear you name.",
    );
  }

  // The data tools come with the Power BI sign-in or the client folders set up (each tool is re-sent with every step).
  const working = doesWork(bear, task) && (settings.data.signInFolder !== '' || settings.outputs.adHocRoot !== '');
  if (settings.readFolders.length) {
    context.push(
      `# Folders you can read\n\nBesides the workspace, you can read (never change) the files in:\n${settings.readFolders.map((f) => `- ${f}`).join('\n')}\nUse read_file with the full path; on a folder it lists what's inside. ${
        working
          ? 'read_file reads text files (Markdown, CSV, JSON, scripts, the .tmdl files of a Power BI project); read_table reads Excel workbooks and CSV files as tables. PowerPoint and .pbix files can\'t be read.'
          : 'Text files only (Markdown, CSV, JSON, scripts): Excel, Power BI and PowerPoint files can\'t be read.'
      }`,
    );
  }

  if (working) {
    addDataTools(p, task, specs, handlers, context);
  }

  // Work for the owner that a bear can't deliver without him comes to him as a question, not a write-up of why not.
  // (A revision for the council says so in its result instead: the council decides what happens next.)
  const canAsk = doesWork(bear, task) && resultIsYours(task) && !task.refs?.council;
  if (canAsk) {
    addAskTool(bear, specs, handlers);
  }
  if (working && task.deliver === 'workbook') {
    beforeComplete = deliverableGate(p, task, canAsk);
    context.push(
      `# What you owe\n\nThis request needs an Excel workbook back: the requester wants a file, a list or numbers, not a description. You can't finish without one: make it with make_workbook, and say in your result what it holds.${
        canAsk ? " If you can't get what it needs, call ask_john_paul with your question and what you've found. Never finish with a write-up of why you couldn't." : " If you truly can't, say exactly what's missing in the first line of your result."
      }`,
    );
  }

  if (isBau && p.bau.active()) {
    addBauTools(p, bear, task, specs, handlers, context, used, proposed);
  }

  addCouncilTools(p, task, specs, handlers);

  return { specs, handlers, context, handoffEmail: mailOn && isPa, beforeComplete };
}

/** The work a desk bear does for the owner (jobs, questions, revisions, Data Desk tickets): not the post, research, the
 * council, reply drafts or BAU rounds. */
export function doesWork(bear: BearConfig, task: Task): boolean {
  return bear.home === 'desk' && !['mail', 'research', 'review', 'check', 'draft', 'bau'].includes(task.kind ?? '');
}

/**
 * A request for a workbook isn't finished without one: complete_task is turned down until the bear has made it (the
 * bear can ask the owner instead). In a council revision the last version's workbook counts, and after two refusals
 * the revision goes back to the council as it is, which judges whether it delivers.
 */
export function deliverableGate(p: Pick<Phase2, 'host'>, task: Task, canAsk: boolean): () => string | null {
  let refused = 0;
  return () => {
    const tasks = p.host.store.tasks;
    if (tasks.get(task.id)?.files?.length) {
      return null;
    }
    const previous = task.refs?.council && task.parentId ? tasks.get(task.parentId) : undefined;
    if (previous?.files?.length || (!canAsk && refused >= 2)) {
      return null;
    }
    refused++;
    return canAsk
      ? "Not finished: this request needs an Excel workbook, and you haven't made one. Make it with make_workbook (from your saved query results, or rows you give), then finish. If you can't get what it needs (it isn't in any model or file you can reach, or only the owner can decide something), call ask_john_paul with your question and what you've found so far. Don't finish with a write-up of why you couldn't."
      : "Not finished: this request needs an Excel workbook, and you haven't made one. Make it with make_workbook, then finish. If you truly can't, say exactly what's missing in the first line of your result.";
  };
}

/** ask_john_paul: the bear's question ends its task; his answer comes back to it as a follow-up with everything so far. */
function addAskTool(bear: BearConfig, specs: ToolSpec[], handlers: Map<string, ToolHandler>): void {
  specs.push(
    spec(
      'ask_john_paul',
      "Ask the owner for what only he has or can decide, when you can't deliver without it: a file or data you can't reach, access, which period or definition to use. This ends your task: your question and what you've done so far go to the top of his in-tray, and his answer comes back to you as a new task with all of it. Look first (the models, the files, the email): don't ask what your tools can find.",
      {
        question: { type: 'string', description: 'Your question, in one or two plain sentences he can answer quickly.' },
        sofar: { type: 'string', description: "What you've done and found so far (the models and files you checked, what's there and what isn't), and what you'll do once he answers." },
      },
      ['question', 'sofar'],
      {
        question: "The September XGS report isn't in any folder I can read. Where is it saved?",
        sofar: 'The October report (400 BANNERB off-licences) is in Documents\\Client. I need September (424) to list the 24 stores that dropped out.',
      },
    ),
  );
  handlers.set('ask_john_paul', async (a) => {
    const question = truncate(oneLine(str(a.question)), 600);
    if (!question) {
      return fail('ask_john_paul needs your "question".');
    }
    const sofar = truncate(str(a.sofar), 6000);
    return {
      text: `Asked. Your task ends here, and his answer comes back to ${bear.name} as a new task.`,
      complete: { result: `**I need you:** ${question}\n\n${sofar || '(Nothing more to add.)'}`, needs: question },
    };
  });
}

const DATA = { queries: 15, describes: 6, tables: 10, workbookTables: 30, workbooks: 4, loads: 40, summaries: 20 };
const RESULT_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
const TABLE_FILE = /\.(xlsx|xlsm|csv)$/i;

export { tableText };

/**
 * The tools a desk bear needs to do data work for real: the owner's published Power BI models (read-only DAX), Excel
 * and CSV files, and house-style workbooks. A query's rows are saved in the office (`work/<task>/<name>.csv`) so a
 * workbook can be built from them without the bear copying data out; the workbook is written in the office
 * (`outputs/<task>/`) and goes to the client's folder only on the owner's OK.
 */
function addDataTools(p: Phase2, task: Task, specs: ToolSpec[], handlers: Map<string, ToolHandler>, context: string[]): void {
  const settings = p.host.settings();
  const store = p.host.store;
  const bridge = p.host.bridge;
  const base = { signInFolder: settings.data.signInFolder, workspaces: settings.data.workspaces };
  const workDir = path.join(store.root, 'work', task.id);
  const count = { queries: 0, describes: 0, tables: 0, workbooks: 0, loads: 0, summaries: 0 };
  const taskMail = task.refs?.mail ?? [];
  // A workbook job may need a year of monthly files.
  const tablesMax = task.deliver === 'workbook' ? DATA.workbookTables : DATA.tables;
  let modelList: { workspace: string; model: string }[] | null = null;

  if (settings.data.signInFolder) {
    specs.push(
      spec(
        'list_models',
        "List the owner's published Power BI models you may query (read-only), with their workspaces. search narrows it by name.",
        { search: { type: 'string', description: 'Optional: part of a model or workspace name, for example "banneri" or "Client".' } },
        [],
        { search: 'banneri' },
      ),
      spec(
        'describe_model',
        "A model's tables, their columns (with types) and its measures, so you can write a DAX query against it.",
        {
          model: { type: 'string', description: 'The model name, from list_models.' },
          workspace: { type: 'string', description: 'Optional: its workspace, when two have a model of that name.' },
        },
        ['model'],
        { model: 'banneri' },
      ),
      spec(
        'query_model',
        `Run one DAX query against a model, read-only (it must start with EVALUATE or DEFINE). All its rows (up to 100,000) are saved under the name you give, for make_workbook; the first rows come back to you. Ask for what the deliverable needs, for example SUMMARIZECOLUMNS with the measures, and filter with the model's own date or period columns. At most ${DATA.queries} queries in a task.`,
        {
          model: { type: 'string', description: 'The model name, from list_models.' },
          workspace: { type: 'string', description: 'Optional: its workspace, when two have a model of that name.' },
          dax: { type: 'string', description: 'The DAX query: EVALUATE … (or DEFINE … EVALUATE …).' },
          name: { type: 'string', description: 'A short name for the result, letters, digits, _ or -, for example "banner_sd".' },
        },
        ['model', 'dax', 'name'],
        { model: 'banneri', dax: "EVALUATE TOPN(10, 'd_Stores')", name: 'stores' },
      ),
    );
    handlers.set('list_models', async (a) => {
      modelList ??= (await bridge.call<{ models: { workspace: string; model: string }[] }>('pbi.models', base, 120_000)).models;
      const search = str(a.search).toLowerCase();
      const hits = modelList.filter((m) => !search || m.model.toLowerCase().includes(search) || m.workspace.toLowerCase().includes(search));
      if (!hits.length) {
        return ok(`No model matches "${str(a.search)}". There are ${modelList.length} in all; try a shorter search.`);
      }
      return ok(hits.slice(0, 80).map((m) => `${m.workspace}: ${m.model}`).join('\n') + (hits.length > 80 ? `\n… and ${hits.length - 80} more: narrow the search.` : ''));
    });
    handlers.set('describe_model', async (a) => {
      if (count.describes >= DATA.describes) {
        return fail(`That's ${DATA.describes} model descriptions in this task: work from what you have.`);
      }
      count.describes++;
      const d = await bridge.call<{ workspace: string; model: string; tables: { name: string; hidden: boolean; columns: { name: string; type: string; hidden: boolean }[]; measures: { name: string; expression: string }[] }[] }>(
        'pbi.describe',
        { ...base, model: str(a.model), workspace: str(a.workspace) },
        180_000,
      );
      const shown = d.tables.filter((t) => !t.hidden && !/^(DateTableTemplate|LocalDateTable)_/.test(t.name));
      const lines = shown.map((t) =>
        [
          `${t.name}: ${t.columns.filter((c) => !c.hidden).map((c) => `${c.name} (${c.type.toLowerCase()})`).join(', ') || 'no columns'}`,
          ...(t.measures.length ? [`  measures: ${t.measures.map((m) => m.name).join(', ')}`] : []),
        ].join('\n'),
      );
      const hidden = d.tables.filter((t) => t.hidden || /^(DateTableTemplate|LocalDateTable)_/.test(t.name)).map((t) => t.name);
      return ok(truncate(`${d.model} (${d.workspace}): ${shown.length} tables.\n${lines.join('\n')}${hidden.length ? `\nHidden: ${hidden.join(', ')}` : ''}`, 14_000));
    });
    handlers.set('query_model', async (a) => {
      const name = str(a.name);
      if (!RESULT_NAME.test(name)) {
        return fail('name must start with a letter and use only letters, digits, _ or - (at most 40).');
      }
      if (count.queries >= DATA.queries) {
        return fail(`That's ${DATA.queries} queries in this task: build the workbook from the results you have.`);
      }
      count.queries++;
      const saveTo = path.join(workDir, `${name}.csv`);
      const r = await bridge.call<{ workspace: string; model: string; columns: string[]; rowCount: number; rows: Record<string, unknown>[]; capped?: boolean }>(
        'pbi.query',
        { ...base, model: str(a.model), workspace: str(a.workspace), dax: str(a.dax), saveTo },
        300_000,
      );
      await store.appendLog(task.assignee, { type: 'tool', text: `Queried ${r.model}: ${r.rowCount} rows saved as "${name}"${r.capped ? ' (may be cut short)' : ''}`, taskId: task.id });
      // Power BI hands back at most 100,000 rows: a result that size may be missing rows, and its totals with them.
      const capped = r.capped ? `\nWarning: Power BI returns at most ${r.rowCount.toLocaleString('en-IE')} rows, so this may be cut short. Group or filter it in the query (SUMMARIZECOLUMNS) before you total anything.` : '';
      return ok(
        `${r.rowCount} row${r.rowCount === 1 ? '' : 's'} from ${r.model} (${r.workspace}), saved as "${name}" for make_workbook.${capped}${r.rowCount ? `\n${tableText(r.columns, r.rows.map((row) => r.columns.map((c) => row[c])))}` : ''}`,
      );
    });
  }

  specs.push(
    spec(
      'read_table',
      `Read an Excel workbook (.xlsx, .xlsm) or CSV file in the workspace or your read folders as a table: its sheets, and up to 200 rows from startRow. Formulas come back as their last saved values.${
        taskMail.length ? " For an Excel or CSV file attached to this task's email, give email and attachment (its number, as read_email lists them) instead of path: the whole file is read, not the preview." : ''
      } At most ${tablesMax} reads in this task.`,
      {
        path: { type: 'string', description: 'The full path (or a workspace path) of the file.' },
        ...(taskMail.length
          ? {
              email: { type: 'string', description: `Instead of path: the email the file is attached to (${taskMail.join(', ')}).` },
              attachment: { type: 'number', description: "With email: the attachment's number, as read_email lists them (1 is the first)." },
            }
          : {}),
        sheet: { type: 'string', description: 'Optional: the sheet (the first one if left out).' },
        startRow: { type: 'number', description: 'Optional: the first row to read (1 is the top).' },
        maxRows: { type: 'number', description: 'Optional: how many rows (at most 200).' },
      },
      taskMail.length ? [] : ['path'],
      taskMail.length ? { email: taskMail[0], attachment: 1, sheet: 'Pivot Summary', maxRows: 60 } : { path: 'C:\\Data\\Stores.xlsx', sheet: 'Sheet1' },
    ),
  );
  // An attachment is saved once per task, inside the office (`mail/files/<email>/`), then read like any file.
  const attachments = new Map<string, string>();
  const attachmentFile = async (id: string, n: unknown): Promise<{ path: string } | { error: string }> => {
    if (!taskMail.includes(id)) {
      return { error: `You can only read the attachments of this task's email${taskMail.length === 1 ? '' : 's'}: ${taskMail.join(', ') || 'none'}.` };
    }
    const message = await p.mail.message(id);
    const entry = p.mail.entry(id);
    if (!message || !entry) {
      return { error: `There's no stored email ${id}.` };
    }
    const number = Math.floor(Number(n));
    const att = number >= 1 ? message.attachments[number - 1] : undefined;
    if (!att) {
      return { error: `${id} has ${message.attachments.length} attachment(s): give attachment as its number (1 to ${message.attachments.length}).` };
    }
    if (!TABLE_FILE.test(att.name)) {
      return { error: `Attachment ${number} (${att.name}) isn't an Excel workbook or CSV file: read it with read_email.` };
    }
    const key = `${id}#${att.name.toLowerCase()}`;
    const known = attachments.get(key);
    if (known) {
      return { path: known };
    }
    const saved = await bridge.call<{ files: { name: string; path: string }[]; missing: string[]; entryId?: string }>(
      'mail.saveAttachments',
      {
        entryId: entry.entryId,
        storeId: entry.storeId,
        names: [att.name],
        folder: path.join(store.root, 'mail', 'files', id),
        officeRoot: store.root,
        // To find it if it was moved since it was fetched (its id is then stale).
        receivedAt: message.receivedAt,
        subject: message.subject,
      },
      120_000,
    );
    if (saved.entryId && saved.entryId !== entry.entryId) {
      await p.mail.record(id, 'found in another folder (moved since it was fetched)', { entryId: saved.entryId, storeId: entry.storeId });
    }
    const file = saved.files[0];
    if (!file) {
      return { error: `${att.name} isn't on ${id} in Outlook any more.` };
    }
    attachments.set(key, file.path);
    return { path: file.path };
  };
  /** The file a tool names: an attachment of the task's email, or a path in the workspace or the read folders. */
  const fileFor = async (a: Record<string, unknown>): Promise<{ path: string } | { error: string }> => {
    const email = str(a.email).toUpperCase();
    if (email) {
      return attachmentFile(email, a.attachment);
    }
    const resolved = resolveInWorkspace(p.host.roots(), str(a.path));
    if (!resolved.ok) {
      return { error: resolved.error };
    }
    if (SECRET_FILE.test(path.basename(resolved.absPath))) {
      return { error: "That file looks like it holds keys, tokens or passwords, so bears don't read it." };
    }
    return { path: resolved.absPath };
  };
  handlers.set('read_table', async (a) => {
    const found = await fileFor(a);
    if ('error' in found) {
      return fail(found.error);
    }
    const file = found.path;
    if (count.tables >= tablesMax) {
      return fail(`That's ${tablesMax} tables read in this task: work from what you have.`);
    }
    count.tables++;
    const maxRows = Math.min(200, Math.max(1, Number(a.maxRows) || 60));
    const r = await bridge.call<{ sheets: { name: string; rows: number; columns: number }[]; sheet: string | null; startRow: number; rows: unknown[][]; more: boolean }>(
      'files.readTable',
      { path: file, sheet: str(a.sheet), startRow: Number(a.startRow) || 1, maxRows },
      120_000,
    );
    const sheets = r.sheets.length ? `Sheets: ${r.sheets.map((s) => `${s.name} (${s.rows} rows × ${s.columns} columns)`).join('; ')}.\n` : '';
    const head = r.rows[0] ?? [];
    return ok(
      `${sheets}${r.sheet ? `"${r.sheet}", ` : ''}rows ${r.startRow} to ${r.startRow + Math.max(0, r.rows.length - 1)}${r.more ? ' (more below: read on with startRow, or load the whole sheet with load_table)' : ''}:\n${tableText(head.map(String), r.rows.slice(1))}`,
    );
  });

  // Big files and many files: saved and totalled in the office, so the rows never pass through the bear.
  const fileArgs = {
    path: { type: 'string', description: 'The full path (or a workspace path) of the file.' },
    ...(taskMail.length
      ? {
          email: { type: 'string', description: `Instead of path: the email the file is attached to (${taskMail.join(', ')}).` },
          attachment: { type: 'number', description: "With email: the attachment's number, as read_email lists them (1 is the first)." },
        }
      : {}),
  };
  specs.push(
    spec(
      'load_table',
      `Save a whole sheet (or CSV) as a result in the office without reading it all yourself: for a file too big to read (thousands of rows), or many files to stack into one table. The header row is found by itself (or give headerRow). tags adds columns with one value each, such as {"Year": "2025", "Month": "07"}, and append adds the rows to a result you saved before (columns are matched by name), so a year of monthly files becomes one table. Then total it with summarise_table, or make a sheet of it with make_workbook. You see the columns, the row count and the first rows. At most ${DATA.loads} loads in a task.`,
      {
        ...fileArgs,
        sheet: { type: 'string', description: 'Optional: the sheet (the first one if left out).' },
        headerRow: { type: 'number', description: 'Optional: the row with the column names (1 is the top), if the first full row isn\'t it.' },
        name: { type: 'string', description: 'A short name for the result, letters, digits, _ or -, for example "vms".' },
        append: { type: 'boolean', description: 'Add these rows to the result of that name you saved before.' },
        tags: { type: 'object', description: 'Optional: columns to add with one value each, for example {"Year": "2026", "Month": "07"}.' },
      },
      ['name'],
      taskMail.length ? { email: taskMail[0], attachment: 1, sheet: 'Core', name: 'vms', tags: { Category: 'VMS' } } : { path: 'C:\\Data\\Sales.xlsx', name: 'sales' },
    ),
    spec(
      'summarise_table',
      'Total a saved result (from query_model, load_table or summarise_table) into a new one, saved for make_workbook: add up sum columns for each combination of groupBy columns (none: one total row). filter keeps only rows whose column has one of the values given, exclude drops them (a "Grand Total" row, say), count adds the number of rows. pivot puts a column\'s values side by side (pivot "Year": 2025 and 2026 totals in one row), and change: true with two values adds the change and the % change. sortBy a result column (biggest first, unless descending is false) and top keeps the first N. Numbers written like 1,234, €38,915, (120) or 12% are understood.',
      {
        from: { type: 'string', description: 'The saved result to total.' },
        name: { type: 'string', description: 'A short name for the new result.' },
        groupBy: { type: 'array', items: { type: 'string' }, description: 'The columns to total by, for example ["Store Name"].' },
        sum: { type: 'array', items: { type: 'string' }, description: 'The number columns to add up.' },
        count: { type: 'boolean', description: 'Add the number of rows in each group.' },
        filter: { type: 'object', description: 'Keep only rows where each column has one of these values: {"Year": ["2025", "2026"]}.' },
        exclude: { type: 'object', description: 'Drop rows where a column has one of these values: {"Store Name": "Grand Total"}.' },
        pivot: { type: 'string', description: 'Optional: a column whose values become side-by-side totals (Year, say).' },
        change: { type: 'boolean', description: 'With a pivot of two values: add the change and the % change for each sum.' },
        sortBy: { type: 'string', description: 'Optional: a column of the result to sort by.' },
        descending: { type: 'boolean', description: 'false sorts smallest first (or A to Z).' },
        top: { type: 'number', description: 'Optional: keep only the first N rows after sorting.' },
      },
      ['from', 'name'],
      { from: 'actuals', name: 'yoy_by_store', groupBy: ['Depot'], sum: ['Sales'], pivot: 'Year', change: true, exclude: { 'Depot': ['Grand Total', '(blank)'] }, sortBy: 'Change Sales' },
    ),
  );
  handlers.set('load_table', async (a) => {
    const name = str(a.name);
    if (!RESULT_NAME.test(name)) {
      return fail('name must start with a letter and use only letters, digits, _ or - (at most 40).');
    }
    if (count.loads >= DATA.loads) {
      return fail(`That's ${DATA.loads} loads in this task: work with what you have.`);
    }
    const found = await fileFor(a);
    if ('error' in found) {
      return fail(found.error);
    }
    count.loads++;
    const r = await bridge.call<{ sheet: string | null; headerRow: number; columns: string[]; rowCount: number; added: number; rows: unknown[][] }>(
      'files.loadTable',
      { path: found.path, sheet: str(a.sheet), headerRow: Number(a.headerRow) || null, saveTo: path.join(workDir, `${name}.csv`), append: a.append === true, tags: isRecord(a.tags) ? a.tags : {} },
      180_000,
    );
    await store.appendLog(task.assignee, { type: 'tool', text: `Loaded ${r.added} rows${r.sheet ? ` from "${r.sheet}"` : ''} as "${name}" (${r.rowCount} in all)`, taskId: task.id });
    return ok(
      `${a.append === true ? `Added ${r.added} rows to` : `Saved ${r.added} rows as`} "${name}"${r.sheet ? ` from "${r.sheet}"` : ''} (header row ${r.headerRow}; ${r.rowCount} rows in all). Columns: ${r.columns.join(', ')}.${r.rows.length ? `\n${tableText(r.columns, r.rows, 3_000)}` : ''}`,
    );
  });
  handlers.set('summarise_table', async (a) => {
    const from = str(a.from);
    const name = str(a.name);
    if (!RESULT_NAME.test(from) || !RESULT_NAME.test(name)) {
      return fail('from and name are saved results\' names: letters, digits, _ or - (at most 40).');
    }
    if (count.summaries >= DATA.summaries) {
      return fail(`That's ${DATA.summaries} summaries in this task: build the workbook from what you have.`);
    }
    const source = path.join(workDir, `${from}.csv`);
    if (!(await exists(source))) {
      return fail(`There's no saved result "${from}" in this task. Save one with load_table or query_model first.`);
    }
    count.summaries++;
    const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : typeof v === 'string' && v.trim() ? [v] : []);
    const r = await bridge.call<{ columns: string[]; rowCount: number; rows: unknown[][]; pivots: string[] }>(
      'files.summarise',
      {
        source,
        saveTo: path.join(workDir, `${name}.csv`),
        groupBy: list(a.groupBy),
        sum: list(a.sum),
        count: a.count === true,
        filter: isRecord(a.filter) ? a.filter : {},
        exclude: isRecord(a.exclude) ? a.exclude : {},
        pivot: str(a.pivot) || null,
        change: a.change === true,
        sortBy: str(a.sortBy),
        descending: a.descending !== false,
        top: Number(a.top) || 0,
      },
      120_000,
    );
    return ok(`${r.rowCount} row${r.rowCount === 1 ? '' : 's'} saved as "${name}" for make_workbook.${r.pivots.length ? ` Pivot values: ${r.pivots.join(', ')}.` : ''}\n${tableText(r.columns, r.rows)}`);
  });

  const root = settings.outputs.adHocRoot;
  const clients = root ? clientFolderNames(listFolders(root)) : [];
  const aliases = settings.outputs.clientFolders;
  const formats = ['text', 'quantity', 'number', 'count', 'percent', 'date'];
  specs.push(
    spec(
      'make_workbook',
      "Make the Excel workbook the work calls for, in the owner's house style (title, header row, totals, number formats, frozen headers, filters). Each sheet comes either from a saved result (query: its name, from query_model, load_table or summarise_table) with the columns you choose and rename, or from rows you give (a small summary table). It's saved in the office for the owner to check; when he OKs it, it goes to the client's folder and is attached to the reply. Making it again with the same client and title replaces it. Say in your result what's in it.",
      {
        client: clients.length
          ? { type: 'string', description: `The client folder it belongs in: ${[...clients, ...Object.keys(aliases).map((k) => `${k} (= ${aliases[k]})`)].join(', ')}.` }
          : { type: 'string', description: 'The client it is for, for example "Client".' },
        title: { type: 'string', description: 'What it is, in a few words, for the file name: "Banneri SD distribution P11".' },
        sheets: {
          type: 'array',
          description: 'One to eight sheets.',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', description: 'The sheet tab, at most 31 characters.' },
              title: { type: 'string', description: 'Optional: the title at the top of the sheet.' },
              query: { type: 'string', description: 'A saved result to fill it from (its name, from query_model, load_table or summarise_table).' },
              columns: {
                type: 'array',
                description: 'The columns, in order. With query: {from: the result column, name: its heading, format}; left out, every column as it is. With rows: {name, format}.',
                items: {
                  type: 'object',
                  properties: {
                    from: { type: 'string', description: 'With query: the result column.' },
                    name: { type: 'string', description: 'The heading.' },
                    format: { type: 'string', enum: formats, description: 'quantity: whole numbers; number: two decimals; count; percent (0.25 is 25%); date; text.' },
                  },
                },
              },
              rows: { type: 'array', description: 'Without query: the rows, each a list of values in column order.', items: { type: 'array' } },
              total: { type: 'boolean', description: 'Add a total row for the number columns.' },
              heatmap: { type: 'boolean', description: 'Shade the number columns from low to high (for a grid like store by month).' },
              notes: { type: 'string', description: 'Optional: a few lines under the table (the source, the data date, what to watch).' },
            },
          },
        },
      },
      ['client', 'title', 'sheets'],
      {
        client: clients[0] ?? 'Client',
        title: 'Banneri SD distribution P11',
        sheets: [{ name: 'Distribution', query: 'banner_sd', columns: [{ from: 'Store Name', name: 'Store', format: 'text' }, { from: 'Distribution', name: 'Distribution', format: 'percent' }], total: false }],
      },
    ),
  );
  handlers.set('make_workbook', async (a) => {
    if (count.workbooks >= DATA.workbooks) {
      return fail(`That's ${DATA.workbooks} workbooks in this task.`);
    }
    const title = truncate(oneLine(str(a.title)), 80);
    if (!title) {
      return fail('Give the workbook a title (for its file name).');
    }
    const client = clients.length ? resolveClientFolder(str(a.client), clients, aliases) : { folder: oneLine(str(a.client)) || 'General' };
    if ('error' in client) {
      return fail(client.error);
    }
    const sheets = Array.isArray(a.sheets) ? a.sheets.filter(isRecord) : [];
    if (!sheets.length) {
      return fail('A workbook needs at least one sheet.');
    }
    const built: Record<string, unknown>[] = [];
    for (const [i, sheet] of sheets.entries()) {
      const query = str(sheet.query);
      const out: Record<string, unknown> = {
        name: str(sheet.name) || `Sheet ${i + 1}`,
        title: str(sheet.title),
        total: sheet.total === true,
        heatmap: sheet.heatmap === true,
        notes: str(sheet.notes),
        columns: Array.isArray(sheet.columns) ? sheet.columns.filter(isRecord) : [],
      };
      if (query) {
        if (!RESULT_NAME.test(query)) {
          return fail(`Sheet ${i + 1}: "${query}" isn't a saved result's name.`);
        }
        const csv = path.join(workDir, `${query}.csv`);
        if (!(await exists(csv))) {
          return fail(`Sheet ${i + 1}: there's no saved result "${query}" in this task. Save it with query_model, load_table or summarise_table first.`);
        }
        out.csv = csv;
      } else if (Array.isArray(sheet.rows)) {
        out.rows = sheet.rows.filter(Array.isArray).slice(0, 5_000);
      } else {
        return fail(`Sheet ${i + 1} needs a query (a saved result) or rows.`);
      }
      built.push(out);
    }
    count.workbooks++;
    const name = workbookName(client.folder, title, p.host.now());
    const target = path.join(store.root, 'outputs', task.id, name);
    const made = await bridge.call<{ path: string; sheets: { name: string; rows: number; columns: string[] }[] }>(
      'files.writeWorkbook',
      { path: target, title, sheets: built },
      180_000,
    );
    await store.mutateTasks((q) =>
      q.addFile(task.id, { path: made.path, name, client: client.folder, sheets: made.sheets.map((s) => ({ name: s.name, rows: s.rows })), at: nowIso(), filedAt: null }, nowIso()),
    );
    await store.appendLog(task.assignee, { type: 'tool', text: `Made ${name}`, taskId: task.id });
    return ok(
      `Saved "${name}" (${made.sheets.map((s) => `${s.name}: ${s.rows} rows; ${s.columns.join(', ')}`).join(' | ')}). the owner opens it from your result; on his OK it goes to the ${client.folder} folder and is attached to the reply.`,
    );
  });

  context.push(
    [
      '# Data and files',
      settings.data.signInFolder
        ? "You can query the owner's published Power BI models, read-only: list_models finds them, describe_model shows a model's tables, columns and measures, and query_model runs a DAX query and saves its rows. Look before you say data isn't there."
        : "Power BI models can't be queried here (no sign-in is set up).",
      'read_table reads Excel and CSV files, including ones attached to the email a task came from (email and attachment: the whole file, not the preview). For a big file or many files, load_table saves them in the office and summarise_table totals them (by group, with a year-on-year pivot), so you never read every row. When the work is a report, a list or numbers someone asked for, make the deliverable a real workbook with make_workbook, from your saved query results, and say in your result what it holds, where the numbers come from and how fresh they are.',
      "Never invent numbers: if you can't get something, say what you tried.",
    ].join('\n'),
  );
}

function listFolders(root: string): string[] {
  try {
    return fsSync.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {
    return [];
  }
}

async function exists(file: string): Promise<boolean> {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

/**
 * Bearistotle's tools: the register's status, marks, routine drafts and re-run offers in every task; improvements in
 * Friday's round (through the council); new pieces in the monthly look for routine work.
 */
function addBauTools(
  p: Phase2,
  bear: BearConfig,
  task: Task,
  specs: ToolSpec[],
  handlers: Map<string, ToolHandler>,
  context: string[],
  used: Record<'bauDrafts' | 'marks' | 'reruns' | 'pieces', number>,
  proposed: (approval: Parameters<ApprovalService['create']>[0]) => Promise<{ approval: Awaited<ReturnType<ApprovalService['create']>>; where: string }>,
): void {
  const round = task.refs?.bau ?? null;
  const active = p.bau.pieces().filter((x) => x.active);
  const takers = p.host
    .roster()
    .filter((b) => b.home !== 'council')
    .map((b) => b.name);
  const pieceId = { type: 'string', description: 'A piece id from the register, like BAU-011.' };
  const findPiece = (v: unknown) => p.bau.piece(str(v));
  specs.push(
    spec(
      'bau_status',
      "The BAU register: every piece with this period's status, or one piece in full (what it is, how the office checks it, its SOP, recent periods, its routine email or re-runnable task).",
      { pieceId: { type: 'string', description: 'Optional: a piece id like BAU-011, for its details.' } },
      [],
      { pieceId: 'BAU-011' },
    ),
    spec(
      'mark_bau',
      "Mark this period of a piece done (say what shows it) or skipped (say why), when the office can't see it by itself.",
      {
        pieceId,
        status: { type: 'string', enum: ['done', 'skipped'], description: 'done or skipped.' },
        note: { type: 'string', description: 'What shows it is done, or why it is skipped this time.' },
      },
      ['pieceId', 'status', 'note'],
      { pieceId: 'BAU-043', status: 'done', note: 'The October push is in the service: the owner said so on the board.' },
    ),
    spec(
      'prepare_bau_draft',
      "Save a piece's routine email in the owner's Outlook Drafts with its attachments, the recipients copied from the last one he sent. Never sent: he checks it and sends it. Only for pieces with a routine email in the register, once a period.",
      { pieceId, body: { type: 'string', description: "Optional: the email text, greeting to sign-off, in the owner's voice. Leave it out for the register's wording." } },
      ['pieceId'],
      { pieceId: 'BAU-011' },
    ),
    spec(
      'propose_rerun',
      "Offer the owner a re-run of a piece's scheduled task that failed or didn't run. It waits in his in-tray and runs only when he OKs it.",
      { pieceId, why: { type: 'string', description: 'What went wrong, from the evidence.' } },
      ['pieceId', 'why'],
      { pieceId: 'BAU-010', why: "The Monday build didn't run: the laptop was off at 07:30." },
    ),
  );
  handlers.set('bau_status', async (a) => {
    const id = str(a.pieceId);
    if (id) {
      const piece = findPiece(id);
      if (!piece) {
        return fail(`There's no piece ${id}. The ids are ${active.map((x) => x.id).join(', ')}.`);
      }
      const extra = [
        piece.draft ? `Routine email: “${piece.draft.subject}”${piece.draft.attach.length ? ` with ${piece.draft.attach.length} attachment(s)` : ''} (prepare_bau_draft).` : '',
        piece.rerun ? `Re-runnable scheduled task: ${piece.rerun} (propose_rerun).` : '',
        piece.trigger ? `Started or fed by emails like: ${piece.trigger}` : '',
        piece.notes ? `Notes: ${piece.notes}` : '',
      ].filter(Boolean);
      return ok([p.bau.pieceSummary(piece), ...extra].join('\n'));
    }
    const lines = active.map((x) => {
      const s = p.bau.statusOf(x.id);
      return `- ${x.id} ${x.name} (${x.client}; ${CADENCE_WORDS[x.cadence].toLowerCase()}, due ${dueText(x)}): ${s ? `${STATUS_WORDS[s.status]}. ${truncate(s.evidence, 160)}` : 'not checked yet'}`;
    });
    return ok(`The BAU register (${lines.length} active pieces):\n${lines.join('\n')}`);
  });
  handlers.set('mark_bau', async (a) => {
    const status = str(a.status);
    const note = str(a.note);
    if (status !== 'done' && status !== 'skipped') {
      return fail('status must be done or skipped.');
    }
    if (!note) {
      return fail('mark_bau needs a "note": what shows it is done, or why it is skipped.');
    }
    if (used.marks >= LIMITS.marks) {
      return fail(`That's ${LIMITS.marks} marks in this task.`);
    }
    used.marks++;
    return ok(await p.bau.mark(str(a.pieceId), status, note, bear.name));
  });
  handlers.set('prepare_bau_draft', async (a) => {
    const piece = findPiece(a.pieceId);
    if (!piece) {
      return fail(`There's no piece ${str(a.pieceId)} in the register.`);
    }
    if (!piece.draft) {
      return fail(`${piece.id} has no routine email in the register.`);
    }
    const body = typeof a.body === 'string' ? a.body.trim() : '';
    if (body.length > DRAFT_MAX) {
      return fail(`Keep the email under ${DRAFT_MAX} characters.`);
    }
    if (used.bauDrafts >= LIMITS.bauDrafts) {
      return fail(`That's ${LIMITS.bauDrafts} drafts in this task.`);
    }
    used.bauDrafts++;
    return ok(await p.bau.composeDraft(piece, body, bear, task.id));
  });
  handlers.set('propose_rerun', async (a) => {
    const piece = findPiece(a.pieceId);
    if (!piece?.rerun) {
      return fail(piece ? `${piece.id} has no scheduled task the register lets the office re-run.` : `There's no piece ${str(a.pieceId)} in the register.`);
    }
    if (used.reruns >= LIMITS.reruns) {
      return fail(`That's ${LIMITS.reruns} re-run offers in this task.`);
    }
    used.reruns++;
    return ok(await p.bau.proposeRerun(piece, truncate(str(a.why), 600), bear, task.id));
  });

  if (round === 'improve') {
    specs.push(
      spec(
        'propose_bau_improvement',
        "Propose one concrete improvement to a piece of the owner's routine work. It goes to the council, then to his in-tray, where one click gives it to the bear you name. One per piece; this week's limit is in the task.",
        {
          pieceId,
          title: { type: 'string', description: 'A short name for the improvement.' },
          idea: { type: 'string', description: 'What changes, in one to three sentences: the file, step, script or check.' },
          why: { type: 'string', description: 'What it saves or prevents each period, specifically.' },
          firstStep: { type: 'string', description: 'A first step the bear can take this week.' },
          forBear: { type: 'string', enum: takers, description: 'Who takes the first step.' },
        },
        ['pieceId', 'title', 'idea', 'why', 'firstStep', 'forBear'],
        { pieceId: 'BAU-061', title: 'Install the intervention analysis task', idea: '...', why: '...', firstStep: '...', forBear: takers[0] ?? 'Barnaby' },
      ),
    );
    handlers.set('propose_bau_improvement', async (a) => {
      const piece = p.bau.checkImprovement(str(a.pieceId));
      if (typeof piece === 'string') {
        return fail(piece);
      }
      const target = p.host.roster().find((b) => b.name.toLowerCase() === str(a.forBear).toLowerCase() && b.home !== 'council');
      if (!target) {
        return fail(`forBear must be one of ${takers.join(', ')}.`);
      }
      const fields = { title: improvementTitle(str(a.title)), idea: str(a.idea), why: str(a.why), firstStep: str(a.firstStep ?? a.first_step) };
      const missing = Object.entries(fields)
        .filter(([, v]) => !v)
        .map(([k]) => `"${k}"`);
      if (missing.length) {
        return fail(`propose_bau_improvement is missing ${missing.join(', ')}.`);
      }
      const { approval, where } = await proposed({
        kind: 'bau.improvement',
        bearId: bear.id,
        taskId: task.id,
        title: truncate(`Improve ${piece.id}: ${fields.title}`, 120),
        text: improvementText(fields, target.name, `${piece.id} ${piece.name}`),
        payload: { ...fields, bear: target.id, pieceId: piece.id, pieceName: piece.name, pieceSummary: p.bau.pieceSummary(piece) },
      });
      await p.bau.recordImprovement({ pieceId: piece.id, title: fields.title, idea: fields.idea, why: fields.why, firstStep: fields.firstStep, forBear: target.id }, approval);
      return ok(`Proposed as ${approval.id}: ${where}, ready to give to ${target.name}.`);
    });
  }

  if (round === 'discover') {
    specs.push(
      spec(
        'propose_bau_piece',
        "Propose adding a piece of routine work to the BAU register. It waits in the owner's in-tray; his OK adds it.",
        {
          name: { type: 'string', description: 'What it is, in a few words: "Banneri weekly sales file".' },
          client: { type: 'string', description: 'The client, or Internal.' },
          area: { type: 'string', description: 'Which part of the work: Daily refreshes, Client weekly, Otherclient monthly, Meetings and so on.' },
          kind: { type: 'string', enum: [...BAU_KINDS], description: 'work (done and sent), drop (data that arrives), refresh (automatic, can fail) or meeting.' },
          cadence: { type: 'string', enum: [...BAU_CADENCES], description: 'How often.' },
          weekday: { type: 'number', description: 'For weekly and fortnightly: 1 Monday … 5 Friday.' },
          day: { type: 'number', description: 'For monthly: the day of the month it is due.' },
          time: { type: 'string', description: 'When it is due, as HH:MM.' },
          what: { type: 'string', description: 'What it is and what done looks like, in a sentence or two.' },
          evidence: { type: 'string', description: 'What you saw that shows it repeats (from the list in the task).' },
          checkKind: { type: 'string', enum: ['sent', 'received', 'file', 'none'], description: 'How the office can tell it is done: an email he sends, an email that arrives, a file saved, or none.' },
          checkPattern: { type: 'string', description: 'For sent or received: part of the subject (a regular expression). For file: the file name with * for the parts that change.' },
          checkFolder: { type: 'string', description: 'For file: the full folder path.' },
        },
        ['name', 'client', 'kind', 'cadence', 'time', 'what', 'evidence'],
        { name: 'Banneri weekly sales file', client: 'Client', area: 'Client weekly', kind: 'drop', cadence: 'weekly', weekday: 2, time: '12:00', what: '...', evidence: '...', checkKind: 'received', checkPattern: 'Banneri Sales' },
      ),
    );
    handlers.set('propose_bau_piece', async (a) => {
      if (used.pieces >= LIMITS.pieces) {
        return fail(`That's ${LIMITS.pieces} proposals this round.`);
      }
      const checkKind = str(a.checkKind);
      const built = p.bau.buildPiece({
        name: str(a.name),
        client: str(a.client),
        area: str(a.area),
        kind: str(a.kind),
        cadence: str(a.cadence),
        weekday: typeof a.weekday === 'number' ? a.weekday : undefined,
        day: typeof a.day === 'number' ? a.day : undefined,
        time: str(a.time),
        what: str(a.what),
        evidence: str(a.evidence),
        check: checkKind && checkKind !== 'none' ? { kind: checkKind, pattern: str(a.checkPattern), folder: str(a.checkFolder) || undefined } : undefined,
      });
      if (typeof built === 'string') {
        return fail(built);
      }
      used.pieces++;
      const piece = built.piece;
      const approval = await p.approvals.create({
        kind: 'bau.piece',
        bearId: bear.id,
        taskId: task.id,
        title: truncate(`Add to the BAU register: ${piece.name} (${CADENCE_WORDS[piece.cadence].toLowerCase()})`, 140),
        text: `${piece.what}\n\n${CADENCE_WORDS[piece.cadence]}, due ${dueText(piece)}. ${checksText(piece)}.\n\nWhy ${bear.name} thinks it repeats: ${str(a.evidence)}`,
        payload: { piece: built.raw },
      });
      return ok(`Proposed as ${approval.id}: it waits in the owner's in-tray, and his OK adds it to the register.`);
    });
  }

  context.push(
    `# BAU\n\nYou look after the owner's routine work: the BAU register (.teddy-office/bau.json, ${active.length} active pieces), from the daily refreshes to the monthly reports and his regular meetings. The office checks it every hour by itself (sent and arrived email, saved files, scheduled tasks), tells his in-tray once when something goes late or breaks, saves the routine emails as drafts when they're due, and offers re-runs of failed scheduled tasks for his OK.\n\nYour part is the judgement: bau_status shows where everything stands; mark_bau records what the office can't see; prepare_bau_draft and propose_rerun when the office hasn't already; handoff for a fix another bear can make; note_for_briefing for an FYI; add_to_planner for what only he can do. You can read the SOPs and the data folders with read_file (full paths). You change nothing outside the office and never send anything to anyone.`,
  );
}

/**
 * The council's own tools. A reviewer records its flags with submit_review; the Adjudicator records her decision with
 * give_verdict; a bear revising a message or idea for the council rewrites it with revise_proposal.
 */
function addCouncilTools(p: Phase2, task: Task, specs: ToolSpec[], handlers: Map<string, ToolHandler>): void {
  const c = task.refs?.council ? p.council.caseOf(task.refs.council) : undefined;
  if (!c || c.status !== 'open') {
    return;
  }
  const r = currentRound(c);
  const lines = (v: unknown) =>
    (typeof v === 'string' ? v.split(/\r?\n/) : Array.isArray(v) ? v.map(String) : [])
      .map((x) => x.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim())
      .filter(Boolean);

  if (task.kind === 'review' && r.reviews.some((v) => v.taskId === task.id)) {
    const work = c.kind === 'work';
    specs.push(
      spec(
        'submit_review',
        "Record your review's verdict flags for the council. Call it once, then finish with complete_task and your review.",
        {
          ...(work
            ? { delivered: { type: 'boolean', description: "True only if it gives the requester what they asked for: the file, the numbers, the list or the explanation. False if that's missing or partial, or the result says it couldn't be found out. False blocks it." } }
            : {}),
          score: { type: 'number', description: '1 (fatal problems) to 5 (survives a hostile reading).' },
          wouldBlock: { type: 'boolean', description: 'True if a competent reader could reject it on substance because of what you found. Not for preferences.' },
          irreducible: { type: 'boolean', description: "True only if it can't be fixed by editing, only by starting again or restructuring. Rare." },
          issues: { type: 'string', description: 'Your top three issues as short headlines, one per line, most important first.' },
          changes: { type: 'string', description: 'The concrete changes you want, one per line, each saying where (quote the words).' },
        },
        work ? ['delivered', 'score', 'wouldBlock', 'irreducible', 'issues'] : ['score', 'wouldBlock', 'irreducible', 'issues'],
        { ...(work ? { delivered: true } : {}), score: 3, wouldBlock: true, irreducible: false, issues: 'The total in paragraph 2 has no source\nThe ask comes last', changes: 'Paragraph 2: say the total comes from the attached W44 file' },
      ),
    );
    handlers.set('submit_review', async (a) => {
      if (typeof a.wouldBlock !== 'boolean') {
        return fail('submit_review needs wouldBlock: true or false.');
      }
      if (work && typeof a.delivered !== 'boolean') {
        return fail('submit_review needs delivered: true or false. Does it give the requester what they asked for?');
      }
      const delivered = work ? (a.delivered as boolean) : null;
      const score = typeof a.score === 'number' ? Math.min(5, Math.max(1, Math.round(a.score))) : null;
      const reply = await p.council.recordReview(task.id, {
        score,
        // Work that doesn't deliver blocks, whatever else the reviewer thought of it.
        wouldBlock: a.wouldBlock || delivered === false,
        irreducible: a.irreducible === true,
        issues: lines(a.issues).slice(0, 5),
        changes: lines(a.changes).slice(0, 10),
        ...(delivered === null ? {} : { delivered }),
      });
      return reply.startsWith('Error:') ? { text: reply, isError: true } : ok(reply);
    });
  }

  if (task.kind === 'review' && r.verdictTaskId === task.id) {
    specs.push(
      spec(
        'give_verdict',
        "Record the council's decision. Call it once, then finish with complete_task.",
        {
          verdict: { type: 'string', enum: [...VERDICTS], description: "SHIP, REVISE or HOLD, by the council's rule when it applies." },
          reasoning: { type: 'string', description: 'At most three sentences: the verdict, who blocked, the root issue.' },
          brief: { type: 'string', description: 'For REVISE or HOLD: four to eight concrete changes, one per line, each naming the reviewer and where it applies. Empty for SHIP.' },
          dissent: { type: 'string', description: 'For HOLD: why not REVISE, and what would have to change.' },
          convergence: { type: 'string', description: 'Optional: where two or more reviewers caught the same issue.' },
        },
        ['verdict', 'reasoning'],
        { verdict: 'REVISE', reasoning: 'Skeptic and Evidence blocked on the unsourced total; the rest stands.', brief: 'Furlock Holmes: source the €38,914.97 total in paragraph 2 to the attached file' },
      ),
    );
    handlers.set('give_verdict', async (a) => {
      const verdict = str(a.verdict).toUpperCase();
      if (!(VERDICTS as readonly string[]).includes(verdict)) {
        return fail('verdict must be SHIP, REVISE or HOLD.');
      }
      const reply = await p.council.recordDecision(task.id, {
        verdict: verdict as (typeof VERDICTS)[number],
        reasoning: truncate(str(a.reasoning), 800),
        brief: lines(a.brief).slice(0, 10),
        dissent: truncate(str(a.dissent), 800),
        convergence: truncate(str(a.convergence), 400),
      });
      return reply.startsWith('Error:') ? { text: reply, isError: true } : ok(reply);
    });
  }

  const approval = c.approvalId ? p.approvals.get(c.approvalId) : undefined;
  if (c.kind === 'work' && r.revisionTaskId === task.id) {
    specs.push(
      spec(
        'describe_changes',
        "Tell the council, in two or three lines, what you changed for its brief. The next round's reviewers read it; the owner doesn't, so keep these notes out of your result.",
        { changes: { type: 'string', description: 'What you changed, item by item, briefly.' } },
        ['changes'],
        { changes: 'Named the source of the €38,915 total; said it covers W40 to W44.' },
      ),
    );
    handlers.set('describe_changes', async (a) => {
      const changes = str(a.changes);
      if (!changes) {
        return fail('describe_changes needs "changes".');
      }
      const reply = await p.council.recordChanges(task.id, changes);
      return reply.startsWith('Error:') ? { text: reply, isError: true } : ok(reply);
    });
  }
  if (task.kind === 'revision' && approval && r.revisionTaskId === task.id) {
    const pay = approval.payload;
    const text = (k: string) => (typeof pay[k] === 'string' ? (pay[k] as string) : '');
    if (approval.kind === 'dd.event') {
      specs.push(
        spec(
          'revise_proposal',
          `Rewrite your proposed Data Desk action (${approval.title}) as the council asked. It replaces the old wording.`,
          {
            message: { type: 'string', description: 'The new words the requester will read (for done: the resolution).' },
            ...(text('eventType') === 'MarkedDone' ? { effort: { type: 'string', enum: EFFORT, description: 'How long it took.' } } : {}),
          },
          ['message'],
          { message: 'Thanks Ada: which stores should the list include?' },
        ),
      );
      handlers.set('revise_proposal', async (a) => {
        const message = typeof a.message === 'string' ? a.message.trim() : '';
        const effort = EFFORT.includes(str(a.effort)) ? str(a.effort) : text('effort');
        if (!message) {
          return fail('revise_proposal needs the new "message".');
        }
        const reply = await p.council.reviseApproval(task.id, { title: approval.title, text: eventText(text('eventType'), message, effort), payload: { ...pay, message, effort } });
        return reply.startsWith('Error:') ? { text: reply, isError: true } : ok(reply);
      });
    } else if (approval.kind === 'dd.ticket') {
      specs.push(
        spec(
          'revise_proposal',
          `Rewrite your proposed Data Desk ticket (${approval.title}) as the council asked. It replaces the old one.`,
          {
            title: { type: 'string', description: 'A short title for the request.' },
            details: { type: 'string', description: "What they need, in the requester's own words where possible." },
            neededBy: { type: 'string', enum: NEEDED_BY, description: 'When they need it.' },
            client: { type: 'string', description: "The client's code on the Data Desk (for example CLIENT_ROI), if it needs changing." },
          },
          ['title', 'details'],
          { title: 'Store list for Otherclient', details: '...' },
        ),
      );
      handlers.set('revise_proposal', async (a) => {
        const title = str(a.title);
        const details = str(a.details);
        if (!title || !details) {
          return fail('revise_proposal needs "title" and "details".');
        }
        const neededByChoice = NEEDED_BY.includes(str(a.neededBy)) ? str(a.neededBy) : text('neededByChoice');
        let clientId = text('clientId');
        if (str(a.client)) {
          const clients = (await p.dataDesk.ticketOptions())?.clients ?? [];
          const found = clients.length ? resolveClient(str(a.client), clients) : { id: str(a.client).toUpperCase() };
          if ('error' in found) {
            return fail(found.error);
          }
          clientId = found.id;
        }
        const payload = { ...pay, title, details, neededByChoice, clientId };
        const reply = await p.council.reviseApproval(task.id, {
          title: `Log on the Data Desk for ${text('requesterName')}: ${truncate(title, 70)}`,
          text: ticketText({ requestType: text('requestType'), neededByChoice, clientId, details }),
          payload,
        });
        return reply.startsWith('Error:') ? { text: reply, isError: true } : ok(reply);
      });
    } else if (approval.kind === 'research.idea') {
      specs.push(
        spec(
          'revise_proposal',
          `Rewrite your idea (${approval.title}) as the council asked. It replaces the old wording.`,
          {
            title: { type: 'string', description: 'A short name for the idea.' },
            idea: { type: 'string', description: 'What it is, in one or two sentences.' },
            why: { type: 'string', description: "Why it matters for the owner's work, specifically." },
            firstStep: { type: 'string', description: 'A small first step the bear could take.' },
          },
          ['title', 'idea', 'why', 'firstStep'],
          { title: '...', idea: '...', why: '...', firstStep: '...' },
        ),
      );
      handlers.set('revise_proposal', async (a) => {
        const fields = { title: str(a.title), idea: str(a.idea), why: str(a.why), firstStep: str(a.firstStep) };
        if (Object.values(fields).some((v) => !v)) {
          return fail('revise_proposal needs title, idea, why and firstStep.');
        }
        const forName = p.host.nameOf(text('bear'));
        const reply = await p.council.reviseApproval(task.id, {
          title: `Idea: ${truncate(fields.title, 90)}`,
          text: ideaText(fields, forName, { title: text('sourceTitle'), name: text('sourceName'), url: text('url') }),
          payload: { ...pay, ...fields },
        });
        return reply.startsWith('Error:') ? { text: reply, isError: true } : ok(reply);
      });
    } else if (approval.kind === 'bau.improvement') {
      specs.push(
        spec(
          'revise_proposal',
          `Rewrite your improvement (${approval.title}) as the council asked. It replaces the old wording.`,
          {
            title: { type: 'string', description: 'A short name for the improvement.' },
            idea: { type: 'string', description: 'What changes, in one to three sentences.' },
            why: { type: 'string', description: 'What it saves or prevents each period.' },
            firstStep: { type: 'string', description: 'A first step the bear can take this week.' },
          },
          ['title', 'idea', 'why', 'firstStep'],
          { title: '...', idea: '...', why: '...', firstStep: '...' },
        ),
      );
      handlers.set('revise_proposal', async (a) => {
        const fields = { title: improvementTitle(str(a.title)), idea: str(a.idea), why: str(a.why), firstStep: str(a.firstStep) };
        if (Object.values(fields).some((v) => !v)) {
          return fail('revise_proposal needs title, idea, why and firstStep.');
        }
        const reply = await p.council.reviseApproval(task.id, {
          title: truncate(`Improve ${text('pieceId')}: ${fields.title}`, 120),
          text: improvementText(fields, p.host.nameOf(text('bear')), `${text('pieceId')} ${text('pieceName')}`),
          payload: { ...pay, ...fields },
        });
        return reply.startsWith('Error:') ? { text: reply, isError: true } : ok(reply);
      });
    }
  }
}

/** Runs an extra tool, turning thrown errors into a message the model can act on. */
export async function runExtra(handler: ToolHandler, input: unknown): Promise<ToolOutcome> {
  try {
    return await handler(isRecord(input) ? input : {});
  } catch (err) {
    return fail(errorMessage(err));
  }
}
