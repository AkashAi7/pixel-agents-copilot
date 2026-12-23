import type * as vscode from 'vscode';

import type { LiveStatus } from '../shared/liveAgents.js';

export type AgentType = 'claude-cli' | 'copilot-chat' | 'copilot-agent' | 'copilot-cli' | 'custom';

export interface AgentState {
  id: number;
  sessionId: string;
  /** Terminal reference — undefined for extension panel sessions */
  terminalRef?: vscode.Terminal;
  /** Whether this agent was detected from an external source (VS Code extension panel, etc.) */
  isExternal: boolean;
  /** Which agent runtime produced this session's JSONL file */
  agentSource?: 'claude' | 'copilot';
  /** Orchestrator agent type classification */
  agentType?: AgentType;
  projectDir: string;
  jsonlFile: string;
  fileOffset: number;
  lineBuffer: string;
  activeToolIds: Set<string>;
  activeToolStatuses: Map<string, string>;
  activeToolNames: Map<string, string>;
  activeSubagentToolIds: Map<string, Set<string>>; // parentToolId → active sub-tool IDs
  activeSubagentToolNames: Map<string, Map<string, string>>; // parentToolId → (subToolId → toolName)
  backgroundAgentToolIds: Set<string>; // tool IDs for run_in_background Agent calls (stay alive until queue-operation)
  isWaiting: boolean;
  permissionSent: boolean;
  hadToolsInTurn: boolean;
  /** Workspace folder name (only set for multi-root workspaces) */
  folderName?: string;
  /** Timestamp of last JSONL data received (ms since epoch) */
  lastDataAt: number;
  /** Total JSONL lines processed for this agent */
  linesProcessed: number;
  /** Set of record.type values we've already warned about (prevents log spam) */
  seenUnknownRecordTypes: Set<string>;
  /** Whether a hook event has been delivered for this agent (suppresses heuristic timers) */
  hookDelivered: boolean;
  /** Conversation title or terminal name shown on the card */
  label?: string;
  /** Reported by the session itself, when there is no terminal to ask */
  workingDirectory?: string;
  /** Shell command of a custom agent, which has no transcript */
  launchCommand?: string;
  /** Terminal lifecycle, for states the transcript cannot report */
  launchStatus?: LiveStatus;
  /** VS Code reported the agent's own process starting, so its exit will be reported too */
  processSeen?: boolean;
  /** A turn is in progress, even when no tool is running */
  active?: boolean;
}

export interface PersistedAgent {
  id: number;
  sessionId?: string;
  /** Terminal name — empty string for extension panel sessions */
  terminalName: string;
  /** Whether this agent was detected from an external source */
  isExternal?: boolean;
  /** Which agent runtime produced this session's JSONL file */
  agentSource?: 'claude' | 'copilot';
  /** Orchestrator agent type */
  agentType?: AgentType;
  jsonlFile: string;
  projectDir: string;
  /** Workspace folder name (only set for multi-root workspaces) */
  folderName?: string;
  label?: string;
  launchCommand?: string;
}
