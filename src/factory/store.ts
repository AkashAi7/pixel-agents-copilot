import * as fs from 'fs';
import * as path from 'path';

import type {
  FactoryEvidence,
  FactoryFinding,
  FactoryProposal,
  FactoryRun,
  FactoryState,
  FactoryTask,
  FactoryThreadEntry,
} from '../../shared/factory.js';
import {
  engineerCount,
  FACTORY_PHASES,
  isBusyPhase,
  isFactoryMember,
  isRecord,
} from '../../shared/factory.js';

function recordTransitions(previous: FactoryRun | null, run: FactoryRun): void {
  const events = (run.audit ??= []);
  const at = Date.now();
  const prior = previous?.id === run.id ? previous : null;
  if (!prior || prior.status !== run.status)
    events.push({ at, action: prior ? run.status : 'created' });
  if (!!prior?.autoMerge !== !!run.autoMerge)
    events.push({ at, action: run.autoMerge ? 'auto-merge enabled' : 'auto-merge disabled' });
  for (const task of run.tasks) {
    const before = prior?.tasks.find((entry) => entry.id === task.id);
    const identity = { at, taskId: task.id, worker: task.worker, attempt: task.attempt };
    if (before?.phase !== task.phase) {
      events.push({
        ...identity,
        action: task.phase,
        revision: task.phase === 'done' ? task.integrationEvidence?.revision : task.revision,
      });
    }
    for (const key of ['evidence', 'integrationEvidence'] as const) {
      const check = task[key];
      if (check && check.finishedAt !== before?.[key]?.finishedAt) {
        events.push({
          ...identity,
          action: key === 'evidence' ? 'ticket check' : 'integration check',
          revision: check.revision,
          log: check.log,
          exitCode: check.exitCode,
        });
      }
    }
  }
}

function isEvidence(value: unknown): value is FactoryEvidence {
  return (
    isRecord(value) &&
    typeof value.command === 'string' &&
    typeof value.exitCode === 'number' &&
    typeof value.revision === 'string' &&
    typeof value.log === 'string' &&
    typeof value.finishedAt === 'number'
  );
}

function isTask(value: unknown): value is FactoryTask {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.title === 'string' &&
    Number.isSafeInteger(value.attempt) &&
    Number(value.attempt) >= 0 &&
    Array.isArray(value.dependsOn) &&
    value.dependsOn.every((id: unknown) => typeof id === 'string') &&
    FACTORY_PHASES.some((phase) => phase === value.phase) &&
    ['branch', 'worktree', 'revision', 'error'].every(
      (key) => value[key] === undefined || typeof value[key] === 'string',
    ) &&
    ['worker', 'startedAt', 'finishedAt'].every(
      (key) => value[key] === undefined || typeof value[key] === 'number',
    ) &&
    (value.evidence === undefined || isEvidence(value.evidence)) &&
    (value.integrationEvidence === undefined || isEvidence(value.integrationEvidence))
  );
}

function isFinding(value: unknown): value is FactoryFinding {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.taskId === 'string' &&
    typeof value.text === 'string' &&
    typeof value.timestamp === 'number' &&
    ['FACT', 'FAIL', 'NOTE'].includes(String(value.kind))
  );
}

function isConversationEntry(value: unknown): value is FactoryThreadEntry {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.timestamp === 'number' &&
    typeof value.text === 'string' &&
    ((value.from === 'human' && value.kind === 'ask') ||
      (value.from === 'agent' && value.kind === 'answer') ||
      (value.from === 'system' && value.kind === 'status'))
  );
}

function isRun(value: unknown): value is FactoryRun {
  return (
    isRecord(value) &&
    (value.agensh === undefined || typeof value.agensh === 'boolean') &&
    (value.peerNotes === undefined ||
      (Array.isArray(value.peerNotes) &&
        value.peerNotes.every(
          (note) =>
            isRecord(note) &&
            Number.isSafeInteger(note.ticket) &&
            Number.isSafeInteger(note.attempt) &&
            typeof note.timestamp === 'number' &&
            typeof note.text === 'string' &&
            (note.kind === 'OBSERVED' || note.kind === 'SUGGESTION'),
        ))) &&
    Array.isArray(value.tasks) &&
    value.tasks.length > 0 &&
    value.tasks.every(isTask) &&
    Array.isArray(value.findings) &&
    value.findings.every(isFinding) &&
    ['id', 'goal', 'setupCommand', 'verifyCommand', 'branch', 'worktree', 'baseRevision'].every(
      (key) => typeof value[key] === 'string',
    ) &&
    ['paused', 'running', 'completed'].includes(String(value.status)) &&
    typeof value.createdAt === 'number'
  );
}

