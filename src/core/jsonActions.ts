// Fallback tool protocol for models without native tool calling: the model replies with
// {"tool": "<name>", "args": {...}} (or an array of them), ideally inside a ```json block.

import { isRecord } from './util';

export interface JsonAction {
  tool: string;
  args: Record<string, unknown>;
}

export interface JsonActionParse {
  actions: JsonAction[];
  errors: string[];
}

export function parseJsonActions(text: string, knownTools: readonly string[]): JsonActionParse {
  const candidates: string[] = [];
  const fence = /```[a-zA-Z]*[ \t]*\n?([\s\S]*?)```/g;
  let match: RegExpExecArray | null;
  while ((match = fence.exec(text)) !== null) {
    candidates.push(match[1].trim());
  }
  if (candidates.length === 0) {
    candidates.push(...extractBalancedJson(text));
  }

  const result: JsonActionParse = { actions: [], errors: [] };
  for (const candidate of candidates) {
    if (!candidate.startsWith('{') && !candidate.startsWith('[')) {
      continue;
    }
    let value: unknown;
    try {
      value = JSON.parse(candidate);
    } catch (err) {
      if (/"(tool|action)"\s*:/.test(candidate)) {
        result.errors.push(`Your JSON action could not be parsed (${err instanceof Error ? err.message : String(err)}).`);
      }
      continue;
    }
    collect(value, knownTools, result);
  }
  return result;
}

function collect(value: unknown, knownTools: readonly string[], out: JsonActionParse): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      collect(item, knownTools, out);
    }
    return;
  }
  if (!isRecord(value)) {
    return;
  }
  if (Array.isArray(value.actions)) {
    collect(value.actions, knownTools, out);
    return;
  }
  const tool = [value.tool, value.action, value.name].find((v): v is string => typeof v === 'string');
  if (!tool) {
    return;
  }
  if (!knownTools.includes(tool)) {
    out.errors.push(`Unknown tool "${tool}". Use one of: ${knownTools.join(', ')}.`);
    return;
  }
  const rawArgs = value.args ?? value.arguments ?? value.input ?? value.parameters;
  let args: Record<string, unknown> = {};
  if (isRecord(rawArgs)) {
    args = rawArgs;
  } else if (typeof rawArgs === 'string') {
    try {
      const parsed: unknown = JSON.parse(rawArgs);
      if (isRecord(parsed)) {
        args = parsed;
      }
    } catch {
      out.errors.push(`The args for "${tool}" were not valid JSON.`);
      return;
    }
  } else if (rawArgs === undefined) {
    // Arguments written inline: {"tool": "read_file", "path": "a.txt"}
    const rest: Record<string, unknown> = { ...value };
    delete rest.tool;
    delete rest.action;
    delete rest.name;
    args = rest;
  }
  out.actions.push({ tool, args });
}

/** Top-level {...} or [...] spans in free text, skipping brackets inside JSON strings. */
export function extractBalancedJson(text: string): string[] {
  const spans: string[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      if (depth > 0) {
        inString = true;
      }
      continue;
    }
    if (ch === '{' || ch === '[') {
      if (depth === 0) {
        start = i;
      }
      depth++;
    } else if ((ch === '}' || ch === ']') && depth > 0) {
      depth--;
      if (depth === 0 && start >= 0) {
        spans.push(text.slice(start, i + 1));
        start = -1;
      }
    }
  }
  return spans;
}
