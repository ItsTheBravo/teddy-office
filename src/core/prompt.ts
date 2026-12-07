import { BoardMessage, Limits, Task } from './types';
import { formatTokens } from './util';

export type ToolProtocol = 'native' | 'json';

interface SchemaProperty {
  type: string;
  description?: string;
  enum?: string[];
  /** For arrays: what each item is. */
  items?: SchemaProperty;
  /** For objects: their fields. */
  properties?: Record<string, SchemaProperty>;
  required?: string[];
}

export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: { type: 'object'; properties: Record<string, SchemaProperty>; required: string[] };
  example: Record<string, unknown>;
}

export interface Colleague {
  name: string;
  role: string;
}

export const TOOL_NAMES = ['read_file', 'list_files', 'write_notes', 'handoff', 'post_to_board', 'complete_task'] as const;

/**
 * The bear's tools. "handoff" is only offered when there is someone to hand off to. Extra tools (email, the Data
 * Desk) go before the board and complete_task. `omit` leaves tools out for routines that don't need them (every
 * tool is re-sent with each step, so a shorter list costs less).
 */
export function buildToolSpecs(
  others: readonly Colleague[],
  opts: { extra?: readonly ToolSpec[]; handoffEmail?: boolean | 'required'; omit?: readonly string[] } = {},
): ToolSpec[] {
  const specs: ToolSpec[] = [
    {
      name: 'read_file',
      description:
        'Read a text file in the workspace. Paths are relative to the workspace root. Long files come back in chunks: pass offset to read on.',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Workspace-relative path, for example "src/app.ts".' },
          offset: { type: 'number', description: 'Character offset to start from (default 0).' },
          maxChars: { type: 'number', description: 'How many characters to return (default 12000, at most 30000).' },
        },
        required: ['path'],
      },
      example: { path: 'README.md' },
    },
    {
      name: 'list_files',
      description: 'List workspace files that match a glob pattern (at most 200).',
      inputSchema: {
        type: 'object',
        properties: { glob: { type: 'string', description: 'Glob pattern, for example "**/*.dax" or "src/**".' } },
        required: ['glob'],
      },
      example: { glob: '**/*.md' },
    },
    {
      name: 'write_notes',
      description:
        'Add to your own notes.md, your long-term memory, which you read before every task. Save lasting facts worth knowing next time, in a line or two. mode "replace" rewrites the whole file.',
      inputSchema: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'What to remember.' },
          mode: { type: 'string', enum: ['append', 'replace'], description: 'append (default) or replace.' },
        },
        required: ['text'],
      },
      example: { text: 'The sales model uses DimDate as its marked date table.', mode: 'append' },
    },
  ];
  if (others.length > 0) {
    specs.push({
      name: 'handoff',
      description: `Create a task for another bear when part of the work belongs to their role. They reply on the message board when done.${
        opts.handoffEmail
          ? " They work only from the email you pass, its attachments and the workspace files: they can't join meetings, open links or contact anyone."
          : ''
      } Bears: ${others
        .map((o) => `${o.name} (${o.role})`)
        .join('; ')}.`,
      inputSchema: {
        type: 'object',
        properties: {
          to: { type: 'string', enum: others.map((o) => o.name), description: 'Which bear.' },
          title: { type: 'string', description: 'Short task title.' },
          body: { type: 'string', description: 'Everything they need to know to do it.' },
          ...(opts.handoffEmail
            ? { email: { type: 'string', description: 'The email this work came from (for example "M-0042"; several: "M-0042, M-0043"), so they can read it.' } }
            : {}),
          deliverable: {
            type: 'string',
            enum: ['workbook', 'answer'],
            description: 'What they must hand back. workbook: an Excel file (a report, a list, numbers by store, product or week); they can\'t finish without making one. answer: a written answer, a review or an outline.',
          },
        },
        required: opts.handoffEmail === 'required' ? ['to', 'title', 'body', 'email'] : ['to', 'title', 'body'],
      },
      example: { to: others[0].name, title: 'Turn these findings into three slides', body: '...' },
    });
  }
  specs.push(...(opts.extra ?? []));
  specs.push(
    {
      name: 'post_to_board',
      description: 'Post a short message on the shared office message board, for the other bears and the user.',
      inputSchema: {
        type: 'object',
        properties: {
          message: { type: 'string', description: 'The message (one or two sentences).' },
          to: { type: 'string', description: 'Optional: a bear name, or "you" for the user.' },
        },
        required: ['message'],
      },
      example: { message: 'Margin measures checked: two need DIVIDE().' },
    },
    {
      name: 'complete_task',
      description:
        'Finish your current task. result is what the user (or the bear who asked) receives, so make it complete and self-contained, in Markdown.',
      inputSchema: {
        type: 'object',
        properties: { result: { type: 'string', description: 'The full answer, in Markdown.' } },
        required: ['result'],
      },
      example: { result: '## Findings\n- ...' },
    },
  );
  const omit = new Set((opts.omit ?? []).filter((name) => name !== 'complete_task'));
  return specs.filter((s) => !omit.has(s.name));
}

