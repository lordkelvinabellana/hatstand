import * as fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { isRecord, assertId } from './profiles.ts';
import { normalizeAccelerator } from './accelerator.ts';
export interface Settings {
  theme: 'system' | 'light' | 'dark';
  minimizeToTray: boolean;
  /** Legacy key retained for compatibility; on macOS this means start at login. */
  startWithWindows: boolean;
  hotkey: string;
  executable: string;
  /** First-run setup was completed or skipped. */
  setupComplete: boolean;
  /** macOS: one pet per profile in the menu bar instead of the Hatstand icon. */
  pets: boolean;
  /** macOS: pets play a sound when an account needs you or finishes. */
  petSounds: boolean;
  /** macOS: pets read a short summary aloud instead of the jingle. */
  petSpeech: boolean;
  /** macOS: pets, memory use and temperature sit beside the notch, where there is one, instead of in the menu bar. */
  petNotch: boolean;
  /** macOS: a native notification when a session needs you or finishes; clicking it opens that session. */
  notifications: boolean;
  /** macOS: a global shortcut records speech and types it where the cursor is. */
  /** macOS: lets an outside agent (Codex) list profiles and sessions and start sessions, over a private socket. */
  operator: boolean;
  /** Sessions idle for an hour are saved to their profile's vault (the vault skill), once. */
  vaultIdle: boolean;
  /** Optional profile sync through the user's own Supabase project (metadata only). */
  syncEnabled: boolean;
  /** The Supabase project URL, e.g. https://abc.supabase.co. */
  syncUrl: string;
  /** The project's publishable (anon) key, which is public by design. Never a service key. */
  syncKey: string;
  syncEmail: string;
  /** Claude Desktop versions the user marked as working here, which silences the untested-version warning. */
  confirmedVersions: string[];
  /** Second brain backup: each vault is copied into a subfolder here after every capture. '' = off. */
  backupFolder: string;
}
export const defaults: Settings = {
  theme: 'system',
  minimizeToTray: true,
  startWithWindows: false,
  hotkey: 'CommandOrControl+Shift+Space',
  executable: '',
  setupComplete: false,
  pets: true,
  petSounds: true,
  petSpeech: true,
  petNotch: false,
  notifications: true,
  operator: false,
  vaultIdle: false,
  syncEnabled: false,
  syncUrl: '',
  syncKey: '',
  syncEmail: '',
  confirmedVersions: [],
  backupFolder: '',
};
/** Secret and service-role keys bypass row-level security; they must never be stored here. */
export function isSecretSupabaseKey(key: string) {
  if (key.startsWith('sb_secret_')) return true;
  try {
    const payload = JSON.parse(Buffer.from(key.split('.')[1] ?? '', 'base64url').toString('utf8'));
    return payload?.role === 'service_role';
  } catch {
    return false;
  }
}
function validSyncUrl(value: string) {
  if (!value) return true;
  try {
    return value.length <= 300 && new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}
/** Missing keys take their defaults so settings files from older versions keep loading. */
export function validateSettings(input: unknown): Settings {
  if (!isRecord(input)) throw new Error('Invalid settings.');
  const value = { ...defaults, ...input };
  if (typeof value.syncKey === 'string' && isSecretSupabaseKey(value.syncKey))
    throw new Error('That is a secret Supabase key. Use the publishable (anon) key instead.');
  if (
    !['system', 'light', 'dark'].includes(String(value.theme)) ||
    typeof value.minimizeToTray !== 'boolean' ||
    typeof value.startWithWindows !== 'boolean' ||
    typeof value.setupComplete !== 'boolean' ||
    typeof value.pets !== 'boolean' ||
    typeof value.petSounds !== 'boolean' ||
    typeof value.petSpeech !== 'boolean' ||
    typeof value.petNotch !== 'boolean' ||
    typeof value.notifications !== 'boolean' ||
    typeof value.operator !== 'boolean' ||
    typeof value.vaultIdle !== 'boolean' ||
    typeof value.syncEnabled !== 'boolean' ||
    typeof value.syncUrl !== 'string' ||
    !validSyncUrl(value.syncUrl) ||
    typeof value.syncKey !== 'string' ||
    value.syncKey.length > 1000 ||
    /\s/.test(value.syncKey) ||
    typeof value.syncEmail !== 'string' ||
    value.syncEmail.length > 320 ||
    (value.syncEmail !== '' && !/^[^\s@]+@[^\s@]+$/.test(value.syncEmail)) ||
    (value.syncEnabled && (!value.syncUrl || !value.syncKey)) ||
    typeof value.executable !== 'string' ||
    value.executable.length > 1000 ||
    (value.executable !== '' && !path.win32.isAbsolute(value.executable)) ||
    !Array.isArray(value.confirmedVersions) ||
    value.confirmedVersions.length > 50 ||
    !value.confirmedVersions.every((v) => typeof v === 'string' && /^[\w.+-]{1,50}$/.test(v)) ||
    typeof value.backupFolder !== 'string' ||
    value.backupFolder.length > 1000 ||
    (value.backupFolder !== '' && !path.isAbsolute(value.backupFolder))
  )
    throw new Error('Invalid settings.');
  return {
    theme: value.theme as Settings['theme'],
    minimizeToTray: value.minimizeToTray,
    startWithWindows: value.startWithWindows,
    hotkey: normalizeAccelerator(value.hotkey),
    executable: value.executable,
    setupComplete: value.setupComplete,
    pets: value.pets,
    petSounds: value.petSounds,
    petSpeech: value.petSpeech,
    petNotch: value.petNotch,
    notifications: value.notifications,
    operator: value.operator,
    vaultIdle: value.vaultIdle,
    syncEnabled: value.syncEnabled,
    syncUrl: value.syncUrl.trim(),
    syncKey: value.syncKey,
    syncEmail: value.syncEmail.trim(),
    confirmedVersions: [...new Set(value.confirmedVersions as string[])],
    backupFolder: value.backupFolder,
  };
}
export async function readSettings(root: string): Promise<Settings> {
  try {
    return validateSettings(JSON.parse(await fs.readFile(path.join(root, 'settings.json'), 'utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { ...defaults };
    throw error;
  }
}
export async function saveSettings(root: string, settings: Settings) {
  await fs.mkdir(root, { recursive: true });
  const file = path.join(root, 'settings.json');
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, JSON.stringify(validateSettings(settings), null, 2), { flag: 'wx' });
    await fs.rename(temporary, file);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}
// Bindings attach existing profile folders (for example, ones created by the
// compatibility probe) without moving or copying credentials. They never
// participate in metadata export or imports.
export async function readBindings(root: string): Promise<Record<string, string>> {
  try {
    const values: unknown = JSON.parse(await fs.readFile(path.join(root, 'bindings.json'), 'utf8'));
    if (!isRecord(values)) throw new Error('Invalid local profile bindings.');
    const bindings: Record<string, string> = {};
    for (const [id, folder] of Object.entries(values)) {
      assertId(id);
      if (typeof folder !== 'string' || !path.isAbsolute(folder)) throw new Error('Invalid profile folder.');
      bindings[id] = folder;
    }
    return bindings;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }
}
