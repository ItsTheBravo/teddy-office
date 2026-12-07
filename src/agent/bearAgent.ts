import * as vscode from 'vscode';
import { checkStep, LimitHit } from '../core/budget';
import { LastWord } from '../core/council';
import { parseJsonActions } from '../core/jsonActions';
import { estimateTokens } from '../core/memory';
import { ToolProtocol, ToolSpec } from '../core/prompt';
import { isOfflineError, offlineMessage } from '../core/state';
import { BearStatus, Limits, LogType } from '../core/types';
import { errorMessage, isRecord, oneLine, truncate } from '../core/util';
import { describeToolCall, summarizeToolCall, ToolOutcome } from './tools';

export const JUSTIFICATION = 'Teddy Office bears use GitHub Copilot to work on the tasks you give them.';

const NUDGE_NATIVE = 'Please carry on using your tools. If you have finished, call complete_task with the full result.';

/** What the bear is told when its complete_task came in the same step as a tool that failed. */
function heldCompletion(failed: readonly string[]): string {
  const names = [...new Set(failed)].join(', ');
  return `Not finished yet: ${names} failed in this same step (see the error above), so your result may not be true. Fix it and carry on, or call complete_task again with a result that says what didn't work.`;
}
const NUDGE_JSON =
  'Please reply with one JSON action in a ```json block. If you have finished, reply with {"tool": "complete_task", "args": {"result": "..."}}.';

export type WaitCause = 'consent' | 'blocked' | 'no_model' | 'offline';

export type AgentOutcome =
  | { kind: 'done'; result: string; needs?: string }
  | { kind: 'limit'; hit: LimitHit }
  | { kind: 'stopped' }
  | { kind: 'waiting'; cause: WaitCause; message: string }
  | { kind: 'failed'; error: string };

export interface AgentResult {
  outcome: AgentOutcome;
  steps: number;
  tokens: number;
  protocol: ToolProtocol;
}

export interface AgentHooks {
  setStatus(status: BearStatus, text: string): Promise<void>;
  log(type: LogType, text: string, tokens?: number): Promise<void>;
  /** Called after every model request with that request's estimated tokens and the step number. */
  charge(tokens: number, step: number): Promise<void>;
  /** Tokens used by all bears today. */
  dailyUsed(): number;
  runTool(name: string, input: unknown): Promise<ToolOutcome>;
}

export interface AgentRun {
  model: vscode.LanguageModelChat;
  buildPrompt(protocol: ToolProtocol): string;
  tools: readonly ToolSpec[];
  limits: Limits;
  toolMode: 'auto' | 'native' | 'json';
  /** Models that turned down native tool calling earlier this session. */
  jsonOnlyModels: Set<string>;
  /** true = allowed, false = refused, undefined = the consent dialog hasn't been answered yet. */
  canSendRequest(): boolean | undefined;
  taskTitle: string;
  token: vscode.CancellationToken;
  hooks: AgentHooks;
  /**
   * At a step or token limit, one more request with only these tools, so the work is filed rather than lost (the
   * council's reviews and verdicts). fallback is the result when a tool was used but complete_task wasn't.
   */
  lastWord?: LastWord | null;
}

/** How much of the conversation the last word carries: each part, and in all (the latest parts first). */
const LAST_WORD = { part: 1_500, total: 20_000 };

/** What the bear has seen and done so far, as plain text, newest kept when it's too long. */
function digestOf(messages: readonly vscode.LanguageModelChatMessage[]): string {
  const parts: string[] = [];
  for (const message of messages) {
    for (const part of message.content) {
      if (part instanceof vscode.LanguageModelTextPart && part.value.trim()) {
        parts.push(truncate(part.value.trim(), LAST_WORD.part));
      } else if (part instanceof vscode.LanguageModelToolCallPart) {
        parts.push(`You called ${part.name} ${truncate(JSON.stringify(part.input), 300)}`);
      } else if (part instanceof vscode.LanguageModelToolResultPart) {
        const text = part.content.map((c) => (c instanceof vscode.LanguageModelTextPart ? c.value : '')).join('\n').trim();
        if (text) {
          parts.push(truncate(text, LAST_WORD.part));
        }
      }
    }
  }
  const kept: string[] = [];
  let used = 0;
  for (const part of parts.reverse()) {
    if (used + part.length > LAST_WORD.total) {
      kept.push('… (earlier steps left out)');
      break;
    }
    kept.push(part);
    used += part.length;
  }
  return kept.reverse().join('\n\n');
}

