import * as vscode from 'vscode';
import { chooseModel } from '../core/modelMatch';

/** Finds Copilot chat models through the Language Model API and picks one per bear. */
export class ModelService {
  private cache: vscode.LanguageModelChat[] | undefined;
  /** One read at a time: VS Code announces several model changes as Copilot starts. */
  private reading: Promise<vscode.LanguageModelChat[]> | undefined;
  private logged = '';

  constructor(private readonly log: vscode.LogOutputChannel) {}

  /** Forget the cached list (models were added or removed, e.g. Copilot signed in or out). */
  invalidate(): void {
    this.cache = undefined;
  }

  async list(): Promise<vscode.LanguageModelChat[]> {
    if (this.cache && this.cache.length > 0) {
      return this.cache;
    }
    this.reading ??= this.read().finally(() => (this.reading = undefined));
    return this.reading;
  }

  private async read(): Promise<vscode.LanguageModelChat[]> {
    let models = await vscode.lm.selectChatModels({ vendor: 'copilot' });
    if (models.length === 0) {
      models = await vscode.lm.selectChatModels();
    }
    this.cache = models;
    const line = models.map((m) => `${m.id} (${m.vendor}/${m.family})`).join(', ');
    if (models.length > 0 && line !== this.logged) {
      this.log.info(`Chat models available: ${line}`);
    } else if (models.length === 0) {
      this.log.warn('No chat models are available. Is GitHub Copilot Chat installed and signed in?');
    }
    this.logged = line;
    return models;
  }

  async pick(bearPreference: string, officeDefault: string): Promise<{ model?: vscode.LanguageModelChat; note: string | null }> {
    const models = await this.list();
    const { model, note } = chooseModel(models, bearPreference, officeDefault);
    if (!model) {
      return {
        note: 'No Copilot model is available. Sign in to GitHub Copilot (Accounts menu) and make sure GitHub Copilot Chat is installed and enabled.',
      };
    }
    return { model, note };
  }

  /** The model a bear would get now, from the list already fetched (no request is made); undefined until the list is in. */
  peek(bearPreference: string, officeDefault: string): { name: string; note: string | null } | undefined {
    if (!this.cache?.length) {
      return undefined;
    }
    const { model, note } = chooseModel(this.cache, bearPreference, officeDefault);
    return model ? { name: model.name, note } : undefined;
  }
}
