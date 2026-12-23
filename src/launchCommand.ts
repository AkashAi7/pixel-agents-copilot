import * as path from 'path';

const TASK_VARIABLE = 'PIXEL_AGENTS_TASK';

export interface ClaudeLaunch {
  command: string;
  env?: Record<string, string>;
  /** The shell cannot carry the task unchanged, so the user pastes it. */
  pasteTask?: boolean;
}

/**
 * Starts Claude with its first prompt as an argument. The task travels in an environment variable
 * so that no shell ever parses its text.
 */
export function claudeLaunch(
  sessionId: string,
  task: string | undefined,
  shell: string,
): ClaudeLaunch {
  const command = `claude --session-id ${sessionId}`;
  let text = task?.trim();
  if (!text) return { command };
  const name = path.win32
    .basename(shell)
    .toLowerCase()
    .replace(/\.exe$/, '');
  const windowsShell = name === 'cmd' || name === 'powershell' || name === 'pwsh';
  // Windows PowerShell and npm's .cmd shim lose quotes, line breaks and %NAME%. Pasting keeps the
  // task exactly as written.
  if (windowsShell && /["\r\n]|%[^%\s]+%|\\$/.test(text)) return { command, pasteTask: true };
  // A leading dash would be read as an option.
  if (text.startsWith('-')) text = ` ${text}`;
  const env = { [TASK_VARIABLE]: text };
  if (name === 'cmd') return { command: `${command} "%${TASK_VARIABLE}%"`, env };
  if (windowsShell) return { command: `${command} "$env:${TASK_VARIABLE}"`, env };
  if (['bash', 'zsh', 'sh', 'dash', 'ksh', 'fish'].includes(name))
    return { command: `${command} "$${TASK_VARIABLE}"`, env };
  return { command, pasteTask: true };
}

/** A readable default name: `python scripts/run.py` becomes `python`. */
export function commandName(command: string): string {
  const [, quoted, bare] = /^(?:"([^"]+)"|(\S+))/.exec(command.trim()) ?? [];
  return path.win32.basename(quoted ?? bare ?? 'Command').replace(/\.(exe|cmd|bat|ps1)$/i, '');
}
