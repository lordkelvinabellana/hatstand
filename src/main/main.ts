import { app, BrowserWindow, dialog, globalShortcut, ipcMain, Menu, nativeTheme } from 'electron';
import type { Tray } from 'electron';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Controller } from '../core/controller.ts';
import { readExisting } from '../core/existing.ts';
import { ensurePlainDirectory } from '../core/launch.ts';
import { dataRoot, legacyDataRoot, migrateLegacyData } from '../core/paths.ts';
import { runClaude } from '../core/claude-run.ts';
import { idleSessions } from '../core/idle.ts';
import { findProfileByArgument, isRecord } from '../core/profiles.ts';
import { readBindings, readSettings } from '../core/settings.ts';
import { ProfileStore } from '../core/store.ts';
import { platformFor } from '../core/platform.ts';
const { closeOwnedProcess, detectInstallation, launchClaude, listClaudeProcesses } = platformFor(
  process.platform,
);
import { createHandlers } from './handlers.ts';
import { applyLoginItem, registerHotkeys, updateJumpList, updateDockMenu } from './integration.ts';
import type { HotkeyResult } from './integration.ts';
import { handleSquirrelEvent } from './squirrel.ts';
import { askLink, findDesktopSession, sessionLink } from '../core/ask.ts';
import { openClaudeUrl } from '../core/macos.ts';
import { brainStatus, vaultFolders, vaultLabel, wireBrains } from './brain.ts';
import { NotesService } from './notes.ts';
import { deepGraphLink } from '../core/inferred.ts';
import { Pets } from './pets.ts';
import { startOperator } from './operator.ts';
import { ProfileSync } from './sync.ts';
import { createTray, type TrayActions, trayMenu, updateTray } from './tray.ts';

const testMode = process.env.HATSTAND_TEST_MODE === '1' && !app.isPackaged;
const localAppData = process.env.LOCALAPPDATA ?? path.join(app.getPath('appData'), '..', 'Local');
const root =
  testMode && process.env.HATSTAND_TEST_ROOT
    ? path.resolve(process.env.HATSTAND_TEST_ROOT)
    : dataRoot(process.platform === 'darwin' ? app.getPath('appData') : localAppData);
app.setPath('userData', path.join(root, 'manager'));
// Tests must never write into the real Documents folder (new vaults go there).
if (testMode && process.env.HATSTAND_TEST_ROOT) app.setPath('documents', path.join(root, 'Documents'));
const html = path.join(__dirname, 'index.html');
const store = new ProfileStore(root);
let window: BrowserWindow | undefined;
let tray: Tray | undefined;
let pets: Pets | undefined;
let quitting = false;
let hotkeys: HotkeyResult = { managerError: '', profileErrors: new Map() };

async function log(action: string, id?: string) {
  const folder = path.join(root, 'logs');
  await fs.mkdir(folder, { recursive: true });
  const file = path.join(folder, 'manager.log');
  try {
    if ((await fs.stat(file)).size > 500_000) await fs.rename(file, `${file}.previous`);
  } catch {}
  // Profile identifiers and actions only: no names, paths, or account labels.
  await fs.appendFile(file, `${JSON.stringify({ time: new Date().toISOString(), action, id })}\n`);
}

const controller = new Controller({
  root,
  store,
  // Tests must never see, focus or close the real Claude of whoever runs them.
  listProcesses: async () =>
    (await listClaudeProcesses()).filter(
      (p) => !testMode || p.arguments?.some((arg) => arg.startsWith('--user-data-dir=')) || !p.arguments,
    ),
  // Tests can simulate a machine without Claude Desktop, as on CI runners.
  detectInstallation: (override) =>
    testMode && process.env.HATSTAND_TEST_NO_CLAUDE === '1'
      ? Promise.resolve(null)
      : detectInstallation(override),
  launchProcess: (installation, desktop, code, existing) =>
    testMode && existing
      ? Promise.reject(new Error('Tests never open the real Claude.'))
      : launchClaude(installation, desktop, code, existing),
  closeProcess: closeOwnedProcess,
  ensureDirectory: ensurePlainDirectory,
  existing:
    process.platform !== 'darwin'
      ? undefined
      : testMode
        ? { desktop: path.join(root, 'existing', 'desktop'), code: path.join(root, 'existing', 'code') }
        : {
            desktop: path.join(app.getPath('appData'), 'Claude'),
            code: path.join(os.homedir(), '.claude'),
          },
  log,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: Date.now,
  changed: () => void syncShell().catch(() => {}),
});

