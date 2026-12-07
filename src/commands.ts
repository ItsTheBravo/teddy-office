import * as vscode from 'vscode';
import { rawRoster, saveRoster } from './config';
import { buildAgentFile } from './core/agentExport';
import { defaultPersona } from './core/personas';
import { suggestLook } from './core/roster';
import { MAX_TITLE, titleFrom } from './core/taskQueue';
import { BearConfig } from './core/types';
import { errorMessage, formatTokens, slugify } from './core/util';
import { BauAction, OfficeController } from './office/officeController';

export function registerCommands(context: vscode.ExtensionContext, office: OfficeController, log: vscode.LogOutputChannel): void {
  const register = (id: string, handler: (...args: unknown[]) => unknown) => {
    context.subscriptions.push(
      vscode.commands.registerCommand(id, async (...args: unknown[]) => {
        try {
          return await handler(...args);
        } catch (err) {
          log.error(`${id} failed: ${errorMessage(err)}`);
          void vscode.window.showErrorMessage(`Teddy Office: ${errorMessage(err)}`);
          return undefined;
        }
      }),
    );
  };

  register('teddyOffice.open', () => office.open());
  register('teddyOffice.newTask', () => newTask(office));
  register('teddyOffice.stopAll', () => office.stopAll());
  register('teddyOffice.resume', () => office.resume());
  register('teddyOffice.resetBearMemory', () => resetBearMemory(office));
  register('teddyOffice.addBear', () => addBear(office));
  register('teddyOffice.chooseModel', () => chooseModelForBear(office));
  register('teddyOffice.exportAgents', () => exportAgents(office, log));
  register('teddyOffice.toggleDemo', () => office.toggleDemo());
  register('teddyOffice.showLog', () => log.show());
  register('teddyOffice.checkMail', () => office.checkMail());
  register('teddyOffice.checkDataDesk', () => office.checkDataDesk());
  register('teddyOffice.checkConnections', async () => {
    const report = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'Teddy Office: checking Python, Outlook and the Data Desk…' },
      () => office.checkConnections(),
    );
    void vscode.window.showInformationMessage(`Teddy Office: ${report}`);
  });
  register('teddyOffice.trialPostRound', () => office.trialPostRound());
  register('teddyOffice.resortMail', () => office.resortMail());
  register('teddyOffice.sortInbox', () => office.sortInbox());
  register('teddyOffice.researchNow', () => office.researchNow());
  register('teddyOffice.showWork', () => office.showWork());
  register('teddyOffice.sendToCouncil', () => office.sendToCouncil());
  register('teddyOffice.checkModels', async () => {
    const report = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'Teddy Office: asking each bear\'s model for a one-word reply…' },
      () => office.checkModels(),
    );
    const failed = report.split('\n').filter((l) => l.startsWith('✗')).length;
    const choice = await vscode.window.showInformationMessage(
      failed ? `Teddy Office: ${failed} model check(s) failed. The log has the details.` : 'Teddy Office: every bear\'s model answered. The log has the details.',
      'Show Log',
    );
    if (choice) {
      log.show();
    }
  });
  const bau = (action: BauAction, title: string) =>
    register(`teddyOffice.bau${action[0].toUpperCase()}${action.slice(1)}`, async () => {
      const message = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Teddy Office: ${title}` }, () => office.bau(action));
      if (message) {
        void vscode.window.showInformationMessage(`Teddy Office: ${message}`);
      }
    });
  bau('check', 'checking the BAU register…');
  bau('morning', 'starting Bearistotle\'s BAU round…');
  bau('improve', 'starting Bearistotle\'s improvement round…');
  bau('discover', 'looking for new routine work in your email, calendar and files (a few minutes)…');
  bau('export', 'writing the BAU register workbook…');
  bau('open', 'opening the BAU register…');
  register('teddyOffice.sendSummary', async () => {
    try {
      const message = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: 'Teddy Office: emailing you a summary…' },
        () => office.sendSummary(),
      );
      void vscode.window.showInformationMessage(`Teddy Office: ${message}.`);
    } catch (err) {
      void vscode.window.showErrorMessage(`Teddy Office: the summary couldn't be sent: ${errorMessage(err)}`);
    }
  });
}

async function pickBear(office: OfficeController, placeHolder: string): Promise<BearConfig | undefined> {
  await office.init();
  const bears = office.bears();
  if (bears.length === 0) {
    const add = await vscode.window.showInformationMessage('There are no bears on the roster yet.', 'Add Bear');
    if (add) {
      await vscode.commands.executeCommand('teddyOffice.addBear');
    }
    return undefined;
  }
  const items = bears.map((bear) => {
    const state = office.stateOf(bear.id);
    return {
      label: bear.name,
      description: bear.role,
      detail: state ? `${state.status}${state.statusText ? `: ${state.statusText}` : ''}` : undefined,
      bear,
    };
  });
  const pick = await vscode.window.showQuickPick(items, { placeHolder, ignoreFocusOut: true, matchOnDescription: true });
  return pick?.bear;
}