/**
 * One attempt at a task: send the briefing, run whatever tools the model asks for, repeat until it calls
 * complete_task, a limit is hit, the user stops it, or Copilot says no. Limits are checked before every request.
 */
export async function runAgent(run: AgentRun): Promise<AgentResult> {
  const { model, hooks, token, limits } = run;
  let protocol: ToolProtocol =
    run.toolMode === 'json' || (run.toolMode === 'auto' && run.jsonOnlyModels.has(model.id)) ? 'json' : 'native';
  const toolNames = run.tools.map((t) => t.name);
  const nativeTools: vscode.LanguageModelChatTool[] = run.tools.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.inputSchema,
  }));
  const toolsOverhead = await countText(model, JSON.stringify(nativeTools), token);

  let messages: vscode.LanguageModelChatMessage[] = [vscode.LanguageModelChatMessage.User(run.buildPrompt(protocol))];
  let counted: number[] = [];
  let steps = 0;
  let tokens = 0;
  let plainReplies = 0;
  /** complete_task was held back once already (a tool failed in the same step). */
  let completionHeld = false;
  const finish = (outcome: AgentOutcome): AgentResult => ({ outcome, steps, tokens, protocol });

  const execute = async (name: string, input: unknown): Promise<ToolOutcome> => {
    await hooks.setStatus('working', describeToolCall(name, input));
    const outcome = await hooks.runTool(name, input);
    await hooks.log('tool', summarizeToolCall(name, input, outcome));
    return outcome;
  };

  /** One last request at a limit (see AgentRun.lastWord): the briefing, a digest of what it found, the finishing tools. */
  const lastWord = async (spec: NonNullable<AgentRun['lastWord']>): Promise<AgentOutcome | null> => {
    const allowed = new Set(spec.tools);
    const closing = vscode.LanguageModelChatMessage.User(
      `## What you've found so far\n\n${digestOf(messages.slice(1)) || '(nothing yet)'}\n\n## Now\n\n${spec.message}${protocol === 'json' ? ' Reply with the JSON actions in a ```json block.' : ''}`,
    );
    const finalMessages = [messages[0], closing];
    const tools = nativeTools.filter((t) => allowed.has(t.name));
    const inputTokens = (counted[0] ?? 0) + (await countMessage(model, closing, token)) + (protocol === 'native' ? await countText(model, JSON.stringify(tools), token) : 0);
    steps++;
    await hooks.setStatus('thinking', 'At my limit: filing what I have…');
    let text = '';
    const calls: { name: string; input: unknown }[] = [];
    try {
      const response = await model.sendRequest(
        finalMessages,
        protocol === 'native' && tools.length ? { justification: JUSTIFICATION, tools, toolMode: vscode.LanguageModelChatToolMode.Auto } : { justification: JUSTIFICATION },
        token,
      );
      for await (const part of response.stream) {
        if (part instanceof vscode.LanguageModelTextPart) {
          text += part.value;
        } else if (part instanceof vscode.LanguageModelToolCallPart) {
          calls.push({ name: part.name, input: part.input });
        }
      }
    } catch (err) {
      await hooks.log('model', `Last word failed: ${truncate(errorMessage(err), 160)}`);
      return null;
    }
    const cost = inputTokens + (await countText(model, text + calls.map((c) => `\n${c.name} ${JSON.stringify(c.input)}`).join(''), token));
    tokens += cost;
    await hooks.charge(cost, steps);
    if (calls.length === 0) {
      calls.push(...parseJsonActions(text, [...allowed]).actions.map((a) => ({ name: a.tool, input: a.args })));
    }
    await hooks.log('model', `Last word at the limit: ${calls.length ? `asked for ${calls.map((c) => c.name).join(', ')}` : `replied "${truncate(oneLine(text), 120)}"`}`, cost);
    let used = false;
    for (const call of calls.filter((c) => allowed.has(c.name))) {
      if (token.isCancellationRequested) {
        return { kind: 'stopped' };
      }
      const outcome = await execute(call.name, call.input);
      if (outcome.complete) {
        return { kind: 'done', result: outcome.complete.result, ...(outcome.complete.needs ? { needs: outcome.complete.needs } : {}) };
      }
      used ||= !outcome.isError;
    }
    const said = calls.length ? '' : text.trim();
    return used ? { kind: 'done', result: said || spec.fallback } : null;
  };

  for (;;) {
    if (token.isCancellationRequested) {
      return finish({ kind: 'stopped' });
    }

    for (let i = counted.length; i < messages.length; i++) {
      counted.push(await countMessage(model, messages[i], token));
    }
    const inputTokens = counted.reduce((a, b) => a + b, 0) + (protocol === 'native' ? toolsOverhead : 0);
    const hit = checkStep({ stepsUsed: steps, taskTokens: tokens, nextInputTokens: inputTokens, dailyUsed: hooks.dailyUsed(), limits });
    if (hit) {
      // Any limit ends the attempt: a bear with a last word gets one more request to file its work first.
      if (run.lastWord && (hit.kind === 'steps' || (hit.kind === 'task_tokens' && steps > 0))) {
        const final = await lastWord(run.lastWord);
        if (final) {
          return finish(final);
        }
      }
      return finish({ kind: 'limit', hit });
    }

    steps++;
    const thinkingText =
      steps === 1 ? `Thinking about “${truncate(run.taskTitle, 50)}”…` : `Thinking… (step ${steps} of ${limits.maxSteps})`;
    // The first request ever shows VS Code's consent dialog, and sendRequest waits until it is answered.
    const awaitingConsent = run.canSendRequest() !== true;
    await hooks.setStatus(
      awaitingConsent ? 'waiting' : 'thinking',
      awaitingConsent ? 'Waiting for you to allow Copilot access: check the dialog.' : thinkingText,
    );
    // Stop may have been pressed while the status was being saved: don't spend a request.
    if (token.isCancellationRequested) {
      steps--;
      return finish({ kind: 'stopped' });
    }

    let response: vscode.LanguageModelChatResponse;
    try {
      response = await model.sendRequest(
        messages,
        protocol === 'native'
          ? { justification: JUSTIFICATION, tools: nativeTools, toolMode: vscode.LanguageModelChatToolMode.Auto }
          : { justification: JUSTIFICATION },
        token,
      );
    } catch (err) {
      if (token.isCancellationRequested) {
        return finish({ kind: 'stopped' });
      }
      const waiting = classifyLmError(err, model);
      if (waiting) {
        steps--;
        return finish({ kind: 'waiting', ...waiting });
      }
      if (protocol === 'native' && run.toolMode === 'auto' && looksLikeToolsUnsupported(err)) {
        await hooks.log('model', `${model.name} turned down tool calling (${truncate(errorMessage(err), 120)}); switching to JSON actions.`);
        run.jsonOnlyModels.add(model.id);
        protocol = 'json';
        messages = [vscode.LanguageModelChatMessage.User(run.buildPrompt('json'))];
        counted = [];
        plainReplies = 0;
        steps--;
        continue;
      }
      return finish({ kind: 'failed', error: errorMessage(err) });
    }
    if (awaitingConsent) {
      await hooks.setStatus('thinking', thinkingText);
    }

    let text = '';
    const calls: vscode.LanguageModelToolCallPart[] = [];
    let streamError: unknown;
    try {
      for await (const part of response.stream) {
        if (part instanceof vscode.LanguageModelTextPart) {
          if (!text.trim() && part.value.trim()) {
            await hooks.setStatus('working', 'Writing…');
          }
          text += part.value;
        } else if (part instanceof vscode.LanguageModelToolCallPart) {
          calls.push(part);
        }
      }
    } catch (err) {
      streamError = err;
    }

    const outputTokens = await countText(model, text + calls.map((c) => `\n${c.name} ${JSON.stringify(c.input)}`).join(''), token);
    const cost = inputTokens + outputTokens;
    tokens += cost;
    await hooks.charge(cost, steps);

    if (streamError !== undefined) {
      if (token.isCancellationRequested) {
        return finish({ kind: 'stopped' });
      }
      const waiting = classifyLmError(streamError, model);
      return finish(waiting ? { kind: 'waiting', ...waiting } : { kind: 'failed', error: errorMessage(streamError) });
    }
    await hooks.log('model', describeReply(steps, text, calls), cost);

    if (calls.length > 0) {
      messages.push(
        vscode.LanguageModelChatMessage.Assistant([...(text.trim() ? [new vscode.LanguageModelTextPart(text)] : []), ...calls]),
      );
      const results: vscode.LanguageModelToolResultPart[] = [];
      const failed: string[] = [];
      let completed: { result: string; needs?: string; callId: string } | undefined;
      for (const call of calls) {
        if (token.isCancellationRequested) {
          return finish({ kind: 'stopped' });
        }
        const outcome = await execute(call.name, call.input);
        results.push(new vscode.LanguageModelToolResultPart(call.callId, [new vscode.LanguageModelTextPart(outcome.text)]));
        if (outcome.complete) {
          completed = { result: outcome.complete.result, needs: outcome.complete.needs, callId: call.callId };
        } else if (outcome.isError) {
          failed.push(call.name);
        }
      }
      if (completed !== undefined) {
        // Finishing in the same step as a tool that failed means the result may claim something that didn't
        // happen: once per task, the bear sees the errors and finishes again.
        if (failed.length === 0 || completionHeld) {
          return finish({ kind: 'done', result: completed.result, ...(completed.needs ? { needs: completed.needs } : {}) });
        }
        completionHeld = true;
        const callId = completed.callId;
        const held = results.map((r) => (r.callId === callId ? new vscode.LanguageModelToolResultPart(callId, [new vscode.LanguageModelTextPart(heldCompletion(failed))]) : r));
        await hooks.log('system', `Not finished yet: ${failed.join(', ')} failed in the same step; asked to check and finish again.`);
        messages.push(vscode.LanguageModelChatMessage.User(held));
        continue;
      }
      messages.push(vscode.LanguageModelChatMessage.User(results));
      continue;
    }

    // No native tool calls: look for JSON actions in the text (the fallback protocol, or a model that "types" its tools).
    const parsed = parseJsonActions(text, toolNames);
    if (parsed.actions.length > 0 || parsed.errors.length > 0) {
      messages.push(vscode.LanguageModelChatMessage.Assistant(text));
      const outputs = parsed.errors.map((e) => `Error: ${e}`);
      const failed: string[] = [];
      for (const action of parsed.actions) {
        if (token.isCancellationRequested) {
          return finish({ kind: 'stopped' });
        }
        const outcome = await execute(action.tool, action.args);
        if (outcome.complete) {
          if (failed.length === 0 || completionHeld) {
            return finish({ kind: 'done', result: outcome.complete.result, ...(outcome.complete.needs ? { needs: outcome.complete.needs } : {}) });
          }
          completionHeld = true;
          await hooks.log('system', `Not finished yet: ${failed.join(', ')} failed in the same step; asked to check and finish again.`);
          outputs.push(`Result of complete_task:\n${heldCompletion(failed)}`);
          break;
        }
        if (outcome.isError) {
          failed.push(action.tool);
        }
        outputs.push(`Result of ${action.tool}:\n${outcome.text}`);
      }
      messages.push(
        vscode.LanguageModelChatMessage.User(`${outputs.join('\n\n')}\n\n${protocol === 'json' ? 'Reply with your next JSON action.' : 'Carry on.'}`),
      );
      continue;
    }

    // A plain answer with no tool call: nudge once, and accept a second plain answer as the result.
    plainReplies++;
    const reply = text.trim();
    if (reply && plainReplies >= 2) {
      return finish({ kind: 'done', result: reply });
    }
    messages.push(vscode.LanguageModelChatMessage.Assistant(reply || '(no reply)'));
    messages.push(vscode.LanguageModelChatMessage.User(protocol === 'native' ? NUDGE_NATIVE : NUDGE_JSON));
  }
}