function notify() {
  if (window && !window.isDestroyed()) window.webContents.send('hatstand:changed');
}
function show() {
  if (!window) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
  void controller.refresh().catch(() => {});
}
function reportError(error: unknown) {
  // Errors from shortcuts, tray and command-line launches surface in the manager window.
  notify();
  if (window && !window.isVisible()) show();
  return error;
}
function launchFromShell(id: string) {
  void controller.launch(id).catch(reportError);
}
/** Opens a Claude Code session in its own profile's Claude (macOS); otherwise launches or focuses the profile. */
async function openSession(id: string, session?: string) {
  const installation = controller.installation;
  if (session && installation && process.platform === 'darwin' && controller.owned(id)) {
    try {
      const { desktop, existing } = controller.directories(id);
      if (await openClaudeUrl(installation, desktop, sessionLink(session), existing)) return;
    } catch (error) {
      reportError(error);
      return;
    }
  }
  launchFromShell(id);
}

/**
 * Delivers a `claude://code/…` link to this profile's own Claude, launching it first when it isn't running.
 * Returns false where Hatstand can only launch the profile (Windows, or Claude never came up).
 */
async function openInClaude(id: string, url: string): Promise<boolean> {
  if (testMode) {
    // The UI checks read what would have been opened; tests never drive a real Claude.
    const record = globalThis as { openedInClaude?: unknown[] };
    record.openedInClaude = [...(record.openedInClaude ?? []), { id, url }];
    return true;
  }
  const installation = controller.installation;
  const { desktop, existing } = controller.directories(id);
  if (process.platform !== 'darwin' || !installation || !controller.owned(id)) {
    await controller.launch(id);
    return false;
  }
  if (await openClaudeUrl(installation, desktop, url, existing)) return true;
  await controller.launch(id);
  // shortcut: a fixed wait for Claude to finish starting before the link; a readiness signal would be better.
  for (let i = 0; i < 20; i++) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    if (i >= 2 && (await openClaudeUrl(installation, desktop, url, existing).catch(() => false))) return true;
  }
  return false;
}

const trayActions: TrayActions = {
  show,
  launch: launchFromShell,
  launchStartupGroup: () => void launchStartupGroup().catch(reportError),
  closeAll: () => {
    show();
    void handlers.closeAll(null).catch(reportError);
  },
  quit: () => {
    quitting = true;
    app.quit();
  },
};

let operator: Awaited<ReturnType<typeof startOperator>> | undefined;
/** Starts or stops the operator socket to match the setting (macOS). */
async function syncOperator() {
  if (process.platform !== 'darwin') return;
  if (controller.settings.operator && !operator) {
    const script = path.join(root, 'operator.cjs');
    await fs.copyFile(path.join(__dirname, 'operator.cjs'), script);
    operator = await startOperator(path.join(root, 'operator.sock'), {
      profiles: async () => (await store.load()).profiles,
      running: (id) => !!controller.owned(id),
      sessions: async (id) => (await pets?.liveSessions(id)) ?? [],
      open: openInClaude,
      log,
      vault: async (id) => (await brainStatus(root, controller, id)).folder,
      codexVault: path.join(root, 'codex-vault'),
    });
  } else if (!controller.settings.operator && operator) {
    await operator.close();
    operator = undefined;
  }
}