async function newTask(office: OfficeController): Promise<void> {
  await office.init();
  if (!office.hasWorkspace()) {
    void vscode.window.showWarningMessage('Teddy Office needs an open folder to keep its task queue in. Open a folder first.');
    return;
  }
  const bear = await pickBear(office, 'Who should do it?');
  if (!bear) {
    return;
  }
  const mode = await vscode.window.showQuickPick(
    [
      { label: 'Give a job', description: 'The council reviews the result before it reaches your in-tray', value: 'job' as const },
      { label: 'Ask a question', description: 'Answered straight away; a council bear checks the answer afterwards', value: 'ask' as const },
    ],
    { title: `${bear.name}: a job or a question?`, ignoreFocusOut: true },
  );
  if (!mode) {
    return;
  }
  const ask = mode.value === 'ask';
  const text = await vscode.window.showInputBox({
    title: ask ? `A question for ${bear.name}` : `A job for ${bear.name}`,
    prompt: ask ? `What do you want to ask ${bear.name}?` : `What should ${bear.name} (${bear.role.toLowerCase()}) do?`,
    placeHolder: ask ? "For example: Is Jordan's P11 report done?" : 'For example: Review the measures in sample-data/Sales.tmdl and suggest fixes',
    ignoreFocusOut: true,
    validateInput: (value) => (value.trim() ? undefined : ask ? 'Type the question.' : 'Describe the job.'),
  });
  if (!text?.trim()) {
    return;
  }
  const details = ask
    ? ''
    : await vscode.window.showInputBox({
        title: `A job for ${bear.name}: details (optional)`,
        prompt: 'Files to look at, background, or what a good answer looks like. Leave empty and press Enter to skip.',
        ignoreFocusOut: true,
      });
  if (details === undefined) {
    return;
  }
  const full = text.trim();
  const body = [full.length > MAX_TITLE ? full : '', details.trim()].filter(Boolean).join('\n\n');
  const task = await office.createTask(bear.id, titleFrom(full), body, ask ? { kind: 'ask' } : {});
  if (task) {
    void vscode.window.showInformationMessage(`${task.id} is queued for ${bear.name}: ${task.title}`, 'Open Office').then((choice) => {
      if (choice) {
        void office.open();
      }
    });
  }
}

async function resetBearMemory(office: OfficeController): Promise<void> {
  if (!office.hasWorkspace()) {
    await office.init();
  }
  const bear = await pickBear(office, 'Whose memory should be reset?');
  if (!bear) {
    return;
  }
  const confirm = await vscode.window.showWarningMessage(
    `Reset ${bear.name}'s memory?`,
    {
      modal: true,
      detail: `This clears .teddy-office/bears/${bear.id}/notes.md back to a blank template, including its Pinned section. The persona, log and tasks are kept.`,
    },
    'Reset Memory',
  );
  if (confirm !== 'Reset Memory') {
    return;
  }
  await office.resetMemory(bear.id);
  void vscode.window.showInformationMessage(`${bear.name}'s notes are back to a blank page.`);
}

async function pickModel(office: OfficeController, title: string): Promise<string | undefined> {
  const models = await office.listModels();
  const items: (vscode.QuickPickItem & { value: string })[] = [
    {
      label: 'Office default',
      description: 'teddyOffice.defaultModel, or the first included Copilot model',
      value: '',
    },
    ...models.map((m) => ({
      label: m.name,
      description: `${m.vendor} · ${m.family}`,
      detail: `id ${m.id} · up to ${formatTokens(m.maxInputTokens)} input tokens`,
      value: m.family || m.id,
    })),
  ];
  const pick = await vscode.window.showQuickPick(items, {
    title,
    placeHolder: models.length
      ? "Every step of a bear's work is one request to this model. Premium models use premium requests."
      : 'No Copilot models found yet (is Copilot Chat signed in?). The office default will be used.',
    ignoreFocusOut: true,
    matchOnDescription: true,
    matchOnDetail: true,
  });
  return pick?.value;
}