/** One-off request used to compact notes. Returns the reply and its estimated token cost. */
export async function summarizeWithModel(
  model: vscode.LanguageModelChat,
  prompt: string,
  token: vscode.CancellationToken,
): Promise<{ text: string; tokens: number }> {
  const response = await model.sendRequest([vscode.LanguageModelChatMessage.User(prompt)], { justification: JUSTIFICATION }, token);
  let text = '';
  for await (const chunk of response.text) {
    text += chunk;
  }
  const tokens = (await countText(model, prompt, token)) + (await countText(model, text, token));
  return { text, tokens };
}

/** Token count from the model's tokenizer, falling back to a 4-characters-per-token estimate. */
export async function countText(model: vscode.LanguageModelChat, text: string, token?: vscode.CancellationToken): Promise<number> {
  if (!text) {
    return 0;
  }
  try {
    const n = await model.countTokens(text, token);
    return Number.isFinite(n) && n >= 0 ? n : estimateTokens(text);
  } catch {
    return estimateTokens(text);
  }
}

async function countMessage(model: vscode.LanguageModelChat, message: vscode.LanguageModelChatMessage, token: vscode.CancellationToken): Promise<number> {
  const text = message.content
    .map((part) => {
      if (part instanceof vscode.LanguageModelTextPart) {
        return part.value;
      }
      if (part instanceof vscode.LanguageModelToolCallPart) {
        return `${part.name} ${JSON.stringify(part.input)}`;
      }
      if (part instanceof vscode.LanguageModelToolResultPart) {
        return part.content.map((c) => (c instanceof vscode.LanguageModelTextPart ? c.value : '')).join('\n');
      }
      return '';
    })
    .join('\n');
  // A few tokens of per-message framing on top of the content.
  return (await countText(model, text, token)) + 4;
}

