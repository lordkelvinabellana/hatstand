import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as fs from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { launchArguments, launchEnvironment, ownsProcess } from './launch.ts';
import type { ProcessObservation } from './launch.ts';
import { type NotchArea, parseNotch, parseTemperature } from './notch.ts';
import type { Installation } from './platform.ts';

const execute = promisify(execFile);
export function bundleFromOverride(override: string): string {
  if (!path.posix.isAbsolute(override)) throw new Error('Choose the installed Claude.app bundle.');
  const suffix = '/Contents/MacOS/Claude';
  const bundle = override.endsWith(suffix) ? override.slice(0, -suffix.length) : override;
  if (!bundle.endsWith('.app')) throw new Error('Choose the installed Claude.app bundle.');
  return bundle;
}
async function inspectBundle(bundle: string): Promise<Installation> {
  const plist = path.join(bundle, 'Contents', 'Info.plist');
  const read = async (key: string) =>
    (
      await execute('/usr/libexec/PlistBuddy', ['-c', `Print :${key}`, plist], { timeout: 5000 })
    ).stdout.trim();
  if (
    (await read('CFBundleIdentifier')) !== 'com.anthropic.claudefordesktop' ||
    (await read('CFBundleExecutable')) !== 'Claude'
  )
    throw new Error('Choose the official Claude Desktop app.');
  const executable = await fs.realpath(path.join(bundle, 'Contents', 'MacOS', 'Claude'));
  await fs.access(executable, fs.constants.X_OK);
  return { executable, version: await read('CFBundleShortVersionString'), kind: 'macOS' };
}
export async function detectInstallation(override = ''): Promise<Installation | null> {
  if (override) {
    try {
      return await inspectBundle(bundleFromOverride(override));
    } catch {
      throw new Error(
        'Claude.app was not found or is not a valid Claude Desktop installation. Choose it again in Settings.',
      );
    }
  }
  for (const bundle of ['/Applications/Claude.app', path.join(homedir(), 'Applications', 'Claude.app')]) {
    try {
      return await inspectBundle(bundle);
    } catch {}
  }
  const result = await execute(
    '/usr/bin/mdfind',
    ["kMDItemCFBundleIdentifier == 'com.anthropic.claudefordesktop'"],
    { timeout: 5000 },
  );
  for (const bundle of result.stdout.trim().split('\n').filter(Boolean)) {
    try {
      return await inspectBundle(bundle);
    } catch {}
  }
  return null;
}
function binPath(name: string) {
  const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  // Packaged helpers sit outside app.asar, where macOS can execute and sign them.
  return resources && !resources.endsWith('/Electron.app/Contents/Resources')
    ? path.join(resources, name)
    : path.resolve(typeof __dirname === 'string' ? __dirname : 'dist', '..', 'resources', 'bin', name);
}
const helperPath = () => binPath('hatstand-macos');
/** Hatstand Alerts, the windowless app that posts Hatstand's notifications. */
export const alertsPath = () => binPath('Hatstand Alerts.app/Contents/MacOS/HatstandAlerts');
async function helper(
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; timeout?: number } = {},
) {
  try {
    return (await execute(helperPath(), args, { timeout: 10_000, ...options, maxBuffer: 4_000_000 })).stdout;
  } catch (error) {
    const failure = error as Error & { stderr?: string };
    throw new Error(
      failure.stderr?.trim() || 'Could not inspect Claude processes. Rebuild or reinstall Hatstand.',
    );
  }
}
/** How the helper is told which Claude to recheck; the prefix also accepts one started without a data folder. */
const target = (desktop: string, existing: boolean) => (existing ? `existing:${desktop}` : desktop);
/** Where the notch is now; null without one (another Mac, or the lid is closed). */
export async function findNotch(): Promise<NotchArea | null> {
  return parseNotch(await helper(['notch']).catch(() => ''));
}
/** The chip's temperature in Celsius; null where it can't be read (Intel). */
export async function readTemperature(): Promise<number | null> {
  return parseTemperature(await helper(['temperature']).catch(() => ''));
}
export async function listClaudeProcesses(): Promise<ProcessObservation[]> {
  return JSON.parse(await helper(['list'])) as ProcessObservation[];
}
export async function launchClaude(
  installation: Installation,
  desktop: string,
  code: string,
  existing = false,
): Promise<number> {
  const running = (await listClaudeProcesses()).find((p) =>
    ownsProcess(p, installation.executable, desktop, existing),
  );
  if (running) {
    await helper([
      'focus',
      String(running.pid),
      running.createdAt,
      installation.executable,
      target(desktop, existing),
    ]);
    return running.pid;
  }
  // The helper starts Claude as its own responsible process, so it keeps its own privacy grants.
  const pid = Number(
    await helper(['launch', installation.executable, ...launchArguments(desktop, existing)], {
      cwd: path.dirname(installation.executable),
      env: launchEnvironment(process.env, desktop, code, existing),
      // macOS may verify a freshly updated Claude before it starts.
      timeout: 30_000,
    }),
  );
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Could not start Claude.');
  return pid;
}
/** Delivers a `claude://code/…` link to the profile's own running Claude; false when it isn't running. */
export async function openClaudeUrl(
  installation: Installation,
  desktop: string,
  url: string,
  existing = false,
): Promise<boolean> {
  const running = (await listClaudeProcesses()).find((p) =>
    ownsProcess(p, installation.executable, desktop, existing),
  );
  if (!running) return false;
  await helper([
    'open-url',
    String(running.pid),
    running.createdAt,
    installation.executable,
    target(desktop, existing),
    url,
  ]);
  return true;
}
export async function closeOwnedProcess(
  installation: Installation,
  desktop: string,
  expected: ProcessObservation,
  force: boolean,
  existing = false,
): Promise<void> {
  if (!ownsProcess(expected, installation.executable, desktop, existing))
    throw new Error('The process changed. Refresh and try again.');
  // The native helper rechecks PID, microsecond start time, executable and exact profile argument.
  await helper([
    force ? 'force-close' : 'close',
    String(expected.pid),
    expected.createdAt,
    installation.executable,
    target(desktop, existing),
  ]);
}
