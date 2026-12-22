// Receipt uploads: the first bytes must match the image type the browser claims.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { looksLike } from '../src/worker/ops.js';

const bytes = (...v) => Uint8Array.from([...v, ...new Array(120).fill(0)]);

test('real JPEG, PNG and WebP headers pass', () => {
  assert.ok(looksLike(bytes(0xFF, 0xD8, 0xFF, 0xE0), 'image/jpeg'));
  assert.ok(looksLike(bytes(0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A), 'image/png'));
  assert.ok(looksLike(bytes(0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50), 'image/webp'));
});

test('a mismatch or another file type is refused', () => {
  assert.ok(!looksLike(bytes(0xFF, 0xD8, 0xFF), 'image/png'));
  assert.ok(!looksLike(new TextEncoder().encode('a text file'.padEnd(120)), 'image/jpeg'));
  assert.ok(!looksLike(bytes(0xFF, 0xD8, 0xFF), 'image/gif'));
});
