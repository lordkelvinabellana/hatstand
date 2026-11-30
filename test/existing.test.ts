import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Controller, defaultTimings } from '../src/core/controller.ts';
import { adoptExisting, readExisting } from '../src/core/existing.ts';
import { launchArguments, launchEnvironment, ownsProcess } from '../src/core/launch.ts';
import type { ProcessObservation } from '../src/core/launch.ts';
import { saveSettings, validateSettings } from '../src/core/settings.ts';
import { ProfileStore } from '../src/core/store.ts';
import { mergeProfiles, toRow } from '../src/core/sync.ts';
import { brainStatus, checkVault, saveBrain, vaultFolders } from '../src/main/brain.ts';

const posix = { skip: process.platform === 'win32' };
const executable = '/Applications/Claude.app/Contents/MacOS/Claude';
const plain: ProcessObservation = {
  pid: 7,
  executable,
  platform: 'darwin',
  createdAt: '1:1',
  commandLine: '',
  arguments: [executable],
};
const read = (file: string) => fs.readFile(file, 'utf8');

/** A machine with a Claude already in use, its files standing in for the user's real ones. */
async function machine(t: { after: (fn: () => Promise<void>) => void }) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'hatstand-existing-'));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const existing = { desktop: path.join(home, 'Claude'), code: path.join(home, '.claude') };
  const root = path.join(home, 'HatstandData');
  await fs.mkdir(existing.desktop);
  await fs.mkdir(existing.code);
  await fs.writeFile(path.join(existing.desktop, 'Cookies'), 'signed in');
  const store = new ProfileStore(root);
  const calls: unknown[][] = [];
  let processes: ProcessObservation[] = [];
  const controller = new Controller(
    {
      root,
      store,
      listProcesses: async () => processes,
      detectInstallation: async () => ({ executable, version: '7', kind: 'macOS' }),
      launchProcess: async (_installation, ...args) => calls.push(['launch', ...args]),
      closeProcess: async (_installation, _desktop, process, _force, flag) => {
        calls.push(['close', process.pid, flag]);
        processes = [];
      },
      ensureDirectory: async (directory) => {
        calls.push(['ensure', directory]);
      },
      log: async () => {},
      sleep: async () => {},
      now: () => 0,
      changed() {},
      existing,
    },
    defaultTimings,
  );
  await controller.detect();
  return {
    home,
    root,
    existing,
    store,
    controller,
    calls,
    run: (list: ProcessObservation[]) => {
      processes = list;
    },
    adopt: () => adoptExisting(root, controller, store, { name: 'Personal' }),
    /** Everything in the user's Claude data folder, to prove it was left alone. */
    data: async () => [
      await fs.readdir(existing.desktop),
      await read(path.join(existing.desktop, 'Cookies')),
    ],
  };
}

test('only the profile that keeps the user’s Claude owns one started from the Dock', () => {
  const other = '/data/profiles/a/desktop';
  const desktop = '/Users/test/Library/Application Support/Claude';
  const started = (dir: string) => ({ ...plain, arguments: [executable, `--user-data-dir=${dir}`] });
  assert.ok(ownsProcess(plain, executable, desktop, true));
  assert.ok(ownsProcess(started(desktop), executable, desktop, true));
  assert.equal(ownsProcess(started(other), executable, desktop, true), false);
  assert.equal(ownsProcess(plain, executable, other), false);
  assert.equal(ownsProcess(plain, executable, desktop), false);
  assert.equal(
    ownsProcess({ ...plain, arguments: [executable, '--type=gpu'] }, executable, desktop, true),
    false,
  );
  assert.equal(ownsProcess(plain, '/Other.app/Contents/MacOS/Claude', desktop, true), false);
});

test('the user’s Claude starts as it does from the Dock: no data folder, no CLAUDE_ variables', () => {
  const args = launchArguments('/x', true);
  assert.equal(args.length, 1);
  assert.match(args[0], /^--hatstand-activation=/);
  const env = launchEnvironment({ HOME: '/h', CLAUDE_CONFIG_DIR: '/other' }, '/x', '/y', true);
  assert.deepEqual(env, { HOME: '/h' });
});

test('adopting, launching, closing and removing never touch the user’s data', posix, async (t) => {
  const m = await machine(t);
  const before = await m.data();
  assert.equal(await m.controller.existingState([]), 'available');
  const profile = await m.adopt();
  const dirs = m.controller.directories(profile.id);
  assert.equal(dirs.base, path.join(m.root, 'profiles', profile.id));
  assert.deepEqual([dirs.desktop, dirs.code, dirs.existing], [m.existing.desktop, m.existing.code, true]);
  assert.equal(await m.controller.existingState((await m.store.load()).profiles), 'adopted');

  await m.controller.launch(profile.id);
  assert.deepEqual(m.calls, [['launch', m.existing.desktop, m.existing.code, true]]);
  m.run([plain]);
  await m.controller.refresh();
  assert.equal(m.controller.status(profile.id).status, 'running');
  await m.controller.close(profile.id);
  assert.deepEqual(m.calls.at(-1), ['close', 7, true]);

  await m.store.remove(profile.id);
  assert.deepEqual(await m.data(), before);
  assert.ok(!m.calls.some(([action]) => action === 'ensure'));
});

