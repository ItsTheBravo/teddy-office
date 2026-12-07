import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { registerCommands } from './commands';
import { errorMessage } from './core/util';
import { OfficeController } from './office/officeController';
import { OfficePanel } from './office/officePanel';
import { OFFICE_DIR } from './store/officeStore';

export function activate(context: vscode.ExtensionContext): void {
  const log = vscode.window.createOutputChannel('Teddy Office', { log: true });
  const office = new OfficeController(context, log);
  context.subscriptions.push(log, office);
  registerCommands(context, office, log);

  // Brings the office panel back after VS Code reloads.
  context.subscriptions.push(
    vscode.window.registerWebviewPanelSerializer(OfficePanel.viewType, {
      async deserializeWebviewPanel(panel: vscode.WebviewPanel) {
        office.attach(new OfficePanel(panel, context.extensionUri));
        await office.init();
      },
    }),
  );

  log.info('Teddy Office activated.');
  // Run from source (F5): a workspace that already has an office shows it straight away.
  if (context.extensionMode === vscode.ExtensionMode.Development && hasOffice()) {
    log.info('Running from source: opening the office.');
    void office.open().catch((err) => log.error(`Couldn't open the office: ${errorMessage(err)}`));
  } else {
    void office.init();
  }
}

function hasOffice(): boolean {
  const folder = vscode.workspace.workspaceFolders?.[0];
  return folder?.uri.scheme === 'file' && fs.existsSync(path.join(folder.uri.fsPath, OFFICE_DIR, 'tasks.json'));
}

export function deactivate(): void {
  // Everything is disposed through context.subscriptions.
}
