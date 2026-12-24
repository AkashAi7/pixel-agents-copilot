import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

import type { FactoryMessage } from '../../shared/factory.js';
import {
  engineerCount,
  isFactoryMember,
  isRecord,
  parseFactoryDraft,
  WORKSTREAMS,
  workstreamUrl,
} from '../../shared/factory.js';
import { FactoryService } from './service.js';
import { configureWorkerTools, runTeamTool } from './tools.js';

async function approveRecording(script: string): Promise<boolean> {
  await vscode.window.showTextDocument(vscode.Uri.file(script), { preview: false });
  const answer = await vscode.window.showWarningMessage(
    `Review ${script} before running it. This agent-written script will run as you and may capture browser content. Only approve trusted local demos with synthetic data.`,
    'Run node factory-demo.cjs',
    'Decline',
  );
  return answer === 'Run node factory-demo.cjs';
}

async function openResultFiles(factory: FactoryService, taskId?: string): Promise<void> {
  const files = await factory.resultFiles(taskId);
  for (const file of files) {
    await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: false });
  }
  const noun = files.length === 1 ? 'file' : 'files';
  void vscode.window.showInformationMessage(
    `Opened ${files.length} factory result ${noun} in VS Code.`,
  );
}

async function confirmStart(factory: FactoryService): Promise<boolean> {
  const run = factory.snapshot().run;
  if (!run) throw new Error('Create a goal first.');
  const answer = await vscode.window.showWarningMessage(
    `Start the team? Concurrent Copilot engineers: up to ${engineerCount(run.engineerCount)}. Each uses your account and a separate local worktree. Worktrees are not a security sandbox.`,
    {
      modal: true,
      detail: `Setup: ${run.setupCommand || '(none)'}\nChecks: ${run.verifyCommand}\n${run.agensh ? 'Agensh: allow workers to read and post shared notes via a local Python MCP server for this goal.\n' : ''}These commands execute locally. Your current branch is never changed and nothing is pushed.`,
    },
    'Start team',
  );
  if (answer !== 'Start team') return false;
  if (factory.snapshot().run?.id !== run.id) throw new Error('The active goal changed.');
  return true;
}

export class FactoryController {
  private service: Promise<FactoryService> | undefined;

  constructor(
    private readonly workspace: vscode.Memento,
    private readonly send: (message: FactoryMessage) => void,
  ) {}

  private post(message: FactoryMessage): void {
    const linkedWorkstreams = WORKSTREAMS.filter((name) =>
      this.workspace.get(`factory.link.${name}`),
    );
    this.send({ ...message, state: { ...message.state, linkedWorkstreams } });
  }

  private async workstream(name: unknown, edit: boolean): Promise<void> {
    const provider = WORKSTREAMS.find((item) => item === name);
    if (!provider) throw new Error('Select a supported workstream.');
    const key = `factory.link.${provider}`;
    const saved = this.workspace.get<string>(key);
    if (!edit) {
      if (!saved) throw new Error(`Link ${provider} first.`);
      if (!(await vscode.env.openExternal(vscode.Uri.parse(workstreamUrl(provider, saved))))) {
        throw new Error(`Could not open ${provider}.`);
      }
      return;
    }
    const value = await vscode.window.showInputBox({
      title: `${provider} · Workspace shortcut`,
      prompt:
        'Paste a board or ticket URL without tokens. Clear to unlink. Links do not sync data.',
      placeHolder: {
        Jira: 'https://team.atlassian.net/browse/APP-42',
        'GitHub Projects': 'https://github.com/orgs/team/projects/1',
        'Azure DevOps': 'https://dev.azure.com/team/project/_boards',
      }[provider],
      value: saved,
      validateInput(input) {
        if (!input.trim()) return;
        try {
          workstreamUrl(provider, input.trim());
        } catch (error) {
          return error instanceof Error ? error.message : String(error);
        }
      },
    });
    if (value !== undefined)
      await this.workspace.update(
        key,
        value.trim() ? workstreamUrl(provider, value.trim()) : undefined,
      );
  }

