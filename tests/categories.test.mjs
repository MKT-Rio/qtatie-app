// A category's emoji must be an emoji.
import test from 'node:test';
import assert from 'node:assert/strict';
import { normaliseCategories, categoriesOf, DEFAULT_CATEGORIES } from '../public/js/shared/categories.js';

const one = emoji => normaliseCategories([{ k: 'c_abcdef', label: 'x', emoji }])[0].emoji;

test('real emoji are kept, whatever their length', () => {
  for (const e of ['📦', '🏖️', '👨‍👩‍👧‍👦', '🇸🇦', '👩🏽‍💻', '1️⃣']) assert.equal(one(e), e);
});

test('text and empty values become the default', () => {
  for (const e of ['abc', '7', '', ' ', null, 5, '📦x', '📦'.repeat(20)]) assert.equal(one(e), '📦');
});

test('a stored list is checked when it is read', () => {
  const list = categoriesOf({ categories: [{ k: 'c_abcdef', label: 'x', emoji: 'abc', color: '#6366F1' }] });
  assert.equal(list[0].emoji, '📦');
  assert.equal(list[0].label, 'x');
  assert.equal(categoriesOf({}), DEFAULT_CATEGORIES);
});
