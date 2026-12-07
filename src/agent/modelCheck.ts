import * as vscode from 'vscode';
import { errorMessage, oneLine, truncate } from '../core/util';
import { JUSTIFICATION } from './bearAgent';

/** What one model did with a tiny request, and with a tiny tool call. */
export interface ModelCheck {
  ok: boolean;
  ms: number;
  reply: string;
  error: string | null;
  /** Whether the model called a tool when asked to; null when the plain request already failed. */
  tools: boolean | null;
  toolError: string | null;
}

const CHECK_TOOL: vscode.LanguageModelChatTool = {
  name: 'say_ready',
  description: 'Say that you are ready.',
  inputSchema: { type: 'object', properties: { word: { type: 'string', description: 'The word "ready".' } }, required: ['word'] },
};

/**
 * Sends a model two tiny requests: a plain one ("reply with one word") and one that must call a tool. It shows the
 * model answers through Copilot (and that the consent was given), and whether its tool calling works, for a few
 * hundred tokens.
 */
export async function checkModel(model: vscode.LanguageModelChat, token: vscode.CancellationToken): Promise<ModelCheck> {
  const started = Date.now();
  let reply = '';
  try {
    const response = await model.sendRequest([vscode.LanguageModelChatMessage.User('Reply with the single word: ready')], { justification: JUSTIFICATION }, token);
    for await (const chunk of response.text) {
      reply += chunk;
    }
  } catch (err) {
    return { ok: false, ms: Date.now() - started, reply: '', error: errorMessage(err), tools: null, toolError: null };
  }
  const ms = Date.now() - started;
  let tools = false;
  let toolError: string | null = null;
  try {
    const response = await model.sendRequest(
      [vscode.LanguageModelChatMessage.User('Call the say_ready tool with the word "ready".')],
      { justification: JUSTIFICATION, tools: [CHECK_TOOL], toolMode: vscode.LanguageModelChatToolMode.Required },
      token,
    );
    for await (const part of response.stream) {
      if (part instanceof vscode.LanguageModelToolCallPart && part.name === CHECK_TOOL.name) {
        tools = true;
      }
    }
    if (!tools) {
      toolError = 'It answered without calling the tool (the bears fall back to the JSON protocol).';
    }
  } catch (err) {
    toolError = errorMessage(err);
  }
  return { ok: true, ms, reply: truncate(oneLine(reply), 60), error: null, tools, toolError };
}
