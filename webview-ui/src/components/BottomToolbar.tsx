import type { WorkspaceFolder } from '../hooks/useExtensionMessages.js';
import { Button } from './ui/Button.js';

interface BottomToolbarProps {
  isEditMode: boolean;
  onOpenClaude: () => void;
  onToggleEditMode: () => void;
  isSettingsOpen: boolean;
  onToggleSettings: () => void;
  workspaceFolders: WorkspaceFolder[];
  isSquadOpen?: boolean;
  onToggleSquad?: () => void;
  onOpenTeam?: () => void;
}

export function BottomToolbar({
  isEditMode,
  onOpenClaude,
  onToggleEditMode,
  isSettingsOpen,
  onToggleSettings,
  isSquadOpen,
  onToggleSquad,
  onOpenTeam,
}: BottomToolbarProps) {
  return (
    <div className="absolute bottom-10 left-10 right-10 z-20 flex flex-wrap items-center gap-4 pixel-panel p-4 w-fit max-w-[calc(100%-20px)]">
      {onOpenTeam && (
        <Button
          variant="accent"
          onClick={onOpenTeam}
          title="Back to the team: desks, pipeline, pull requests, decisions"
        >
          Team HQ
        </Button>
      )}
      <Button variant="default" onClick={onOpenClaude}>
        + Agent
      </Button>
      <Button
        variant={isEditMode ? 'active' : 'default'}
        onClick={onToggleEditMode}
        title="Edit office layout"
      >
        Layout
      </Button>
      {onToggleSquad && (
        <Button
          variant={isSquadOpen ? 'active' : 'default'}
          onClick={onToggleSquad}
          title="Squad — named agents, decisions, Ralph issue triage"
        >
          ⚡ Squad
        </Button>
      )}
      <Button
        variant={isSettingsOpen ? 'active' : 'default'}
        onClick={onToggleSettings}
        title="Settings"
      >
        Settings
      </Button>
    </div>
  );
}
