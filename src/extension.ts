import * as vscode from 'vscode';

import {
  COMMAND_ADD_AGENT,
  COMMAND_GO_TO_AGENT,
  COMMAND_SHOW_PANEL,
  VIEW_ID,
} from './constants.js';
import { PixelAgentsViewProvider } from './PixelAgentsViewProvider.js';

let providerInstance: PixelAgentsViewProvider | undefined;

export function activate(context: vscode.ExtensionContext) {
  const provider = new PixelAgentsViewProvider(context);
  providerInstance = provider;

  context.subscriptions.push(vscode.window.registerWebviewViewProvider(VIEW_ID, provider));

  context.subscriptions.push(
    vscode.commands.registerCommand(COMMAND_SHOW_PANEL, () => {
      vscode.commands.executeCommand(`${VIEW_ID}.focus`);
    }),
  );
  context.subscriptions.push(
    vscode.commands.registerCommand(COMMAND_ADD_AGENT, () => provider.showAddAgent()),
    vscode.commands.registerCommand(COMMAND_GO_TO_AGENT, () => provider.pickAgent()),
  );
  provider.startMonitoring();
}

export function deactivate() {
  providerInstance?.dispose();
}
