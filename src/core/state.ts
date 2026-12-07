import { BEAR_STATUSES, BearState, BearStatus, WAIT_REASONS, WaitReason } from './types';
import { isRecord, oneLine, truncate } from './util';

export function defaultState(now: string, today: string): BearState {
  return {
    status: 'idle',
    statusText: '',
    currentTask: null,
    lastActive: now,
    tokensUsedToday: 0,
    tokensDate: today,
    waitReason: null,
  };
}

/** Reads state.json content, tolerating hand edits: unknown or missing fields fall back to defaults. */
export function normalizeState(raw: unknown, now: string, today: string): BearState {
  const base = defaultState(now, today);
  if (!isRecord(raw)) {
    return base;
  }
  const status = BEAR_STATUSES.includes(raw.status as BearStatus) ? (raw.status as BearStatus) : base.status;
  const tokens = typeof raw.tokensUsedToday === 'number' && Number.isFinite(raw.tokensUsedToday) ? Math.max(0, Math.round(raw.tokensUsedToday)) : 0;
  return {
    status,
    statusText: typeof raw.statusText === 'string' ? raw.statusText : '',
    currentTask: typeof raw.currentTask === 'string' && raw.currentTask ? raw.currentTask : null,
    lastActive: typeof raw.lastActive === 'string' && raw.lastActive ? raw.lastActive : now,
    tokensUsedToday: tokens,
    tokensDate: typeof raw.tokensDate === 'string' && raw.tokensDate ? raw.tokensDate : today,
    waitReason: WAIT_REASONS.includes(raw.waitReason as WaitReason) ? (raw.waitReason as WaitReason) : null,
  };
}

/** A bear that's waiting for you or in error doesn't pick up new work until you clear it. */
export function isHeld(state: BearState): boolean {
  return state.status === 'waiting' || state.status === 'error';
}

/** A bear that couldn't reach Copilot tries again after this long (or sooner, when Copilot's models change). */
export const OFFLINE_RETRY_MINUTES = 5;

// Copilot couldn't be reached (the connection dropped, as after sleep), or isn't ready yet (VS Code just started and
// Copilot hasn't registered its models). Both clear up on their own.
const OFFLINE = /net::ERR_|network connection|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|fetch failed|chat provider .*not registered/i;

/** True for a Copilot error that clears up on its own, so the task waits and goes again instead of failing. */
export function isOfflineError(message: string): boolean {
  return OFFLINE.test(message);
}

/** What a bear says while it waits for Copilot to come back. */
export function offlineMessage(error: string): string {
  return `Couldn't reach Copilot (${truncate(oneLine(error), 120)}). I'll try again in ${OFFLINE_RETRY_MINUTES} minutes, or as soon as Copilot is back.`;
}

/** A bear waiting because Copilot couldn't be reached, whose wait is up. */
export function offlineRetryDue(state: BearState, nowMs: number): boolean {
  if (state.status !== 'waiting' || state.waitReason !== 'offline') {
    return false;
  }
  const since = Date.parse(state.lastActive);
  return !Number.isFinite(since) || nowMs - since >= OFFLINE_RETRY_MINUTES * 60_000;
}

/**
 * A bear held until the owner does something: stopped by an error, or waiting at a limit or a Copilot refusal. The
 * council doesn't wait on him, so it goes ahead without such a bear's reviews. (The daily budget, consent, a missing
 * model, a restart and Copilot being out of reach clear up or carry on by themselves.)
 */
export function waitsForYou(state: BearState): boolean {
  return state.status === 'error' || (state.status === 'waiting' && (state.waitReason === 'limit' || state.waitReason === 'blocked'));
}
