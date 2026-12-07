import { Bridge } from '../bridge/bridge';
import { Settings } from '../config';
import { WorkspaceRoot } from '../core/paths';
import { BearConfig } from '../core/types';
import { OfficeStore } from '../store/officeStore';
import { OfficeEvent } from './protocol';

export interface ServiceLogger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

/** What the phase 2 services (mail, Data Desk, approvals, the plan) need from the office. */
export interface ServiceHost {
  readonly store: OfficeStore;
  readonly bridge: Bridge;
  readonly log: ServiceLogger;
  settings(): Settings;
  roster(): readonly BearConfig[];
  nameOf(id: string | null): string;
  /** Something for the bears to act out. */
  event(e: OfficeEvent): void;
  /** New or approved tasks: look at the queue again. */
  queueChanged(): void;
  /** Stop All holds the queue; the services wait too. */
  paused(): boolean;
  /** Queued, or proposed (waiting for your OK), for new work from email and the Data Desk right now. */
  newWorkStatus(): 'queued' | 'proposed';
  /** Parts of the office view to refresh. */
  refresh(...parts: ('mail' | 'dataDesk' | 'inTray' | 'board')[]): void;
  now(): Date;
  /** The workspace folders and the read-only folders the bears may read. */
  roots(): readonly WorkspaceRoot[];
}

/** Runs fn every minute, and once soon after start-up. Returns a disposer. */
export function every(minuteFn: () => Promise<void>, firstDelayMs: number): { dispose(): void } {
  const run = () => void minuteFn().catch(() => undefined);
  const first = setTimeout(run, firstDelayMs);
  const timer = setInterval(run, 60_000);
  return {
    dispose: () => {
      clearTimeout(first);
      clearInterval(timer);
    },
  };
}
