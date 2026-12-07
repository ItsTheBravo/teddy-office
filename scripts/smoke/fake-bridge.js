// A stand-in for bridge/teddy_bridge.py in the smoke test: answers like the real bridge, from a JSON state file the
// test controls, and logs every call. Run as: node fake-bridge.js <bridge script> <command>  (request on stdin).
// Nothing here touches Outlook or the Data Desk.
const fs = require('fs');

const command = process.argv[process.argv.length - 1];
const statePath = process.env.TEDDY_FAKE_BRIDGE;

let input = '';
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', () => {
  const request = input ? JSON.parse(input) : {};
  const state = statePath && fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, 'utf8')) : {};
  if (state.logFile) {
    fs.appendFileSync(state.logFile, JSON.stringify({ command, request }) + '\n');
  }
  const ok = (data) => process.stdout.write(JSON.stringify({ ok: true, data }));
  const fail = (code, error) => process.stdout.write(JSON.stringify({ ok: false, code, error }));
  const now = new Date().toISOString();
  switch (command) {
    case 'check':
      return ok({ python: 'fake', outlook: { ok: true, accounts: 1, inbox: 3, unread: 1, drafts: 0 } });
    case 'mail.fetch': {
      if (state.failFetch) return fail('outlook', "Couldn't reach classic Outlook: it isn't installed (smoke test).");
      const known = new Set(request.knownEntryIds || []);
      const messages = (state.mail || []).filter((m) => !known.has(m.entryId));
      return ok({ messages, more: false, checkedAt: now, inbox: { count: 40, unread: messages.length } });
    }
    case 'mail.draft':
      if (!request.replyTo || !request.replyTo.entryId) return fail('input', 'Say which email to reply to (replyTo).');
      return ok({ draftId: `draft-${request.replyTo.entryId}`, subject: 'RE: test', to: 'ada@example.com' });
    case 'mail.tidy':
      if (request.action === 'move') return ok({ entryId: `${request.entryId}-moved`, storeId: 'store', folder: request.folder });
      return ok({ entryId: request.entryId });
    case 'mail.folders':
      return ok({ folders: ['Inbox', 'Inbox/Needs Action', 'Inbox/Draft Ready', 'Inbox/FYI', 'Inbox/No Action', 'Inbox/Done', 'Inbox/Clients'] });
    case 'mail.inbox':
      // What's still sitting in the Inbox (state.inbox: [entryId, ...]).
      return ok({ emails: (state.inbox || []).map((entryId) => ({ entryId, receivedAt: now, subject: 'In the Inbox', from: 'Someone' })), count: (state.inbox || []).length });
    case 'pbi.models':
      return ok({ models: state.models || [{ workspace: 'Workspace - Client', model: 'banneri' }, { workspace: 'Workspace - Client', model: 'XGS_Report' }, { workspace: 'Workspace - Otherclient', model: 'Otherclient WHS Sales Data' }] });
    case 'pbi.describe':
      return ok({ workspace: 'Workspace - Client', model: request.model, tables: [{ name: 'd_Stores', hidden: false, columns: [{ name: 'Store Name', type: 'String', hidden: false }], measures: [] }, { name: 'f_Availability', hidden: false, columns: [{ name: 'Distribution', type: 'Double', hidden: false }], measures: [{ name: 'Avail May-Jun', expression: '' }] }] });
    case 'pbi.query': {
      // Like the real bridge: only a query that reads, and the rows go to saveTo (a CSV in the office).
      if (!/^\s*(DEFINE|EVALUATE)\b/i.test(request.dax || '')) return fail('input', 'A query starts with EVALUATE (or DEFINE): it only reads.');
      const rows = state.queryRows || [{ 'Store Name': 'Banneri Swords', Distribution: 0.5 }, { 'Store Name': 'Banneri Cornelscourt', Distribution: 1 }];
      const columns = Object.keys(rows[0] || {});
      if (request.saveTo) {
        if (!/[\\/]\.teddy-office[\\/]/.test(request.saveTo)) return fail('input', 'The bears write only .csv files inside the office.');
        fs.mkdirSync(require('path').dirname(request.saveTo), { recursive: true });
        fs.writeFileSync(request.saveTo, [columns.join(','), ...rows.map((r) => columns.map((c) => r[c]).join(','))].join('\n'));
      }
      return ok({ workspace: 'Workspace - Client', model: request.model, columns, rowCount: rows.length, rows, saved: request.saveTo || null });
    }
    case 'files.readTable':
      return ok(state.table || { sheets: [{ name: 'P9', rows: 3, columns: 2 }], sheet: 'P9', startRow: 1, rows: [['Account', 'Calls'], ['Bar 1', 4]], more: false });
    case 'files.loadTable': {
      // Like the real bridge: the whole sheet saved as rows inside the office, tags first, stacked with append.
      if (!/[\\/]\.teddy-office[\\/]/.test(request.saveTo || '')) return fail('input', 'The bears write only .csv files inside the office.');
      if (!fs.existsSync(request.path || '')) return fail('input', `There's no file ${request.path}.`);
      fs.mkdirSync(require('path').dirname(request.saveTo), { recursive: true });
      const tags = request.tags || {};
      const columns = [...Object.keys(tags), 'Store', 'Gaps'];
      const rows = [[...Object.values(tags), 'Bannerj Swords', 3], [...Object.values(tags), 'Bannerm Navan', 1]];
      const lines = request.append && fs.existsSync(request.saveTo) ? fs.readFileSync(request.saveTo, 'utf8').split('\n').filter(Boolean) : [columns.join(',')];
      fs.writeFileSync(request.saveTo, [...lines, ...rows.map((r) => r.join(','))].join('\n'));
      return ok({ sheet: request.sheet || 'Core', headerRow: 3, columns, rowCount: lines.length - 1 + rows.length, added: rows.length, rows, saved: request.saveTo });
    }
    case 'files.summarise': {
      if (!fs.existsSync(request.source || '')) return fail('input', "There's no saved result of that name in this task.");
      if (!/[\\/]\.teddy-office[\\/]/.test(request.saveTo || '')) return fail('input', 'The bears write only .csv files inside the office.');
      fs.writeFileSync(request.saveTo, 'Store,Gaps\nAlderford Central,3\nBeechmont Express,1');
      return ok({ columns: ['Store', 'Gaps'], rowCount: 2, rows: [['Bannerj Swords', 3], ['Bannerm Navan', 1]], saved: request.saveTo, pivots: [] });
    }
    case 'files.writeWorkbook': {
      if (!/[\\/]\.teddy-office[\\/]outputs[\\/]/.test(request.path || '')) return fail('input', 'The bears write only .xlsx files inside the office.');
      fs.mkdirSync(require('path').dirname(request.path), { recursive: true });
      fs.writeFileSync(request.path, 'a workbook (smoke test)');
      const sheets = (request.sheets || []).map((s) => {
        const lines = s.csv && fs.existsSync(s.csv) ? fs.readFileSync(s.csv, 'utf8').split('\n').filter(Boolean) : [];
        return { name: s.name, rows: s.csv ? Math.max(0, lines.length - 1) : (s.rows || []).length, columns: (s.columns || []).map((c) => c.name) };
      });
      return ok({ path: request.path, sheets });
    }
    case 'mail.attach':
      if (!(request.files || []).every((f) => fs.existsSync(f))) return fail('input', `There's no file ${request.files}.`);
      return ok({ draftId: request.draftId, attached: (request.files || []).map((f) => require('path').basename(f)) });
    case 'mail.saveAttachments': {
      // Like the real bridge: only inside the office; each named attachment saved as a file there.
      const p = require('path');
      if (!request.officeRoot || !p.resolve(request.folder || '').startsWith(p.resolve(request.officeRoot))) return fail('input', "Attachments are saved only inside the office's own folder.");
      fs.mkdirSync(request.folder, { recursive: true });
      const files = (request.names || []).map((name) => {
        const file = p.join(request.folder, name);
        fs.writeFileSync(file, 'an attached workbook (smoke test)');
        return { name, path: file, size: 33 };
      });
      return ok({ files, missing: [] });
    }
    case 'mail.fileAttachments': {
      // Like the real bridge: each named attachment into its folder (made only when the folder above it is there),
      // never over another file.
      const p = require('path');
      const files = (request.files || []).map(({ name, folder }) => {
        const file = p.join(folder, name);
        if (!fs.existsSync(folder) && !fs.existsSync(p.dirname(folder))) return { name, folder, path: file, saved: false, why: "the folder isn't there" };
        if (fs.existsSync(file)) return { name, folder, path: file, saved: false, why: 'already there' };
        fs.mkdirSync(folder, { recursive: true });
        fs.writeFileSync(file, 'a weekly data file (smoke test)');
        return { name, folder, path: file, saved: true, why: '' };
      });
      return ok({ files, entryId: request.entryId });
    }
    case 'dd.tickets':
      if (state.failTickets) return fail('signin', "The Data Desk didn't answer: no cached sign-in (smoke test).");
      return ok({ mode: 'test', owner: 'owner@example.com', tickets: state.tickets || [], checkedAt: now });
    case 'dd.ticket': {
      const ticket = (state.tickets || []).find((t) => t.ticketId === request.ticketId);
      if (!ticket) return fail('input', `There's no Data Desk ticket ${request.ticketId}.`);
      return ok({ mode: 'test', ticket, timeline: [{ type: 'Created', by: 'Agent', at: now, message: '', value: '' }] });
    }
    case 'dd.event':
      if (state.failEvent) return fail('datadesk', "The Data Desk didn't answer: 503 (smoke test).");
      return ok({ mode: 'test', ticketId: request.ticketId, eventType: request.eventType, eventItemId: 501 });
    case 'dd.options':
      return ok({
        requestTypes: ["Something's broken or wrong", 'Data pull or analysis', 'Deck or Excel support'],
        neededBy: ['today', 'within_2_days', 'this_week', 'next_week_or_later', 'no_date'],
        clients: [
          { id: 'OTHERCLIENT', name: 'Otherclient', aliases: ['Otherclient'] },
          { id: 'CLIENT_ROI', name: 'Client ROI', aliases: ['Client ROI', 'Client Republic of Ireland', 'Client Ireland'] },
          { id: 'CLIENT_NI', name: 'Client NI', aliases: ['Client NI', 'Client Northern Ireland'] },
        ],
        effort: ['Under 30 minutes', 'Half a day', '1 day', 'More than a day', 'More than a week'],
      });
    case 'dd.createTicket': {
      // Like the real bridge: with requireMode, only in that mode (the office logs tickets by itself only in test mode).
      const mode = state.ddMode || 'test';
      if (request.requireMode && request.requireMode !== mode) return fail('mode', `The Data Desk is in ${mode} mode, so this ticket wasn't logged by itself (smoke test).`);
      if (request.clientId && !['OTHERCLIENT', 'CLIENT_ROI', 'CLIENT_NI'].includes(request.clientId)) return fail('input', `There's no client "${request.clientId}" in the Data Desk's client list.`);
      return ok({ mode, itemId: state.createdItemId || 77, title: request.title });
    }
    case 'mail.thread':
      // What has happened in each email's thread since (state.thread: {emailId: {replies, later, toSender}}).
      return ok({
        threads: Object.fromEntries((request.emails || []).map((e) => [e.id, (state.thread || {})[e.id] || { replies: [], later: [], toSender: [] }])),
        checkedAt: now,
      });
    case 'mail.clearDraft':
      return ok(state.clearDraft || { cleared: true, subject: 'RE: test' });
    case 'planner.addTask': {
      if (state.failPlanner) return fail('planner', "Planner didn't take the task: 403 (smoke test).");
      const title = String(request.title || '');
      return ok({ taskId: `planner-${title.length}`, plan: request.plan, bucket: request.bucket, title: /^DD-/i.test(title) ? `Action: ${title}` : title, due: request.due || null, assignedTo: 'the owner' });
    }
    case 'planner.check':
      return ok({ plan: request.plan, bucket: request.bucket });
    case 'bau.status':
      // state.bau: { "<pieceId>:<checkId>": answer }; anything not given is "nothing found".
      if (state.failBau) return fail('outlook', "Couldn't reach classic Outlook (smoke test).");
      return ok({
        checkedAt: now,
        answers: Object.fromEntries((request.checks || []).map((c) => [c.id, (state.bau || {})[c.id] || (c.kind === 'task' ? { found: false } : { found: false, count: 0 })])),
      });
    case 'bau.runTask': {
      const allowed = (request.allowed || []).map((t) => String(t).toLowerCase());
      if (!allowed.includes(String(request.task).toLowerCase())) return fail('input', `${request.task} isn't one of the BAU register's re-runnable tasks.`);
      return ok({ started: true, alreadyRunning: false, name: request.task, state: 'running', lastRun: now, lastResult: 0x41301, lastResultText: 'running now' });
    }
    case 'bau.export':
      // Never writes a file here: says what the real bridge would have written.
      return ok({ path: request.path, pieces: (request.pieces || []).length, sheets: ['BAU calendar', 'Summary', 'Already automated', 'Improvement ideas', 'History', 'Evidence'] });
    case 'bau.discover':
      return ok(state.discovery || { ranAt: now, lookbackDays: request.lookbackDays, problems: [], mail: { sent: { patterns: [] }, received: { patterns: [] } }, files: { named: [] }, calendar: [], tasks: [] });
    case 'mail.compose': {
      if (state.failCompose) return fail('missing', "The newest Client_Grocery_Scorecard_W44.pdf is from last week: this period's isn't there yet.");
      if (!request.likeLast || !request.subject || !request.body) return fail('input', 'A routine draft needs a subject, the text, and likeLast.');
      const attachments = (request.attach || []).map((a) => a.pattern.replace(/\*/g, 'x'));
      // As when Drafts already has an unsent email with this subject: it's returned, and no second copy is saved.
      if (state.composeExisting) return ok({ draftId: 'draft-existing', subject: request.subject, to: 'rhys@example.com; noel@example.com', cc: '', attachments, existing: true });
      return ok({ draftId: 'draft-bau', subject: request.subject, to: 'rhys@example.com; noel@example.com', cc: '', attachments, copiedFrom: { subject: 'Impulse + Grocery Scorecards Week 43', sentOn: '2026-11-03T15:10' } });
    }
    case 'mail.notify': {
      // The summary email, to the owner only: like the real bridge, a request that names anyone is refused.
      if (['to', 'cc', 'bcc', 'recipients', 'replyTo'].some((k) => k in request)) return fail('input', 'mail.notify only ever sends to your own address.');
      if (!request.subject || !request.html) return fail('input', 'A summary needs a subject and some text.');
      // A retry names the earlier tries: one that went after all (in state.notified, the fake's Sent Items) isn't sent twice.
      const notified = state.notified || [];
      const earlier = request.earlier || {};
      const went = notified.find((n) => (earlier.subjects || []).includes(n.subject) && n.at >= earlier.since);
      if (went) return ok({ already: true, subject: went.subject, sentAt: went.at, where: 'sent' });
      if (state.failNotify) return fail('outlook', "Couldn't reach classic Outlook (smoke test).");
      if (statePath) fs.writeFileSync(statePath, JSON.stringify({ ...state, notified: [...notified, { subject: request.subject, at: now }] }));
      // As when the PC sleeps mid-send: the email went, but the office stopped waiting for the answer.
      if (state.timeoutAfterSend) return fail('timeout', 'mail.notify took longer than 180 seconds, so it was stopped (smoke test).');
      return ok({ to: 'owner@example.com', subject: request.subject, sentAt: now, outbox: 'empty', waited: 0 });
    }
    case 'web.fetch':
      // The fallback for research pages Node couldn't fetch: answers from state.web ({url: text}).
      return ok({
        pages: (request.urls || []).map((url) => {
          const key = Object.keys(state.web || {}).find((k) => url.startsWith(k));
          return key ? { url, ok: true, status: 200, text: state.web[key] } : { url, ok: false, status: 404, error: 'HTTP 404' };
        }),
      });
    default:
      return fail('input', `Unknown command "${command}".`);
  }
});
