import * as vscode from 'vscode';
import { getOfficeHtml } from './html';
import { ToWebview } from './protocol';

/** Thin wrapper round the webview panel: HTML, messages in and out, lifecycle. */
export class OfficePanel implements vscode.Disposable {
  static readonly viewType = 'teddyOffice.office';

  private readonly disposables: vscode.Disposable[] = [];
  private readonly messages = new vscode.EventEmitter<unknown>();
  private readonly disposed = new vscode.EventEmitter<void>();
  private isDisposed = false;

  readonly onMessage = this.messages.event;
  readonly onDidDispose = this.disposed.event;

  static create(extensionUri: vscode.Uri): OfficePanel {
    const panel = vscode.window.createWebviewPanel(OfficePanel.viewType, 'Teddy Office', vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'media')],
    });
    return new OfficePanel(panel, extensionUri);
  }

  /** Also used to restore a panel after VS Code reloads (see the serializer in extension.ts). */
  constructor(
    private readonly panel: vscode.WebviewPanel,
    extensionUri: vscode.Uri,
  ) {
    panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'media')],
    };
    panel.webview.html = getOfficeHtml(panel.webview, extensionUri);
    this.disposables.push(
      panel.webview.onDidReceiveMessage((message: unknown) => this.messages.fire(message)),
      panel.onDidDispose(() => this.dispose()),
    );
  }

  post(message: ToWebview): void {
    if (!this.isDisposed) {
      void this.panel.webview.postMessage(message);
    }
  }

  reveal(): void {
    this.panel.reveal();
  }

  dispose(): void {
    if (this.isDisposed) {
      return;
    }
    this.isDisposed = true;
    this.disposed.fire();
    for (const d of this.disposables) {
      d.dispose();
    }
    this.messages.dispose();
    this.disposed.dispose();
    this.panel.dispose();
  }
}
