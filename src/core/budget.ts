import { BearState, Limits, Task } from './types';
import { formatTokens } from './util';

export type LimitKind = 'steps' | 'task_tokens' | 'daily';

export interface LimitHit {
  kind: LimitKind;
  message: string;
}

export interface StepCheck {
  /** Model requests already made on this attempt. */
  stepsUsed: number;
  /** Tokens already used on this attempt. */
  taskTokens: number;
  /** Estimated input tokens of the request about to be sent. */
  nextInputTokens: number;
  /** Tokens used by all bears today. */
  dailyUsed: number;
  limits: Limits;
}

/** Checked before every model request. Returns why the bear must stop, or null to carry on. */
export function checkStep(c: StepCheck): LimitHit | null {
  const { limits } = c;
  if (c.stepsUsed >= limits.maxSteps) {
    return {
      kind: 'steps',
      message: `I've used all ${limits.maxSteps} steps allowed for one task. Click Continue to give me ${limits.maxSteps} more, or Reply to tell me what to focus on.`,
    };
  }
  if (hasDailyBudget(limits) && c.dailyUsed + c.nextInputTokens > limits.dailyBudget) {
    return dailyHit(c.dailyUsed, limits);
  }
  if (c.taskTokens + c.nextInputTokens > limits.maxTaskTokens) {
    if (c.stepsUsed === 0) {
      return {
        kind: 'task_tokens',
        message: `My briefing alone is about ${formatTokens(c.nextInputTokens)} tokens, more than the ${formatTokens(limits.maxTaskTokens)} allowed per task. Shorten persona.md or notes.md, or raise "Max Tokens Per Task".`,
      };
    }
    return {
      kind: 'task_tokens',
      message: `The next step would take this task past ${formatTokens(limits.maxTaskTokens)} tokens (${formatTokens(c.taskTokens)} used so far). Click Continue for a fresh allowance, or Reply to tell me what to focus on.`,
    };
  }
  return null;
}

/** Checked before a bear picks up a task. */
export function checkCanStart(dailyUsed: number, limits: Limits): LimitHit | null {
  return hasDailyBudget(limits) && dailyUsed >= limits.dailyBudget ? dailyHit(dailyUsed, limits) : null;
}

/** A daily budget of 0 means none: each task still has its own allowance of steps and tokens. */
export function hasDailyBudget(limits: Pick<Limits, 'dailyBudget'>): boolean {
  return limits.dailyBudget > 0;
}

/** The parts of the settings that decide a task's allowance. */
export interface AllowanceSettings {
  limits: Limits;
  emailTaskTokens: number;
  mail: { maxStepsPerRound: number; maxTokensPerRound: number };
  research: { maxStepsPerRound: number; maxTokensPerRound: number };
  council: { maxStepsPerReview: number; maxTokensPerReview: number };
  bau?: { maxStepsPerRound: number; maxTokensPerRound: number };
}

/**
 * The allowance for one attempt at a task. Post rounds, research rounds, BAU rounds and the council's reviews and
 * verdicts have their own allowances; work from email or the Data Desk reads emails and attachments (re-sent with
 * every step), so it gets a bigger token allowance too, and a request for a workbook more steps and tokens again.
 */
/** A council bear's quick check of an answer the owner already has: a few requests, a small allowance. */
export const ANSWER_CHECK = { steps: 4, tokens: 40_000 };
/** A request for a workbook: finding the model, querying it, checking the numbers and building the file take room. */
export const WORKBOOK_JOB = { steps: 16, tokens: 300_000 };

export function taskLimits(task: Pick<Task, 'kind' | 'refs' | 'deliver'>, settings: AllowanceSettings): Limits {
  if (task.kind === 'mail') {
    return { ...settings.limits, maxSteps: settings.mail.maxStepsPerRound, maxTaskTokens: settings.mail.maxTokensPerRound };
  }
  if (task.kind === 'research') {
    return { ...settings.limits, maxSteps: settings.research.maxStepsPerRound, maxTaskTokens: settings.research.maxTokensPerRound };
  }
  if (task.kind === 'review') {
    return { ...settings.limits, maxSteps: settings.council.maxStepsPerReview, maxTaskTokens: settings.council.maxTokensPerReview };
  }
  if (task.kind === 'bau' && settings.bau) {
    return { ...settings.limits, maxSteps: settings.bau.maxStepsPerRound, maxTaskTokens: settings.bau.maxTokensPerRound };
  }
  if (task.kind === 'check') {
    return { ...settings.limits, maxSteps: ANSWER_CHECK.steps, maxTaskTokens: ANSWER_CHECK.tokens };
  }
  const fromInbox = (task.refs?.mail?.length ?? 0) > 0 || task.kind === 'ticket';
  const tokens = fromInbox ? Math.max(settings.limits.maxTaskTokens, settings.emailTaskTokens) : settings.limits.maxTaskTokens;
  if (task.deliver === 'workbook') {
    return { ...settings.limits, maxSteps: Math.max(settings.limits.maxSteps, WORKBOOK_JOB.steps), maxTaskTokens: Math.max(tokens, WORKBOOK_JOB.tokens) };
  }
  return fromInbox ? { ...settings.limits, maxTaskTokens: tokens } : settings.limits;
}

function dailyHit(used: number, limits: Limits): LimitHit {
  return {
    kind: 'daily',
    message: `The office's daily budget of ${formatTokens(limits.dailyBudget)} tokens is used up (${formatTokens(used)} today). I'll wait until tomorrow, or raise "Daily Token Budget" in settings.`,
  };
}

export function tokensToday(state: BearState, today: string): number {
  return state.tokensDate === today ? state.tokensUsedToday : 0;
}

export function dailyUsed(states: Iterable<BearState>, today: string): number {
  let total = 0;
  for (const state of states) {
    total += tokensToday(state, today);
  }
  return total;
}