async function syncShell() {
  const profiles = (await store.load()).profiles;
  await syncOperator().catch(reportError);
  // Pets and notifications share the session tracking; the hook files they read stay in place.
  const tracking = controller.settings.pets || controller.settings.notifications;
  if (process.platform === 'darwin' && tracking && !pets) {
    pets = new Pets(root, controller, (id, session) => void openSession(id, session));
    await pets.start().catch(() => {});
  } else if (pets && !tracking) {
    pets.dispose();
    pets = undefined;
    if (!tray) tray = createTray(show);
  }
  if (pets) {
    await pets.update(profiles, trayMenu(profiles, controller, trayActions));
    // The pets carry the Hatstand menu; the hat comes back when they're off or there are no profiles.
    const shown = controller.settings.pets && pets.count;
    if (shown && tray) {
      tray.destroy();
      tray = undefined;
    } else if (!shown && !tray) tray = createTray(show);
  }
  // After the pets, which also rewrite each profile's settings.json.
  await wireBrains(root, controller, profiles).catch(() => {});
  notes.sync(await vaultFolders(root, controller, profiles).catch(() => []));
  if (tray) updateTray(tray, profiles, controller, trayActions);
  updateDockMenu(profiles, controller, show, launchFromShell);
  notify();
}
async function profilesChanged() {
  const profiles = (await store.load()).profiles;
  hotkeys = registerHotkeys(controller.settings, profiles, show, launchFromShell);
  updateJumpList(profiles);
  await syncShell();
  sync.scheduleSoon();
}
const sync = new ProfileSync(root, store, () => controller.settings, profilesChanged, notify);
async function launchStartupGroup() {
  const ids = (await store.load()).profiles.filter((p) => p.openAtStartup && !p.archived).map((p) => p.id);
  await handlers.launchMany({ ids });
}
async function launchArgument(args: string[]) {
  const value = args.find((arg) => arg.startsWith('--profile='))?.slice('--profile='.length);
  if (!value) return;
  try {
    const profile = findProfileByArgument((await store.load()).profiles, value);
    await controller.launch(profile.id);
  } catch (error) {
    show();
    if (window) void dialog.showMessageBox(window, { type: 'error', message: (error as Error).message });
  }
}

const notes = new NotesService(
  async (id) => {
    const profile = await controller.getProfile(id);
    const status = await brainStatus(root, controller, id);
    if (status.external)
      throw new Error('This profile runs its own capture.py hooks; Hatstand leaves its notes alone.');
    const name = await vaultLabel(root, controller, (await store.load()).profiles, status.folder);
    return { folder: status.folder, name, color: profile.color };
  },
  {
    // Both only ever reach the window's own profile: the session is looked up in its Desktop data, the link goes to its Claude.
    async openSession(id, cliSession) {
      const local = await findDesktopSession(controller.directories(id).desktop, cliSession);
      if (!local) {
        await controller.launch(id);
        return 'missing';
      }
      return (await openInClaude(id, sessionLink(local))) ? 'opened' : 'launched';
    },
    async ask(id, folder, question) {
      return (await openInClaude(id, askLink(question, folder))) ? 'opened' : 'launched';
    },
    async deepGraph(id, folder) {
      const today = new Date().toISOString().slice(0, 10);
      return (await openInClaude(id, deepGraphLink(folder, today))) ? 'opened' : 'launched';
    },
  },
  () => window,
  html,
);

const handlers = createHandlers({
  root,
  store,
  controller,
  window: () => window!,
  hotkeyErrors: () => hotkeys,
  profilesChanged,
  notify,
  sync,
  sessions: async (id) => (await pets?.liveSessions(id)) ?? [],
  openSession: (id, session) => void openSession(id, session),
  sessionDetail: async (id, session) => pets?.detail(id, session),
  removeSession: async (id, session) => {
    await pets?.forget(id, session);
  },
});

// Poll often while the manager is visible; rarely while it only lives in the tray.
/**
 * With the setting on, a session idle for an hour is asked once to run the vault skill, so its context is saved
 * before the user picks it back up. `vaulted.json` remembers the activity time each one was saved at.
 */
let vaulting = false;
async function vaultIdle() {
  if (vaulting || !controller.settings.vaultIdle || !pets) return;
  vaulting = true;
  const file = path.join(root, 'vaulted.json');
  try {
    const vaulted: Record<string, number> = await fs
      .readFile(file, 'utf8')
      .then((text) => JSON.parse(text))
      .catch(() => ({}));
    for (const profile of (await store.load()).profiles.filter((p) => !p.archived)) {
      const live = await pets.liveSessions(profile.id);
      const idle = idleSessions(
        live.map((x) => ({ key: `${profile.id}/${x.id}`, state: x.state, at: x.at })),
        Date.now(),
        vaulted,
      );
      for (const key of idle) {
        const id = key.slice(profile.id.length + 1);
        const cwd = (await pets.detail(profile.id, id))?.cwd || os.homedir();
        // Saved once per stretch of activity: whatever happens, don't ask again for this timestamp.
        vaulted[key] = live.find((x) => x.id === id)?.at ?? Date.now();
        await runClaude({
          prompt:
            'This session has been idle for an hour. Run the vault skill now so what this session did and decided is saved to the second brain. Reply with one line saying what you saved.',
          resume: id,
          cwd,
          configDir: controller.directories(profile.id).code,
        }).catch(reportError);
        // The run itself updates the session, so remember its new activity time too.
        vaulted[key] = (await pets.liveSessions(profile.id)).find((x) => x.id === id)?.at ?? vaulted[key];
        await fs.writeFile(file, JSON.stringify(vaulted), 'utf8');
      }
    }
  } finally {
    vaulting = false;
  }
}

