import { test } from 'node:test';
import assert from 'node:assert/strict';
import { level, memoryUse, notchBounds, parseNotch, parseTemperature } from '../src/core/notch.ts';

test('a notch is read only when the display really has one', () => {
  const notch = { x: 790, y: 0, width: 220, height: 38 };
  assert.deepEqual(parseNotch(JSON.stringify(notch)), notch);
  for (const text of ['null', '', '{}', '[]', JSON.stringify({ ...notch, width: 0 })])
    assert.equal(parseNotch(text), null);
});

test('the notch window hugs the notch and grows left with the pets', () => {
  const notch = { x: 790, y: 0, width: 220, height: 38 };
  assert.deepEqual(notchBounds(notch, 2), { x: 718, y: 0, width: 376, height: 38 });
  assert.equal(notchBounds(notch, 3).x, 688);
  assert.equal(notchBounds(notch, 3).x + notchBounds(notch, 3).width, 718 + 376);
});

test('memory in use leaves out what macOS only keeps cached', () => {
  const gb = 1048576;
  assert.deepEqual(memoryUse({ total: 48 * gb, free: 20 * gb, fileBacked: 6 * gb, purgeable: gb / 2 }), {
    percent: 45,
    label: 'Memory: 21.5 of 48 GB used',
  });
  assert.equal(memoryUse({ total: 8 * gb, free: 8 * gb, fileBacked: gb, purgeable: 0 }).percent, 0);
  assert.equal(memoryUse({ total: 8 * gb, free: 0, fileBacked: 0, purgeable: 0 }).percent, 100);
});

test('a temperature that cannot be real is not shown', () => {
  assert.equal(parseTemperature('46.6\n'), 47);
  for (const text of ['', 'nonsense', '-9199.4', '0', '130', 'NaN'])
    assert.equal(parseTemperature(text), null);
});

test('colors change at 70 and 85', () => {
  assert.deepEqual([0, 69, 70, 84, 85, 110].map(level), ['ok', 'ok', 'warm', 'warm', 'hot', 'hot']);
});
