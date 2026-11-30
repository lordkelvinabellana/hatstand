import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  drawPet,
  encodePng,
  frameDelay,
  hookScript,
  isStale,
  modelName,
  parseSession,
  petBadge,
  petMood,
  petSound,
  settledState,
  summarizeTranscript,
  withoutPetHooks,
  withPetHooks,
} from '../src/core/pets.ts';
import { panelHtml } from '../src/main/panel.ts';
import { validateInput, validateState } from '../src/core/profiles.ts';

test('pet mood: asking beats working beats done, and stale sessions age out', () => {
  const now = 10 * 60 * 60_000;
  assert.equal(petMood(false, [], now), 'sleep');
  assert.equal(petMood(true, [], now), 'idle');
  assert.equal(
    petMood(
      true,
      [
        { state: 'working', at: now },
        { state: 'done', at: now },
      ],
      now,
    ),
    'working',
  );
  assert.equal(petMood(true, [{ state: 'done', at: now }], now), 'done');
  assert.deepEqual(
    petBadge(
      [
        { state: 'working', at: now },
        { state: 'working', at: now - 25 * 60_000 },
        { state: 'working', at: now },
        { state: 'done', at: now },
      ],
      now,
    ),
    { working: 2, finished: true },
  );
  assert.equal(
    petMood(
      true,
      [
        { state: 'done', at: now },
        { state: 'ask', at: now - 1 },
      ],
      now,
    ),
    'ask',
  );
  assert.equal(petMood(true, [{ state: 'working', at: now - 21 * 60_000 }], now), 'idle');
  assert.equal(parseSession('{"state":"hacked","at":1}'), null);
  assert.equal(parseSession('not json'), null);
});

test('a session is skipped as stale only once no state could count it', () => {
  const now = 100 * 60 * 60_000;
  const at = (hours: number) => now - hours * 60 * 60_000;
  for (const hours of [0, 0.4, 11.99, 12, 12.01, 700])
    for (const state of ['working', 'ask', 'done'] as const)
      if (petMood(true, [{ state, at: at(hours) }], now) !== 'idle')
        assert.equal(isStale(at(hours), now), false, `${state} after ${hours} h still counts`);
  assert.equal(isStale(at(12), now), true);
});

test('pets animate slower on battery and only check for an unlock while locked', () => {
  assert.equal(frameDelay(false, false), 450);
  assert.equal(frameDelay(false, true), 1350);
  assert.equal(frameDelay(true, false), 5000);
  assert.equal(frameDelay(true, true), 5000);
});

test('pet hooks are added once and leave other hooks alone', () => {
  const other = { hooks: [{ type: 'command', command: 'capture.py' }] };
  const once = withPetHooks({ model: 'x', hooks: { Stop: [other] } }, '/a b/pet-hook.sh');
  const twice = withPetHooks(once, '/a b/pet-hook.sh');
  assert.deepEqual(twice, once);
  const hooks = once.hooks as Record<string, unknown[]>;
  assert.equal(once.model, 'x');
  assert.deepEqual(hooks.Stop[0], other);
  assert.equal(hooks.Stop.length, 2);
  assert.match(JSON.stringify(hooks.PreToolUse), /AskUserQuestion/);
});

test('only single hooks that run Hatstand’s own pet script are replaced or removed', () => {
  const script = '/h/pet-hook.sh';
  const settings = withPetHooks({}, script) as { hooks: Record<string, { hooks: unknown[] }[]> };
  const command = (text: string) => ({ type: 'command', command: text, timeout: 9 });
  const mine = [
    command('my-own-hook.sh'),
    command('/me/my-pet-hook.sh'),
    command('/bin/sh "/me/pet-hook.sh" done'),
    command('/bin/sh "/h/pet-hook.sh" done; my-own-hook.sh'),
    command('echo /h/pet-hook.sh'),
    { type: 'prompt', prompt: 'Did pet-hook.sh run?' },
  ];
  const [pet] = settings.hooks.Stop;
  const ask = settings.hooks.PreToolUse[0];
  const odd = [{ hooks: [] }, { note: 'pet-hook.sh' }, null];
  settings.hooks.Stop = [
    { hooks: [mine[0], ...pet.hooks, ...mine.slice(1)] },
    ...odd,
  ] as typeof settings.hooks.Stop;
  settings.hooks.PreToolUse = [{ ...ask, hooks: [...ask.hooks, mine[1]] }];
  const kept = [{ hooks: mine }, ...odd];
  const again = withPetHooks(settings, script);
  const hooks = again.hooks as Record<string, unknown[]>;
  assert.deepEqual(hooks.Stop, [...kept, pet]);
  assert.deepEqual(hooks.PreToolUse, [{ ...ask, hooks: [mine[1]] }, ask]);
  assert.deepEqual(withPetHooks(again, script), again);
  assert.deepEqual(withoutPetHooks(again, script), {
    hooks: { Stop: kept, PreToolUse: [{ ...ask, hooks: [mine[1]] }] },
  });
});

