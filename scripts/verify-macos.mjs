// Exercise the real native process adapter with disposable synthetic executables.
// Does not start Claude or inspect its account data.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { closeOwnedProcess, listClaudeProcesses, launchClaude } from '../src/core/macos.ts';
import { ownsProcess } from '../src/core/launch.ts';

if (process.platform !== 'darwin') throw new Error('Run this native check on macOS.');
const execute = promisify(execFile);
const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hatstand-native-')));
const executable = path.join(root, 'Fixture.app', 'Contents', 'MacOS', 'Claude');
const installation = { executable, kind: 'macOS', version: 'synthetic' };
const children = [];
// Must never reach a client's Claude.
process.env.ANTHROPIC_HATSTAND_TEST = 'leak';
// Up to 10 s: freshly launched fixture apps can take several seconds on CI's Intel runners.
async function waitFor(check) {
  for (let i = 0; i < 200; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('Timed out waiting for fixture process');
}
try {
  await fs.mkdir(path.dirname(executable), { recursive: true });
  await fs.writeFile(
    path.join(root, 'fixture.c'),
    '#include <unistd.h>\nint main(void) { for (;;) pause(); }\n',
  );
  await execute('xcrun', ['clang', path.join(root, 'fixture.c'), '-o', executable]);
  const first = path.join(root, 'Client A with spaces');
  const second = path.join(root, 'Client B with spaces');
  const a = await launchClaude(installation, first, path.join(root, 'code-a'));
  children.push(a);
  const b = await launchClaude(installation, second, path.join(root, 'code-b'));
  children.push(b);
  let observations;
  await waitFor(async () => {
    observations = (await listClaudeProcesses()).filter((p) => children.includes(p.pid));
    return observations.length === 2;
  });
  const observed = observations.find((p) => p.pid === a);
  assert.ok(observed.arguments.includes(`--user-data-dir=${first}`));
  // Claude must be its own responsible process, or macOS checks Hatstand's privacy grants instead.
  const responsible = path.join(root, 'responsible');
  await fs.writeFile(
    `${responsible}.c`,
    '#include <stdio.h>\n#include <stdlib.h>\n#include <unistd.h>\nextern pid_t responsibility_get_pid_responsible_for_pid(pid_t);\nint main(int c, char **v) { printf("%d", responsibility_get_pid_responsible_for_pid(atoi(v[1]))); }\n',
  );
  await execute('xcrun', ['clang', `${responsible}.c`, '-o', responsible]);
  for (const pid of [a, b])
    assert.equal(
      Number((await execute(responsible, [String(pid)])).stdout),
      pid,
      'Claude must be self-responsible',
    );
  for (const [install, desktop, expected] of [
    [installation, first, { ...observed, createdAt: '0:0' }],
    [installation, first + '-lookalike', observed],
    [{ ...installation, executable: executable + '-other' }, first, observed],
  ]) {
    await assert.rejects(closeOwnedProcess(install, desktop, expected, true), /process changed/);
    assert.doesNotThrow(() => process.kill(a, 0));
  }
  await closeOwnedProcess(installation, first, observed, false);
  await waitFor(async () => !(await listClaudeProcesses()).some((p) => p.pid === a));
  assert.doesNotThrow(() => process.kill(b, 0), 'closing A must leave B alive');
  const remaining = (await listClaudeProcesses()).find((p) => p.pid === b);
  await closeOwnedProcess(installation, second, remaining, true);
  await waitFor(async () => !(await listClaudeProcesses()).some((p) => p.pid === b));
  // The Claude the user already had: started without a data folder, and out of reach of every other profile.
  const own = path.join(root, 'Claude');
  const plain = await launchClaude(installation, own, path.join(root, '.claude'), true);
  children.push(plain);
  const c = await launchClaude(installation, first, path.join(root, 'code-a'));
  children.push(c);
  await waitFor(async () => {
    observations = (await listClaudeProcesses()).filter((p) => [plain, c].includes(p.pid));
    return observations.length === 2;
  });
  const dock = observations.find((p) => p.pid === plain);
  const client = observations.find((p) => p.pid === c);
  assert.ok(!dock.arguments.some((arg) => arg.startsWith('--user-data-dir=')));
  assert.ok(ownsProcess(dock, executable, own, true) && !ownsProcess(dock, executable, first));
  assert.ok(!ownsProcess(client, executable, own, true));
  // Even with the JavaScript check skipped, the native helper refuses to let one reach the other.
  const helper = path.resolve('resources/bin/hatstand-macos');
  for (const [target, directory] of [
    [dock, first],
    [dock, own],
    [client, `existing:${own}`],
  ])
    await assert.rejects(
      execute(helper, ['force-close', String(target.pid), target.createdAt, executable, directory]),
      /process changed/,
    );
  for (const pid of [plain, c]) assert.doesNotThrow(() => process.kill(pid, 0));
  await closeOwnedProcess(installation, own, dock, false, true);
  await waitFor(async () => !(await listClaudeProcesses()).some((p) => p.pid === plain));
  assert.doesNotThrow(() => process.kill(c, 0), 'closing the user’s Claude must leave the profile alive');
  await closeOwnedProcess(installation, first, client, true);
  await waitFor(async () => !(await listClaudeProcesses()).some((p) => p.pid === c));
  console.log(
    'Existing Claude checks passed: starts without a data folder, closes alone, and no profile can reach it.',
  );
  console.log(
    'Native checks passed: exact argv with spaces, simultaneous profiles, stale PID identity rejection, wrong-path rejection, graceful close, force close, and sibling isolation.',
  );
  // Closed/hidden windows need a reopen event, not process activation alone.
  // Reuse the fixture path after both original synthetic processes have exited.
  // macOS won't open an app built for a newer system than this one.
  const target = `${process.arch === 'x64' ? 'x86_64' : 'arm64'}-apple-macos13.0`;
  await execute('xcrun', ['swiftc', '-target', target, 'test/fixtures/macos-focus.swift', '-o', executable]);
  // With an Info.plist macOS can open it as an app, as it does the real Claude; without one it is spawned.
  await fs.writeFile(
    path.join(root, 'Fixture.app', 'Contents', 'Info.plist'),
    '<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>io.hatstand.focus-fixture</string><key>CFBundleExecutable</key><string>Claude</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>',
  );
  await fs.mkdir(first, { recursive: true });
  await fs.mkdir(second, { recursive: true });
  const focusA = await launchClaude(installation, first, path.join(root, 'code-a'));
  children.push(focusA);
  const focusB = await launchClaude(installation, second, path.join(root, 'code-b'));
  children.push(focusB);
  const state = async (folder) => {
    try {
      return JSON.parse(await fs.readFile(path.join(folder, 'status.json'), 'utf8'));
    } catch {
      return null;
    }
  };
  await waitFor(async () => (await state(first)) && (await state(second)));
  // Opening B put it in front, as from the Dock; start the focus checks with A in front.
  await launchClaude(installation, first, path.join(root, 'code-a'));
  await waitFor(async () => (await state(first)).active && !(await state(second)).active);
  const otherBefore = await state(second);
  let { reopens } = await state(first);
  const resourceGroup = path.join(root, 'group');
  await fs.writeFile(
    `${resourceGroup}.c`,
    '#include <stdio.h>\n#include <stdlib.h>\n#include <stdint.h>\nint proc_pidinfo(int, int, uint64_t, void *, int);\nint main(int c, char **v) { uint64_t g[5] = {0}; if (proc_pidinfo(atoi(v[1]), 20, 0, g, sizeof g) <= 0) return 1; printf("%llu", g[0]); }\n',
  );
  await execute('xcrun', ['clang', `${resourceGroup}.c`, '-o', resourceGroup]);
  const groupOf = async (pid) => (await execute(resourceGroup, [String(pid)])).stdout;
  const groups = [await groupOf(process.pid), await groupOf(focusA), await groupOf(focusB)];
  assert.equal(new Set(groups).size, 3, 'macOS must count each Claude apart from Hatstand');
  for (const pid of [focusA, focusB])
    assert.equal(Number((await execute(responsible, [String(pid)])).stdout), pid);
  for (const [folder, code] of [
    [first, 'code-a'],
    [second, 'code-b'],
  ]) {
    const environment = (await state(folder)).environment;
    assert.equal(environment.CLAUDE_USER_DATA_DIR, folder);
    assert.equal(environment.CLAUDE_CONFIG_DIR, path.join(root, code));
    assert.equal(environment.ANTHROPIC_HATSTAND_TEST, undefined);
  }
  console.log('Opened as apps: own resource group, own privacy identity and the profile’s own environment.');
  for (const mode of ['closed', 'hidden', 'closed']) {
    console.log('Checking focus from', mode);
    await fs.writeFile(path.join(first, 'command'), mode);
    await waitFor(async () => {
      const s = await state(first);
      return s.command === mode && (mode === 'closed' ? !s.visible : s.hidden);
    }).catch(async (error) => {
      console.log('Fixture state:', await state(first));
      throw error;
    });
    const pid = await launchClaude(installation, first, path.join(root, 'code-a'));
    assert.equal(pid, focusA, 'Focus must reuse the existing PID');
    reopens++;
    await waitFor(async () => {
      const s = await state(first);
      return s.visible && !s.minimized && !s.hidden && s.active && s.reopens === reopens;
    });
    assert.deepEqual(await state(second), otherBefore, 'Focus must not reopen another profile');
    assert.equal((await listClaudeProcesses()).filter((p) => p.executable === executable).length, 2);
  }
  console.log(
    'Focus regression passed: closed and hidden windows reopen in front, with the same PID and no effect on the other profile.',
  );
} finally {
  for (const pid of children) {
    // Revalidate executable identity before cleanup in case the fixture already exited.
    const current = (await listClaudeProcesses()).find((p) => p.pid === pid && p.executable === executable);
    if (current) process.kill(pid, 'SIGKILL');
  }
  await fs.rm(root, { recursive: true, force: true });
}