export class FactoryStore {
  private readonly lock: string;
  private readonly file: string;
  private state: FactoryState;

  constructor(readonly directory: string) {
    fs.mkdirSync(directory, { recursive: true });
    this.lock = path.join(directory, 'owner.lock');
    this.file = path.join(directory, 'state.json');
    this.acquire();
    try {
      this.state = this.load();
      if (this.state.run) {
        const previous = structuredClone(this.state.run);
        this.state.run.status = this.state.run.status === 'completed' ? 'completed' : 'paused';
        for (const task of this.state.run.tasks) {
          if (isBusyPhase(task.phase)) {
            task.phase = 'failed';
            task.error =
              'Interrupted run. Inspect the retained worktree, then retry in a new worktree.';
          }
        }
        recordTransitions(previous, this.state.run);
        this.save(this.state);
      }
    } catch (error) {
      this.close();
      throw error;
    }
  }

  snapshot(): FactoryState {
    return structuredClone(this.state);
  }

  update(change: (state: FactoryState) => void): void {
    const next = this.snapshot();
    change(next);
    if (next.run) recordTransitions(this.state.run, next.run);
    this.save(next);
    this.state = next;
  }

  close(): void {
    fs.unlinkSync(this.lock);
  }

  private acquire(): void {
    if (fs.existsSync(this.lock)) {
      const owner = Number(fs.readFileSync(this.lock, 'utf8'));
      if (!Number.isSafeInteger(owner) || owner <= 0) {
        throw new Error(`Invalid factory lock. Inspect ${this.lock} before recovery.`);
      }
      try {
        process.kill(owner, 0);
      } catch (error) {
        if (!isRecord(error) || error.code !== 'ESRCH') throw error;
        fs.unlinkSync(this.lock);
      }
    }
    try {
      fs.writeFileSync(this.lock, String(process.pid), { flag: 'wx' });
    } catch (error) {
      if (isRecord(error) && error.code === 'EEXIST') {
        throw new Error(
          'This repository factory is already owned by another window. Use that window or close it first.',
        );
      }
      throw error;
    }
  }

  private load(): FactoryState {
    if (!fs.existsSync(this.file)) return { version: 1, run: null };
    const value: unknown = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    if (!isRecord(value) || value.version !== 1)
      throw new Error('Unsupported or corrupt factory state.');
    // Planning and questions are in-process operations; a reload cannot resume them.
    const proposal =
      isRecord(value.proposal) && Array.isArray(value.proposal.tasks)
        ? (value.proposal as unknown as FactoryProposal)
        : null;
    const conversations: FactoryState['conversations'] = {};
    if (value.conversations !== undefined) {
      if (!isRecord(value.conversations)) throw new Error('Invalid factory conversations.');
      for (const [member, entries] of Object.entries(value.conversations)) {
        if (
          !isFactoryMember(member) ||
          !Array.isArray(entries) ||
          !entries.every(isConversationEntry)
        )
          throw new Error('Invalid factory conversation.');
        conversations[member] = entries;
      }
    }
    if (value.run !== null && !isRun(value.run)) {
      throw new Error('Corrupt factory state. Retained files have not been overwritten.');
    }
    if (
      value.run?.audit !== undefined &&
      (!Array.isArray(value.run.audit) ||
        !value.run.audit.every(
          (event) =>
            isRecord(event) && typeof event.at === 'number' && typeof event.action === 'string',
        ))
    ) {
      throw new Error('Invalid factory audit history.');
    }
    return {
      version: 1,
      run: value.run,
      proposal,
      conversations,
      engineerCount: engineerCount(value.run?.engineerCount ?? value.engineerCount),
    };
  }

  private save(state: FactoryState): void {
    const temporary = `${this.file}.${process.pid}.tmp`;
    const fd = fs.openSync(temporary, 'w');
    try {
      fs.writeFileSync(fd, JSON.stringify(state, null, 2));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temporary, this.file);
  }
}
