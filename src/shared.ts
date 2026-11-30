import type { ProfileStatus } from './core/controller.ts';
import type { Profile } from './core/profiles.ts';
import type { Settings } from './core/settings.ts';
import type { Installation } from './core/platform.ts';
import type { ReleaseInfo } from './core/project.ts';
import type { StorageFolder } from './core/storage.ts';
import type { SyncStatus } from './main/sync.ts';
import type { BrainStatus } from './main/brain.ts';
import type { SessionState, SessionSummary } from './core/pets.ts';
export type { ProfileStatus };

export interface ProfileView extends Profile {
  /** Keeps the Claude the user already had, which Hatstand never changes. */
  existing: boolean;
  status: ProfileStatus;
  message?: string;
  directory: string;
  /** Attached existing folder: Hatstand never removes its data. */
  bound: boolean;
  hotkeyError?: string;
  /** Second brain: this profile's notes vault; `sharedWith` lists the other profiles writing to it. */
  brain: BrainStatus & { sharedWith: string[] };
}
export interface Snapshot {
  platform: 'darwin' | 'win32';
  profiles: ProfileView[];
  settings: Settings;
  /** The Claude the user already had: can be kept as a profile, already is one, or there is none to keep. */
  existingClaude: 'none' | 'available' | 'adopted';
  installation: Installation | null;
  installationTested: boolean;
  /** The user marked the installed Claude version as working with Hatstand. */
  installationConfirmed: boolean;
  installationError?: string;
  processError?: string;
  hotkeyError?: string;
  version: string;
  /** The commit this build came from (dist/build.json), '' when unknown. */
  build: string;
  packaged: boolean;
  dataFolder: string;
  sync: SyncStatus;
}
/** What importing a notes file would do, before anything is written. */
export interface NotesPreview {
  token: string;
  vaultName: string;
  device: string;
  exportedAt: string;
  /** The file comes from a different vault than this one. */
  differentVault: boolean;
  counts: Record<string, number>;
  items: { path: string; action: string }[];
  rejected: { path: string; reason: string }[];
}
export interface UpdateCheck {
  current: string;
  latest: ReleaseInfo | null;
  newer: boolean;
}
export type { ReleaseInfo, StorageFolder };
export interface Api {
  request(action: string, payload?: unknown): Promise<unknown>;
  onChange(callback: () => void): () => void;
}
/** A running Claude Code session, as the profile's menu-bar pet shows it. */
export interface SessionView {
  id: string;
  state: SessionState['state'];
  at: number;
  /** The desktop app's id for the session (local_…), used to open it. */
  host?: string;
  summary?: SessionSummary;
}
