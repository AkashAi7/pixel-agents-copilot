import * as fs from 'fs';
import * as path from 'path';

import { isRecord } from '../shared/factory.js';
import type { LiveStatus } from '../shared/liveAgents.js';

/** The parts of a conversation worth showing at a glance. */
export interface Recap {
  prompt?: string;
  reply?: string;
  files?: string[];
}

const CLAUDE_EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

function textOf(content: unknown): string {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  return content
    .filter((block) => isRecord(block) && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text as string)
    .join('\n')
    .trim();
}

/** Reads one record of a Claude Code transcript. */
export function claudeRecap(record: Record<string, unknown>): Recap | null {
  if (record.isMeta || record.isSidechain) return null;
  const content = isRecord(record.message) ? record.message.content : record.content;
  if (record.type === 'user') {
    const prompt = textOf(content);
    // Slash commands and injected reminders are recorded as user text in angle brackets.
    return prompt && !prompt.startsWith('<') ? { prompt } : null;
  }
  if (record.type !== 'assistant') return null;
  const reply = textOf(content);
  const files = (Array.isArray(content) ? content : []).flatMap((block) => {
    if (!isRecord(block) || block.type !== 'tool_use' || !isRecord(block.input)) return [];
    const file = block.input.file_path ?? block.input.notebook_path;
    return CLAUDE_EDIT_TOOLS.has(String(block.name)) && typeof file === 'string' ? [file] : [];
  });
  return reply || files.length
    ? { ...(reply ? { reply } : {}), ...(files.length ? { files } : {}) }
    : null;
}

/** Reads one event of a Copilot agent session. */
export function copilotRecap(event: Record<string, unknown>, cwd?: string): Recap | null {
  if (event.agentId || !isRecord(event.data)) return null;
  const { data } = event;
  if (event.type === 'user.message' && typeof data.content === 'string' && data.content.trim())
    return { prompt: data.content.trim() };
  if (event.type === 'assistant.message' && typeof data.content === 'string' && data.content.trim())
    return { reply: data.content.trim() };
  if (event.type !== 'tool.execution_start') return null;
  let files: string[] = [];
  if (data.toolName === 'edit' || data.toolName === 'create') {
    if (isRecord(data.arguments) && typeof data.arguments.path === 'string')
      files = [data.arguments.path];
  } else if (data.toolName === 'apply_patch') {
    const patch = isRecord(data.arguments) ? data.arguments.input : data.arguments;
    files = [...String(patch).matchAll(/^\*\*\* (?:Add|Update) File: (.+)$/gm)].map(([, file]) =>
      file.trim(),
    );
  }
  return files.length
    ? { files: files.map((file) => (cwd ? path.resolve(cwd, file) : file)).reverse() }
    : null;
}

const TAIL_BYTES = 512 * 1024;

/** What an already running Claude session was doing, from the end of its transcript. */
export function summarizeClaudeTranscript(file: string): Recap & { status?: LiveStatus } {
  const { size, mtimeMs } = fs.statSync(file);
  const length = Math.min(size, TAIL_BYTES);
  const buffer = Buffer.alloc(length);
  const fd = fs.openSync(file, 'r');
  try {
    fs.readSync(fd, buffer, 0, length, size - length);
  } finally {
    fs.closeSync(fd);
  }
  const summary: Recap & { status?: LiveStatus } = {};
  for (const line of buffer.toString('utf8').split('\n')) {
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord(record)) continue;
    const recap = claudeRecap(record);
    if (recap?.prompt) {
      summary.prompt = recap.prompt;
      delete summary.reply;
    }
    if (recap?.reply) summary.reply = recap.reply;
    if (recap?.files) summary.files = [...new Set([...recap.files, ...(summary.files ?? [])])];
    if (record.type === 'system' && record.subtype === 'turn_duration') summary.status = 'waiting';
    else if (record.type === 'user' || record.type === 'assistant') summary.status = 'active';
  }
  // A text-only turn has no end marker, so a quiet transcript means the turn is over.
  if (summary.status === 'active' && Date.now() - mtimeMs > 60_000)
    summary.status = summary.reply ? 'waiting' : undefined;
  return summary;
}