function schedulePolling() {
  const delay = window?.isVisible() ? 8000 : 30_000;
  const timer = setTimeout(() => {
    void controller
      .refresh()
      .catch(() => {})
      .finally(schedulePolling);
  }, delay);
  timer.unref();
}

async function start() {
  if (!testMode && process.platform === 'win32') await migrateLegacyData(legacyDataRoot(localAppData), root);
  await fs.mkdir(root, { recursive: true });
  controller.settings = await readSettings(root);
  controller.bindings = await readBindings(root);
  controller.existingProfile = await readExisting(root);
  const profiles = (await store.load()).profiles;
  nativeTheme.themeSource = controller.settings.theme;
  await controller.detect();
  if (process.platform === 'win32') app.setAppUserModelId('com.squirrel.Hatstand.Hatstand');
  // Re-applying keeps the login item pointed at the current launcher after updates.
  if (controller.settings.startWithWindows) applyLoginItem(true);

  window = new BrowserWindow({
    width: 1120,
    height: 780,
    minWidth: 760,
    minHeight: 580,
    show: false,
    title: 'Hatstand',
    icon: path.join(
      __dirname,
      '..',
      'resources',
      process.platform === 'darwin' ? 'hatstand.png' : 'hatstand.ico',
    ),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1c2320' : '#f7f7f2',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  Menu.setApplicationMenu(
    process.platform === 'darwin'
      ? Menu.buildFromTemplate([
          { role: 'appMenu' },
          { role: 'fileMenu' },
          { role: 'editMenu' },
          { role: 'viewMenu' },
          { role: 'windowMenu' },
        ])
      : null,
  );
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.on('close', (event) => {
    if (!quitting && controller.settings.minimizeToTray) {
      event.preventDefault();
      window?.hide();
    }
  });
  window.on('closed', () => {
    if (!quitting) {
      quitting = true;
      app.quit();
    }
  });
  ipcMain.handle('hatstand:request', async (event, request: unknown) => {
    if (
      !window ||
      event.sender !== window.webContents ||
      event.senderFrame !== window.webContents.mainFrame ||
      event.senderFrame?.url !== pathToFileURL(html).href
    )
      return { ok: false, error: 'Request rejected.' };
    try {
      if (
        !isRecord(request) ||
        typeof request.action !== 'string' ||
        !Object.hasOwn(handlers, request.action)
      )
        throw new Error('Unknown request.');
      return { ok: true, value: await handlers[request.action](request.payload) };
    } catch (error) {
      return { ok: false, error: (error as Error).message || 'The operation failed. Try again.' };
    }
  });
  ipcMain.handle('notes:request', (event, request: unknown) => notes.handle(event, request));
  if (process.platform !== 'darwin' || !controller.settings.pets) tray = createTray(show);
  await window.loadFile(html);
  hotkeys = registerHotkeys(controller.settings, profiles, show, launchFromShell);
  updateJumpList(profiles);
  await controller.refresh();
  await syncShell();
  void sync.start();
  const background =
    process.argv.includes('--background') ||
    (process.platform === 'darwin' && app.getLoginItemSettings().wasOpenedAtLogin);
  if (!background) show();
  if (background && profiles.some((p) => p.openAtStartup && !p.archived))
    void launchStartupGroup().catch(reportError);
  void launchArgument(process.argv);
  schedulePolling();
  setInterval(() => void vaultIdle().catch(reportError), 5 * 60_000);
}

if (!handleSquirrelEvent()) {
  if (!app.requestSingleInstanceLock()) app.quit();
  else {
    app.on('second-instance', (_event, args) => {
      if (args.some((arg) => arg.startsWith('--profile='))) void launchArgument(args);
      else show();
    });
    app.on('activate', () => {
      if (!pets?.openingFromNotice) show();
    });
    app.on('will-quit', () => globalShortcut.unregisterAll());
    app.on('before-quit', () => {
      quitting = true;
      void operator?.close();
    });
    app.whenReady().then(async () => {
      try {
        await start();
      } catch (error) {
        dialog.showErrorBox('Hatstand could not start', (error as Error).message);
        quitting = true;
        app.quit();
      }
    });
  }
}