const LM_ERROR_CODES = ['NoPermissions', 'Blocked', 'NotFound'];

/** Copilot refusals that mean "wait for the user", and Copilot out of reach for a while, rather than "this task failed". */
export function classifyLmError(err: unknown, model: vscode.LanguageModelChat): { cause: WaitCause; message: string } | null {
  const code =
    err instanceof vscode.LanguageModelError
      ? err.code
      : isRecord(err) && typeof err.code === 'string' && LM_ERROR_CODES.includes(err.code)
        ? err.code
        : undefined;
  const detail = err instanceof Error && err.message ? ` (${truncate(err.message, 120)})` : '';
  switch (code) {
    case vscode.LanguageModelError.NoPermissions.name:
      return {
        cause: 'consent',
        message:
          "Copilot access wasn't allowed. Click Clear to be asked again, or allow Teddy Office under Accounts > Manage Language Model Access.",
      };
    case vscode.LanguageModelError.Blocked.name:
      return { cause: 'blocked', message: `Copilot turned the request down${detail}, probably a quota or rate limit. Click Continue to try again later.` };
    case vscode.LanguageModelError.NotFound.name:
      return {
        cause: 'no_model',
        message: `${model.name} isn't available any more. Pick another with "Teddy Office: Choose Model for Bear" and I'll carry on.`,
      };
    default:
      return isOfflineError(errorMessage(err)) ? { cause: 'offline', message: offlineMessage(errorMessage(err)) } : null;
  }
}

function looksLikeToolsUnsupported(err: unknown): boolean {
  const message = errorMessage(err).toLowerCase();
  return message.includes('tool') && /(not support|unsupported|doesn't support|does not support|not enabled|not available)/.test(message);
}

function describeReply(step: number, text: string, calls: readonly vscode.LanguageModelToolCallPart[]): string {
  if (calls.length > 0) {
    return `Step ${step}: asked for ${calls.map((c) => c.name).join(', ')}`;
  }
  const reply = oneLine(text);
  return reply ? `Step ${step}: replied "${truncate(reply, 120)}"` : `Step ${step}: empty reply`;
}