test('pet hooks from 0.3.0 and from a moved data folder are replaced, not doubled', () => {
  for (const script of [
    '/a b/pet-hook.sh',
    '/a$b`c/pet-hook.sh',
    '/a"b/pet-hook.sh',
    "/O'Brien/pet-hook.sh",
  ]) {
    const fresh = withPetHooks({}, script);
    const wrote = (file: string, states: string[]) =>
      states.map((state) => ({
        hooks: [{ type: 'command', command: `/bin/sh "${file}" ${state}`, timeout: 5, async: true }],
      }));
    const old = { hooks: { Stop: wrote(script, ['working', 'ask', 'done', 'end']) } };
    assert.deepEqual(withPetHooks(old, script), fresh);
    assert.deepEqual(withoutPetHooks(old, script), {});
    const moved = '/Users/old name/Library/Application Support/HatstandData/pet-hook.sh';
    assert.deepEqual(withPetHooks({ hooks: { Stop: wrote(moved, ['done']) } }, script), fresh);
    assert.deepEqual(withoutPetHooks(withPetHooks({}, moved), script), {});
  }
});

// Pets are macOS only; Windows has no /bin/sh to run the hook.
test('the hook script records and clears a session in the profile pet folder', {
  skip: process.platform === 'win32',
}, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'hatstand-pet-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const script = path.join(root, 'pet-hook.sh');
  await fs.writeFile(script, hookScript);
  const env = { ...process.env, CLAUDE_CONFIG_DIR: path.join(root, 'profile', 'code') };
  const run = (state: string, input: string) => execFileSync('/bin/sh', [script, state], { env, input });
  run('ask', '{"session_id": "abc-1", "cwd": "/x"}');
  const file = path.join(root, 'profile', 'pet', 'abc-1.json');
  assert.equal(parseSession(await fs.readFile(file, 'utf8'))?.state, 'ask');
  run('done', '{"session_id":"../evil"}');
  assert.deepEqual(await fs.readdir(path.join(root, 'profile', 'pet')), ['abc-1.json']);
  run('end', '{"session_id":"abc-1"}');
  assert.deepEqual(await fs.readdir(path.join(root, 'profile', 'pet')), []);
});

test('the pet hook command runs from a folder whose name the shell would expand', {
  skip: process.platform === 'win32',
}, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'hatstand $HOME `touch x` "q" it\'s-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const script = path.join(root, 'pet-hook.sh');
  await fs.writeFile(script, hookScript);
  const { Stop } = withPetHooks({}, script).hooks as Record<string, { hooks: { command: string }[] }[]>;
  const env = { ...process.env, CLAUDE_CONFIG_DIR: path.join(root, 'profile', 'code') };
  execFileSync('/bin/sh', ['-c', Stop[0].hooks[0].command], {
    cwd: root,
    env,
    input: '{"session_id":"abc"}',
  });
  assert.deepEqual(await fs.readdir(path.join(root, 'profile', 'pet')), ['abc.json']);
  assert.deepEqual((await fs.readdir(root)).sort(), ['pet-hook.sh', 'profile']);
});

test('pets render as PNGs and sounds as WAVs', () => {
  const grid = drawPet(0, 'teal', 'ask', 0);
  assert.equal(grid.length, 16);
  assert.equal(grid[0].length, 26);
  assert.equal(drawPet(1, 'rose', 'idle', 0)[0].length, 16);
  // Two sessions working draw a digit instead of the dots; one already finished adds a green corner dot.
  const dots = drawPet(0, 'teal', 'working', 0);
  const two = drawPet(0, 'teal', 'working', 0, { working: 2, finished: true });
  assert.notDeepEqual(
    two.map((row) => row.slice(16)),
    dots.map((row) => row.slice(16)),
  );
  assert.deepEqual(two[0][25], [0x22, 0xb3, 0x5e, 255]);
  assert.deepEqual(drawPet(0, 'teal', 'working', 0, { working: 1, finished: false }), dots);
  assert.equal(encodePng(grid, 2).subarray(1, 4).toString(), 'PNG');
  assert.equal(petSound('done', 2).subarray(0, 4).toString(), 'RIFF');
});