async function addBear(office: OfficeController): Promise<void> {
  await office.init();
  const existing = office.bears();
  const name = await vscode.window.showInputBox({
    title: 'Add a bear (1 of 3): name',
    placeHolder: 'For example: Clementine',
    ignoreFocusOut: true,
    validateInput: (value) => {
      const trimmed = value.trim();
      if (!trimmed) {
        return 'Give the bear a name.';
      }
      if (trimmed.length > 40) {
        return 'Keep it under 40 characters.';
      }
      if (!slugify(trimmed)) {
        return 'Use at least one letter or digit.';
      }
      if (existing.some((b) => b.id === slugify(trimmed))) {
        return 'There is already a bear with that name.';
      }
      return undefined;
    },
  });
  if (!name?.trim()) {
    return;
  }
  const role = await vscode.window.showInputBox({
    title: `Add a bear (2 of 3): what does ${name.trim()} do?`,
    placeHolder: 'For example: Excel workbook builder',
    ignoreFocusOut: true,
    validateInput: (value) => (value.trim() ? undefined : 'Describe the role in a few words.'),
  });
  if (!role?.trim()) {
    return;
  }
  const model = await pickModel(office, `Add a bear (3 of 3): model for ${name.trim()}`);
  if (model === undefined) {
    return;
  }

  const look = suggestLook(existing);
  const roster = rawRoster();
  roster.push({ name: name.trim(), role: role.trim(), model, fur: look.fur, accessory: look.accessory });
  await saveRoster(roster);
  await office.reloadRoster();

  const id = slugify(name.trim());
  const choice = await vscode.window.showInformationMessage(
    `${name.trim()} has joined the office. Their persona is in .teddy-office/bears/${id}/persona.md.`,
    'Edit Persona',
    'Open Office',
  );
  if (choice === 'Edit Persona' && office.hasWorkspace()) {
    await office.openBearFile(id, 'persona');
  } else if (choice === 'Open Office') {
    await office.open();
  }
}

async function chooseModelForBear(office: OfficeController): Promise<void> {
  const bear = await pickBear(office, 'Choose a model for which bear?');
  if (!bear) {
    return;
  }
  const model = await pickModel(office, `Model for ${bear.name} (now: ${bear.model || 'office default'})`);
  if (model === undefined) {
    return;
  }
  const roster = rawRoster();
  const entry = roster.find((b) => typeof b.name === 'string' && slugify(b.name) === bear.id);
  if (!entry) {
    void vscode.window.showWarningMessage(`Couldn't find ${bear.name} in teddyOffice.bears.`);
    return;
  }
  entry.model = model;
  await saveRoster(roster);
  await office.reloadRoster();
  void vscode.window.showInformationMessage(`${bear.name} will use ${model || 'the office default model'} from the next task.`);
}

async function exportAgents(office: OfficeController, log: vscode.LogOutputChannel): Promise<void> {
  await office.init();
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) {
    void vscode.window.showWarningMessage('Open a folder first: the agents are written to .github/agents/ in the workspace.');
    return;
  }
  const bears = office.bears();
  if (bears.length === 0) {
    void vscode.window.showInformationMessage('There are no bears on the roster to export.');
    return;
  }
  const dir = vscode.Uri.joinPath(folder.uri, '.github', 'agents');
  const existing: string[] = [];
  for (const bear of bears) {
    try {
      await vscode.workspace.fs.stat(vscode.Uri.joinPath(dir, `${bear.id}.agent.md`));
      existing.push(`${bear.id}.agent.md`);
    } catch {
      // Not there yet.
    }
  }
  if (existing.length > 0) {
    const overwrite = await vscode.window.showWarningMessage(
      `Overwrite ${existing.length} agent file${existing.length === 1 ? '' : 's'} in .github/agents?`,
      { modal: true, detail: existing.join('\n') },
      'Overwrite',
    );
    if (overwrite !== 'Overwrite') {
      return;
    }
  }
  await vscode.workspace.fs.createDirectory(dir);
  const written: vscode.Uri[] = [];
  for (const bear of bears) {
    const persona = (await office.persona(bear.id)) || defaultPersona(bear);
    const content = buildAgentFile(
      bear,
      persona,
      bears.filter((b) => b.id !== bear.id),
    );
    const uri = vscode.Uri.joinPath(dir, `${bear.id}.agent.md`);
    await vscode.workspace.fs.writeFile(uri, Buffer.from(content, 'utf8'));
    written.push(uri);
  }
  log.info(`Exported ${written.length} custom agent(s) to ${dir.fsPath}.`);
  const choice = await vscode.window.showInformationMessage(
    `Exported ${written.length} bears to .github/agents/. Pick them from the agent dropdown in Copilot Chat.`,
    'Open First File',
  );
  if (choice && written[0]) {
    await vscode.window.showTextDocument(written[0], { preview: false });
  }
}
