import { execFile, spawn } from 'child_process';
import * as fs from 'fs';

export interface ProcessResult {
  exitCode: number;
  output: string;
}

export interface ProcessOptions {
  cwd: string;
  signal?: AbortSignal;
  log?: string;
  timeoutMs?: number;
  shell?: boolean;
  onOutput?: (chunk: Buffer) => void;
  onStdout?: (chunk: Buffer) => void;
}

export function runProcess(
  command: string,
  args: string[],
  options: ProcessOptions,
): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) return reject(new Error('Factory operation cancelled.'));
    const log = options.log ? fs.openSync(options.log, 'w') : undefined;
    const child = spawn(command, args, {
      cwd: options.cwd,
      shell: options.shell ?? false,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    let stopped: string | undefined;
    let ioError: Error | undefined;
    const capture = (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-16_000);
      options.onOutput?.(chunk);
      if (log !== undefined && !ioError) {
        try {
          fs.writeSync(log, chunk);
        } catch (error) {
          ioError = error instanceof Error ? error : new Error(String(error));
          stop('Could not persist process output.');
        }
      }
    };
    const stop = (reason: string) => {
      if (stopped) return;
      stopped = reason;
      if (child.pid && process.platform === 'win32') {
        execFile('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], (error) => {
          if (error && child.exitCode === null) child.kill();
        });
      } else {
        if (child.pid) {
          try {
            process.kill(-child.pid, 'SIGKILL');
          } catch (error) {
            if (!(error instanceof Error) || !('code' in error) || error.code !== 'ESRCH') {
              ioError = error instanceof Error ? error : new Error(String(error));
              child.kill('SIGKILL');
            }
          }
        }
      }
    };
    const abort = () => stop('Factory operation cancelled.');
    const timer = setTimeout(
      () => stop('Factory operation timed out.'),
      options.timeoutMs ?? 15 * 60_000,
    );
    options.signal?.addEventListener('abort', abort, { once: true });
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', abort);
      if (log !== undefined) fs.closeSync(log);
    };
    child.stdout.on('data', capture);
    if (options.onStdout) child.stdout.on('data', options.onStdout);
    child.stderr.on('data', capture);
    child.once('error', (error) => {
      cleanup();
      reject(error);
    });
    child.once('close', (code) => {
      if (child.pid === undefined) return;
      cleanup();
      if (ioError) reject(ioError);
      else if (stopped) reject(new Error(stopped));
      else resolve({ exitCode: code ?? -1, output });
    });
  });
}

export async function git(cwd: string, args: string[], signal?: AbortSignal): Promise<string> {
  const options = process.platform === 'win32' ? ['-c', 'core.longpaths=true'] : [];
  const result = await runProcess('git', ['--no-pager', ...options, ...args], {
    cwd,
    signal,
    timeoutMs: 60_000,
  });
  if (result.exitCode !== 0) throw new Error(`git ${args[0]} failed: ${result.output}`);
  return result.output.trim();
}