test('transcript summary replays the task list and counts each response once', () => {
  const line = (value: unknown) => JSON.stringify(value);
  const plan = (input: unknown) => ({
    type: 'assistant',
    cwd: '/work/hatstand',
    message: {
      id: 'm1',
      model: 'claude-opus-5-5',
      usage: {
        input_tokens: 2,
        cache_read_input_tokens: 1000,
        cache_creation_input_tokens: 8,
        output_tokens: 50,
      },
      content: [{ type: 'tool_use', name: 'mcp__ccd_turn__update_plan', input }],
    },
  });
  const text = [
    line({ type: 'custom-title', customTitle: 'Pets' }),
    line({ type: 'user', message: { content: 'Add pets' } }),
    line(
      plan({
        items: [
          { content: 'A', status: 'in_progress' },
          { content: 'B', status: 'pending' },
          { content: 'C', status: 'pending' },
        ],
      }),
    ),
    line(plan({ advance: true })),
    'not json',
    line({ ...plan({ done: [3] }), isSidechain: true }),
  ].join('\n');
  const summary = summarizeTranscript(text);
  assert.equal(summary.title, 'Pets');
  assert.equal(summary.prompt, 'Add pets');
  assert.equal(summary.cwd, '/work/hatstand');
  assert.deepEqual(
    summary.plan.map((s) => s.status),
    ['completed', 'in_progress', 'pending'],
  );
  assert.equal(summary.output, 50);
  assert.equal(summary.context, 1010);
  assert.equal(modelName(summary.model), 'Opus 5.5');
  // Stopped with steps left: still working. Stopped on a question: needs you. All steps finished: done.
  const stopped = { state: 'done' as const, at: 1 };
  assert.equal(settledState(stopped, summary), 'working');
  assert.equal(settledState(stopped, { ...summary, asking: true }), 'ask');
  assert.equal(settledState(stopped, { ...summary, plan: [] }), 'done');
  assert.equal(settledState(stopped, { ...summary, plan: [], background: 1 }), 'working');
  // The end-of-turn wrap-up checks off whatever is left of the task list.
  const closing = { type: 'tool_use', name: 'mcp__ccd_turn__wrap_up', input: { recap: 'Done.' } };
  const wrapped = summarizeTranscript(
    `${text}\n${line({ type: 'assistant', message: { id: 'w', content: [closing] } })}`,
  );
  assert.deepEqual(
    wrapped.plan.map((s) => s.status),
    ['completed', 'completed', 'completed'],
  );
  assert.equal(settledState(stopped, wrapped), 'done');
  const bash = line({
    type: 'assistant',
    message: {
      id: 'b',
      content: [
        { type: 'tool_use', id: 'toolu_bg', name: 'Bash', input: { command: 'x', run_in_background: true } },
      ],
    },
  });
  const notice = line({
    type: 'queue-operation',
    content: '<task-notification>\n<tool-use-id>toolu_bg</tool-use-id>\n<status>completed</status>',
  });
  assert.equal(summarizeTranscript([text, bash].join('\n')).background, 1);
  assert.equal(summarizeTranscript([text, bash, notice].join('\n')).background, 0);
  const wrapUp = (ask?: string) =>
    line({
      type: 'assistant',
      message: {
        id: 'w',
        content: [{ type: 'tool_use', name: 'mcp__ccd_turn__wrap_up', input: { recap: 'r', ask } }],
      },
    });
  assert.equal(summarizeTranscript([text, wrapUp('Commit?')].join('\n')).asking, true);
  assert.equal(
    summarizeTranscript(
      [text, wrapUp('Commit?'), line({ type: 'user', message: { content: 'yes' } })].join('\n'),
    ).asking,
    false,
  );
});

test('profiles get a pet: saved ones in order, unknown pets are rejected', () => {
  const base = { name: 'A', archived: false, createdAt: new Date(0).toISOString() };
  const state = validateState({
    schemaVersion: 2,
    profiles: [
      { ...base, id: '0f8fad5b-d9cb-469f-a165-70867728950e' },
      { ...base, id: '1f8fad5b-d9cb-469f-a165-70867728950e', pet: '' },
    ],
  });
  assert.deepEqual(
    state.profiles.map((p) => p.pet),
    ['cat', ''],
  );
  assert.throws(() => validateInput({ name: 'A', pet: 'dragon' }), /Invalid pet/);
});

test('pet panel counts every session and offers Remove and Clear done', () => {
  const at = Date.now();
  const html = panelHtml(
    { profile: { name: 'North Studio' }, mood: 'working' },
    { sleep: '', idle: '', working: 'Working…', ask: '', done: '' },
    [
      { id: 'a1', session: { state: 'working', at } },
      { id: 'b2', session: { state: 'done', at } },
    ],
    '',
  );
  assert.match(html.replace(/<[^>]+>/g, ''), /1 working · 1 done/);
  assert.match(html, /hatstand-pet:\/\/remove\/a1/);
  assert.match(html, /hatstand-pet:\/\/clear-done/);
  assert.doesNotMatch(
    panelHtml(
      { profile: { name: 'X' }, mood: 'idle' },
      { sleep: '', idle: 'Idle', working: '', ask: '', done: '' },
      [],
      '',
    ),
    /clear-done/,
  );
});
