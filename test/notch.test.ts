import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryText, notchBounds, parseNotch } from '../src/core/notch.ts';

test('a notch is read only when the display really has one', () => {
  const notch = { x: 790, y: 0, width: 220, height: 38 };
  assert.deepEqual(parseNotch(JSON.stringify(notch)), notch);
  for (const text of ['null', '', '{}', '[]', JSON.stringify({ ...notch, width: 0 })])
    assert.equal(parseNotch(text), null);
});

test('the notch window hugs the notch and grows left with the pets', () => {
  const notch = { x: 790, y: 0, width: 220, height: 38 };
  assert.deepEqual(notchBounds(notch, 2), { x: 718, y: 0, width: 396, height: 38 });
  assert.equal(notchBounds(notch, 3).x, 688);
  assert.equal(notchBounds(notch, 3).x + notchBounds(notch, 3).width, 718 + 396);
});

test('memory in use leaves out what macOS only keeps cached', () => {
  const gb = 1048576;
  assert.equal(
    memoryText({ total: 48 * gb, free: 20 * gb, fileBacked: 6 * gb, purgeable: gb / 2 }),
    '21.5 / 48 GB',
  );
  assert.equal(memoryText({ total: 8 * gb, free: 8 * gb, fileBacked: gb, purgeable: 0 }), '0.0 / 8 GB');
});