test('a separate profile never owns or closes the user’s Claude, and still gets its own folders', async (t) => {
  const m = await machine(t);
  const other = await m.store.create({ name: 'Client' });
  m.run([plain]);
  await m.controller.refresh();
  assert.equal(m.controller.status(other.id).status, 'stopped');
  await m.controller.close(other.id);
  assert.equal(m.calls.length, 0);
  await m.controller.launch(other.id);
  assert.deepEqual(
    m.calls.map(([action]) => action),
    ['ensure', 'ensure', 'launch'],
  );
  assert.equal(m.calls[2][3], false);
});

test('launching fails clearly, and creates nothing, when the user’s Claude has no data', async (t) => {
  const m = await machine(t);
  const profile = await m.adopt();
  await fs.rename(m.existing.desktop, `${m.existing.desktop}-moved`);
  await assert.rejects(m.controller.launch(profile.id), /Open Claude once first/);
  assert.deepEqual(m.calls, []);
  await assert.rejects(fs.stat(m.existing.desktop));
});

test('only one profile can keep it, even when asked twice at once, and a failed save leaves none', async (t) => {
  const m = await machine(t);
  const results = await Promise.allSettled([m.adopt(), m.adopt()]);
  assert.deepEqual(results.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
  assert.equal((await m.store.load()).profiles.length, 1);

  const broken = await machine(t);
  await fs.mkdir(path.join(broken.root, 'existing-claude.json', 'in-the-way'), { recursive: true });
  await assert.rejects(broken.adopt());
  assert.deepEqual((await broken.store.load()).profiles, []);
  assert.equal(broken.controller.existingProfile, '');
});

test('its record survives a settings save, an older version, and damage', async (t) => {
  const m = await machine(t);
  assert.equal(await readExisting(m.root), '');
  const profile = await m.adopt();
  // An older version rewrites settings.json without keys it doesn't know; the record isn't there to lose.
  await saveSettings(m.root, validateSettings({}));
  assert.equal(await readExisting(m.root), profile.id);
  const file = path.join(m.root, 'existing-claude.json');
  for (const text of ['', '{', 'null', '[]', '{"profile":"../x"}', '{"profile":5}']) {
    await fs.writeFile(file, text);
    assert.equal(await readExisting(m.root), '');
  }
});

test('a removed profile gives its Claude back for another one to keep', async (t) => {
  const m = await machine(t);
  const first = await m.adopt();
  await m.store.remove(first.id);
  assert.equal(await m.controller.existingState((await m.store.load()).profiles), 'available');
  const second = await m.adopt();
  assert.equal(m.controller.directories(second.id).existing, true);
  assert.equal(m.controller.directories(first.id).existing, false);
});

test('Close all closes client profiles and never the user’s own Claude', async (t) => {
  const m = await machine(t);
  const own = await m.adopt();
  const client = await m.store.create({ name: 'Client' });
  const { desktop } = m.controller.directories(client.id);
  m.run([plain, { ...plain, pid: 8, arguments: [executable, `--user-data-dir=${desktop}`] }]);
  await m.controller.refresh();
  assert.equal(m.controller.status(own.id).status, 'running');
  await m.controller.closeAll();
  assert.deepEqual(m.calls, [['close', 8, false]]);
});

test('it never has a second brain, even when its saved choice says so', async (t) => {
  const m = await machine(t);
  const profile = await m.adopt();
  await saveBrain(m.root, profile.id, { enabled: true, vault: path.join(m.home, 'vault') });
  assert.equal((await brainStatus(m.root, m.controller, profile.id)).enabled, false);
  assert.deepEqual(await vaultFolders(m.root, m.controller, (await m.store.load()).profiles), []);
});

test('no profile’s vault can be put in the user’s own Claude data, adopted or not', async (t) => {
  const m = await machine(t);
  const client = await m.store.create({ name: 'Client' });
  const refuse = async () => {
    for (const folder of [m.existing.desktop, m.existing.code, path.join(m.existing.code, 'notes')])
      await assert.rejects(
        checkVault(m.root, m.controller, [client], client.id, folder),
        /outside Claude’s own data/,
      );
  };
  await refuse();
  await m.adopt();
  await refuse();
});

test('it never syncs, in either direction', async (t) => {
  const m = await machine(t);
  const own = await m.adopt();
  const client = await m.store.create({ name: 'Client' });
  const { profiles } = await m.store.load();
  const gone = { ...toRow(own, 0), deleted: true, updated_at: '2099-01-01T00:00:00.000Z' };
  const result = mergeProfiles(profiles, { [own.id]: gone.updated_at }, [gone], own.id);
  assert.deepEqual(
    result.profiles.map((p) => p.id),
    [own.id, client.id],
  );
  assert.deepEqual(
    result.push.map((row) => row.id),
    [client.id],
  );
});
