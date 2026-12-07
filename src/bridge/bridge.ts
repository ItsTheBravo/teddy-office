import { spawn } from 'child_process';
import { truncate } from '../core/util';

/** An error from the bridge, with its code: python, outlook, gone, input, config, signin, datadesk, timeout, internal. */
export class BridgeError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** The office's hands for Outlook and the Data Desk (bridge/teddy_bridge.py). */
export interface Bridge {
  call<T>(command: string, request: Record<string, unknown>, timeoutMs?: number): Promise<T>;
}

export interface BridgeLogger {
  info(message: string): void;
  warn(message: string): void;
}

/** The Python command from teddyOffice.python, or the platform default ("py -3" on Windows). */
export function pythonCommand(setting: readonly string[]): string[] {
  const parts = setting.filter((p) => typeof p === 'string' && p.trim() !== '');
  if (parts.length > 0) {
    return [...parts];
  }
  return process.platform === 'win32' ? ['py', '-3'] : ['python3'];
}

/**
 * Runs the Python bridge hidden, once per call: the request goes in on stdin as JSON and one JSON answer comes
 * back on stdout. Calls run one at a time, so Outlook and the Data Desk never see two at once.
 */
export class PythonBridge implements Bridge {
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly command: () => string[],
    private readonly script: string,
    private readonly log: BridgeLogger,
  ) {}

  call<T>(command: string, request: Record<string, unknown>, timeoutMs = 120_000): Promise<T> {
    const run = this.chain.then(
      () => this.once<T>(command, request, timeoutMs),
      () => this.once<T>(command, request, timeoutMs),
    );
    this.chain = run.catch(() => undefined);
    return run;
  }

  private once<T>(command: string, request: Record<string, unknown>, timeoutMs: number): Promise<T> {
    const [exe, ...args] = this.command();
    const started = Date.now();
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const done = (fn: () => void) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          fn();
        }
      };
      const child = spawn(exe, [...args, this.script, command], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
      });
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      const timer = setTimeout(
        () =>
          done(() => {
            child.kill();
            reject(new BridgeError('timeout', `${command} took longer than ${Math.round(timeoutMs / 1000)} seconds, so it was stopped.`));
          }),
        timeoutMs,
      );
      child.stdout.on('data', (d: Buffer) => out.push(d));
      child.stderr.on('data', (d: Buffer) => err.push(d));
      child.stdin.on('error', () => undefined);
      child.on('error', (e) =>
        done(() =>
          reject(new BridgeError('python', `Couldn't run Python (${exe}): ${e.message}. Set teddyOffice.python to the command that runs Python 3.`)),
        ),
      );
      child.on('close', (code) =>
        done(() => {
          const text = Buffer.concat(out).toString('utf8').trim();
          const errors = Buffer.concat(err).toString('utf8').trim();
          let answer: { ok?: boolean; data?: unknown; code?: string; error?: string };
          try {
            answer = JSON.parse(text);
          } catch {
            reject(new BridgeError('internal', `${command} gave no answer (exit code ${code}). ${truncate(errors || text, 300)}`));
            return;
          }
          const seconds = ((Date.now() - started) / 1000).toFixed(1);
          if (answer.ok) {
            this.log.info(`Bridge ${command}: done in ${seconds} s.`);
            resolve(answer.data as T);
          } else {
            this.log.warn(`Bridge ${command}: ${answer.code ?? 'error'} after ${seconds} s: ${truncate(answer.error ?? '', 300)}`);
            reject(new BridgeError(answer.code ?? 'internal', answer.error ?? 'The bridge reported an unknown error.'));
          }
        }),
      );
      child.stdin.end(JSON.stringify(request), 'utf8');
    });
  }
}