  async handle(message: unknown): Promise<boolean> {
    if (!isRecord(message) || message.type !== 'factoryCommand') return false;
    let factory: FactoryService | undefined;
    try {
      if (message.action === 'openFolder')
        await vscode.commands.executeCommand('workbench.action.files.openFolder');
      if (message.action === 'manageTrust')
        await vscode.commands.executeCommand('workbench.trust.manage');
      const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      if (!root || !vscode.workspace.isTrusted) {
        this.post({
          type: 'factoryState',
          state: { version: 1, run: null },
          unavailable: !root
            ? {
                reason: 'Open a Git repository to chat with the team or plan a goal.',
                recovery: 'workspace',
              }
            : { reason: 'Team chat and delivery require a trusted workspace.', recovery: 'trust' },
        });
        return true;
      }
      this.service ??= FactoryService.open(
        root,
        (state, error) => this.post({ type: 'factoryState', state, error }),
        undefined,
        undefined,
        approveRecording,
      ).catch((error: unknown) => {
        this.service = undefined;
        throw error;
      });
      factory = await this.service;
      switch (message.action) {
        case 'editWorkstream':
        case 'openWorkstream':
          await this.workstream(message.provider, message.action === 'editWorkstream');
          break;
        case 'openFolder':
        case 'manageTrust':
        case 'state':
          break;
        case 'teamSize':
          factory.setEngineerCount(message.count);
          break;
        case 'audit': {
          const { run, directories } = factory.snapshot();
          if (!run) throw new Error('Create a goal first.');
          const document = await vscode.workspace.openTextDocument({
            language: 'json',
            content: JSON.stringify({ directories, run }, null, 2),
          });
          await vscode.window.showTextDocument(document, { preview: false });
          break;
        }
        case 'handoff': {
          const { run, directories } = factory.snapshot();
          if (!run?.sourceBranch || !run.deliveryRevision || run.status !== 'completed')
            throw new Error('No completed delivery.');
          const answer = await vscode.window.showWarningMessage(
            `Fast-forward ${run.sourceBranch} to the verified delivery?`,
            {
              modal: true,
              detail: `This updates files in ${directories?.repository} from ${run.baseRevision} to ${run.deliveryRevision}. Review the changes first. No push will be made.`,
            },
            'Update local branch',
          );
          if (answer === 'Update local branch') await factory.handoff(run.id);
          break;
        }
        case 'openDelivery': {
          const folder = await factory.verifiedDelivery();
          await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(folder), true);
          break;
        }
        case 'create': {
          const draft = parseFactoryDraft(message.draft);
          await factory.create(draft);
          if (message.start === true && (await confirmStart(factory))) factory.start();
          break;
        }
        case 'start':
          if (await confirmStart(factory)) factory.start();
          break;
        case 'autoMerge':
          factory.setAutoMerge(message.enabled === true);
          break;
        case 'diff': {
          if (typeof message.taskId !== 'string') throw new Error('Select a task.');
          const file = await factory.diff(message.taskId);
          await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: true });
          break;
        }
        case 'previewDemo': {
          const task = factory.snapshot().run?.tasks.find((item) => item.id === message.taskId);
          if (task?.role !== 'Demo producer' || !['review', 'done'].includes(task.phase))
            throw new Error('No demo available for review.');
          const video = (await factory.resultFiles(task.id)).find(
            (file) => path.basename(file) === 'demo.webm',
          );
          if (!video) throw new Error('The recording is missing.');
          await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(video));
          break;
        }
        case 'openResult':
          await openResultFiles(
            factory,
            typeof message.taskId === 'string' ? message.taskId : undefined,
          );
          break;
        case 'pause':
          factory.pause();
          break;
        case 'stop':
          factory.stop();
          break;
        case 'archive': {
          const answer = await vscode.window.showWarningMessage(
            'Archive this goal and clear the board? All worktrees, branches, evidence, and logs will be retained.',
            { modal: true },
            'Archive goal',
          );
          if (answer === 'Archive goal') factory.archive();
          break;
        }
        case 'retry':
          if (typeof message.taskId !== 'string') throw new Error('Select a task.');
          factory.retry(message.taskId);
          break;
        case 'requestChanges':
          if (typeof message.taskId !== 'string' || typeof message.text !== 'string')
            throw new Error('Select a ticket and describe the change.');
          factory.requestChanges(message.taskId, message.text);
          break;
        case 'integrate':
          if (typeof message.taskId !== 'string') throw new Error('Select a verified task.');
          // Merging only touches the factory's integration branch; the button is the approval.
          await factory.integrate(message.taskId);
          if (factory.snapshot().run?.status === 'completed') {
            const answer = await vscode.window.showInformationMessage(
              'The factory finished and the verified result is ready.',
              'Open results',
            );
            if (answer === 'Open results') await openResultFiles(factory);
          }
          break;
        case 'runTool':
          await runTeamTool(factory);
          break;
        case 'workerTools':
          await configureWorkerTools(factory);
          break;
        case 'note':
          if (typeof message.text !== 'string') throw new Error('Enter a finding.');
          factory.addNote(message.text);
          break;
        case 'plan': {
          const answer = await vscode.window.showInformationMessage(
            'Ask Copilot to plan this goal?',
            {
              modal: true,
              detail:
                'A read-only Copilot CLI session inspects this repository (file edits, shell, and web access denied) and proposes tasks, dependencies, and decisions for your review. This uses your Copilot account.',
            },
            'Plan with Copilot',
          );
          if (answer === 'Plan with Copilot') await factory.plan(message.draft);
          break;
        }
        case 'cancelPlan':
          factory.cancelPlan();
          break;
        case 'discardProposal':
          factory.discardProposal();
          break;
        case 'ask':
          if (typeof message.taskId !== 'string' || typeof message.text !== 'string')
            throw new Error('Select an agent and enter a question.');
          await factory.ask(message.taskId, message.text);
          break;
        case 'askMember':
          if (!isFactoryMember(message.member) || typeof message.text !== 'string')
            throw new Error('Select a team member and enter a question.');
          await factory.askMember(message.member, message.text);
          break;
        case 'steer': {
          if (typeof message.taskId !== 'string' || typeof message.text !== 'string')
            throw new Error('Select an agent and enter guidance.');
          let restart = message.restart === true;
          if (restart) {
            const answer = await vscode.window.showWarningMessage(
              'Cancel the active attempt and restart it with your guidance?',
              {
                modal: true,
                detail: 'The current attempt’s worktree is retained for inspection.',
              },
              'Restart with guidance',
            );
            if (answer !== 'Restart with guidance') restart = false;
          }
          await factory.steer(message.taskId, message.text, restart);
          break;
        }
        case 'decide':
          factory.addDecision(
            message.decision,
            typeof message.taskId === 'string' ? message.taskId : undefined,
          );
          break;
        case 'log': {
          const task = factory.snapshot().run?.tasks.find((entry) => entry.id === message.taskId);
          const log = message.integration ? task?.integrationEvidence?.log : task?.evidence?.log;
          if (!log) throw new Error('No check log is available for this task yet.');
          await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(log), {
            preview: true,
          });
          break;
        }
        case 'worktree': {
          const { run, directories } = factory.snapshot();
          const folder =
            message.location === 'storage'
              ? directories?.storage
              : message.taskId
                ? run?.tasks.find((entry) => entry.id === message.taskId)?.worktree
                : run?.worktree;
          if (!folder || !fs.existsSync(folder))
            throw new Error('This folder has not been created yet.');
          await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(folder));
          break;
        }
        default:
          throw new Error('Unknown factory command.');
      }
      this.post({ type: 'factoryState', state: factory.snapshot() });
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      console.error('[Pixel Factory]', error);
      this.post(
        factory
          ? { type: 'factoryState', state: factory.snapshot(), error: text }
          : {
              type: 'factoryState',
              state: { version: 1, run: null },
              unavailable: { reason: text, recovery: 'workspace' },
            },
      );
    }
    return true;
  }

  dispose(): void {
    void this.service
      ?.then((service) => service.dispose())
      .catch((error: unknown) => {
        console.error('[Pixel Factory] Shutdown failed:', error);
      });
  }
}