/** Compact signature for the JSON protocol, e.g. read_file {"path": string, "offset"?: number}. */
export function toolSignature(spec: ToolSpec): string {
  const fields = Object.entries(spec.inputSchema.properties).map(([key, prop]) => {
    const optional = spec.inputSchema.required.includes(key) ? '' : '?';
    const type = prop.enum ? prop.enum.map((v) => JSON.stringify(v)).join(' | ') : prop.type;
    return `"${key}"${optional}: ${type}`;
  });
  return `${spec.name} {${fields.join(', ')}}`;
}

export function formatBoardLine(msg: BoardMessage, nameOf: (id: string | null) => string): string {
  const when = new Date(msg.ts);
  const time = Number.isNaN(when.getTime()) ? '--:--' : when.toTimeString().slice(0, 5);
  const to = msg.to ? ` → ${nameOf(msg.to)}` : '';
  const task = msg.taskId ? `, ${msg.taskId}` : '';
  return `[${time}] ${nameOf(msg.from)}${to} (${msg.kind}${task}): ${msg.text}`;
}

export interface PromptInput {
  bear: Colleague;
  persona: string;
  notes: string;
  task: Task;
  createdByName: string;
  /** Why the last attempt at this task ended, when it is being retried. */
  previousAttempt: string | null;
  boardLines: readonly string[];
  others: readonly Colleague[];
  limits: Limits;
  protocol: ToolProtocol;
  tools: readonly ToolSpec[];
  today: string;
  /** Extra briefing sections: email, the Data Desk. */
  extraContext?: readonly string[];
}

/** A role as it reads mid-sentence: "Data analyst: Power BI…" → "data analyst: Power BI…"; "PA: …" stays as it is. */
export function roleInSentence(role: string): string {
  return /^[A-Z]{2}/.test(role) ? role : role.charAt(0).toLowerCase() + role.slice(1);
}

/** The briefing sent as the first message of every task. */
export function buildPrompt(i: PromptInput): string {
  const parts: string[] = [];
  parts.push(`You are ${i.bear.name}, a teddy bear who works at Teddy Office as the ${roleInSentence(i.bear.role)}. Today is ${i.today}.`);
  parts.push(`# Your persona\n\n${i.persona.trim() || '(No persona written yet.)'}`);
  parts.push(`# Your notes (long-term memory from notes.md)\n\n${i.notes.trim() || '(Empty.)'}`);
  parts.push(`# Office message board (latest last)\n\n${i.boardLines.length ? i.boardLines.join('\n') : '(Quiet so far.)'}`);
  if (i.others.length) {
    parts.push(`# Your colleagues\n\n${i.others.map((o) => `- ${o.name}: ${o.role}`).join('\n')}`);
  }
  parts.push(...(i.extraContext ?? []));

  const task: string[] = [`# Your task: ${i.task.id}`, '', `From: ${i.createdByName}`, `Title: ${i.task.title}`];
  if (i.task.body.trim()) {
    task.push('', 'Details:', i.task.body.trim());
  }
  if (i.previousAttempt) {
    task.push('', `This task was started before and didn't finish (${i.previousAttempt}). Start again and be efficient.`);
  }
  parts.push(task.join('\n'));

  const has = (name: string) => i.tools.some((t) => t.name === name);
  const rules = [
    '# How to work',
    '',
    '- Use your tools to look at what you need, then call complete_task with the full result. The result is all the user sees, so make it self-contained.',
    has('read_file')
      ? '- You can only read files inside the workspace. You cannot edit project files, run commands or send email: put any code or text you propose in your result.'
      : '- You cannot edit project files, run commands or send email: put any code or text you propose in your result.',
    ...(has('handoff') ? ["- Hand off only work that clearly belongs to another bear's role. Never hand work back to the bear who gave it to you."] : []),
    ...(has('write_notes') ? ['- Save lasting facts with write_notes, in a line or two. Your task history is logged for you.'] : []),
    `- Every step re-sends the whole conversation, so work in few steps: call several tools at once, and finish${
      has('write_notes') ? ' (with any write_notes)' : ''
    } in the same step as your last actions.`,
    `- Limits for this task: ${i.limits.maxSteps} model requests and about ${formatTokens(i.limits.maxTaskTokens)} tokens. Read only what you need.`,
  ];
  parts.push(rules.join('\n'));

  if (i.protocol === 'json') {
    const lines = [
      '# Using tools (JSON actions)',
      '',
      'To use a tool, reply with one JSON object in a ```json code block and nothing else, for example:',
      '',
      '```json',
      JSON.stringify({ tool: i.tools[0]?.name ?? 'complete_task', args: i.tools[0]?.example ?? { result: '...' } }),
      '```',
      '',
      'You get the result in the next message. Tools:',
      '',
      ...i.tools.map((t) => `- ${toolSignature(t)}: ${t.description}`),
      '',
      'Finish with {"tool": "complete_task", "args": {"result": "..."}}.',
    ];
    parts.push(lines.join('\n'));
  }
  return parts.join('\n\n');
}
