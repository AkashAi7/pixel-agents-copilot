import * as vscode from 'vscode';

import { isRecord } from '../../shared/factory.js';
import { type FactoryService, mcpFlags } from './service.js';

export async function configureWorkerTools(factory: FactoryService): Promise<void> {
  const { run, workerTools } = factory.snapshot();
  if (!run) throw new Error('Create a goal first.');
  const value = await vscode.window.showInputBox({
    title: 'Worker MCP access for this goal',
    prompt: 'Comma-separated Copilot CLI server(tool) names. Clear to revoke for future attempts.',
    placeHolder: 'github-mcp-server(issue_read), docs(search)',
    value: workerTools?.join(', '),
  });
  if (value === undefined) return;
  const tools = value.trim() ? [...new Set(value.split(',').map((item) => item.trim()))] : [];
  mcpFlags(tools);
  if (tools.length) {
    const answer = await vscode.window.showWarningMessage(
      'Allow all engineers on this goal to call these tools without further confirmation?',
      {
        modal: true,
        detail: `${tools.join('\n')}\n\nFor future attempts on "${run.goal}" until reload. Tools can send data or change external systems using your account. Only approve trusted tools.`,
      },
      'Allow tools',
    );
    if (answer !== 'Allow tools') return;
  }
  factory.setWorkerTools(run.id, tools);
}

export async function runTeamTool(factory: FactoryService): Promise<void> {
  const { run } = factory.snapshot();
  if (!run) throw new Error('Create a goal first.');
  const tools = vscode.lm.tools;
  if (!tools.length) throw new Error('No tools available. Start an MCP server in VS Code first.');
  const choice = await vscode.window.showQuickPick(
    tools.map((tool) => ({ label: tool.name, detail: tool.description, tool })),
    { title: 'Run a VS Code tool (including available MCP tools)', matchOnDetail: true },
  );
  if (!choice) return;
  const { name, inputSchema } = choice.tool;
  const raw = await vscode.window.showInputBox({
    title: `JSON input for ${name}`,
    prompt: `Input schema: ${JSON.stringify(inputSchema ?? {})}`,
    value: '{}',
    validateInput(value) {
      try {
        if (isRecord(JSON.parse(value))) return;
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
      return 'Enter a JSON object.';
    },
  });
  if (raw === undefined) return;
  const input: unknown = JSON.parse(raw);
  if (!isRecord(input)) throw new Error('Expected a JSON object.');
  const answer = await vscode.window.showWarningMessage(
    `Run ${name} once?`,
    { modal: true, detail: `This may send data or make changes using your account.\n${raw}` },
    'Run tool',
  );
  if (answer !== 'Run tool') return;
  if (factory.snapshot().run?.id !== run.id) throw new Error('The active goal changed.');
  const result = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Running ${name}`, cancellable: true },
    (_, token) => vscode.lm.invokeTool(name, { input, toolInvocationToken: undefined }, token),
  );
  const text = result.content
    .filter(
      (part): part is vscode.LanguageModelTextPart => part instanceof vscode.LanguageModelTextPart,
    )
    .map((part) => part.value)
    .join('\n')
    .trim();
  if (!text) {
    void vscode.window.showInformationMessage(`${name} returned no text to share.`);
    return;
  }
  await vscode.window.showTextDocument(
    await vscode.workspace.openTextDocument({ content: text, language: 'plaintext' }),
  );
  const prefix = `[${name}] `;
  const limit = 2000 - prefix.length;
  const note = await vscode.window.showInputBox({
    title: `Share with the team: ${run.goal}`,
    prompt:
      'Review or summarize before saving to team history and sending to Copilot. Esc keeps it private.',
    value: text.length <= limit ? text.replace(/\s+/g, ' ') : '',
    placeHolder: `Enter a summary (up to ${limit} characters)`,
    validateInput: (value) =>
      value.trim() && value.length <= limit ? undefined : `Enter 1-${limit} characters.`,
  });
  if (note === undefined) return;
  if (factory.snapshot().run?.id !== run.id) throw new Error('The active goal changed.');
  factory.addNote(prefix + note.trim());
}
