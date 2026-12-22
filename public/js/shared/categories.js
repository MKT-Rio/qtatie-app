// Expense categories. The ten built-ins are translated; a group can add its
// own (stored on the group as JSON) and drop any it doesn't use.

export const DEFAULT_CATEGORIES = [
  { k: 'rent',          emoji: '🏠', color: '#6366F1' },
  { k: 'electricity',   emoji: '⚡', color: '#F59E0B' },
  { k: 'water',         emoji: '💧', color: '#0EA5E9' },
  { k: 'internet',      emoji: '📶', color: '#8B5CF6' },
  { k: 'cleaning',      emoji: '🧹', color: '#14B8A6' },
  { k: 'maintenance',   emoji: '🔧', color: '#64748B' },
  { k: 'groceries',     emoji: '🛒', color: '#22C55E' },
  { k: 'furniture',     emoji: '🛋️', color: '#EC4899' },
  { k: 'entertainment', emoji: '🎮', color: '#F97316' },
  { k: 'other',         emoji: '📦', color: '#94A3B8' },
];

export const PALETTE = ['#6366F1', '#F59E0B', '#0EA5E9', '#8B5CF6', '#14B8A6', '#64748B', '#22C55E', '#EC4899', '#F97316', '#EF4444', '#84CC16', '#06B6D4'];

export const BUILT_IN = new Set(DEFAULT_CATEGORIES.map(c => c.k));
export const CUSTOM_KEY = /^c_[0-9a-z]{6,12}$/;

// A type's emoji must be an emoji; anything else shows as 📦.
const EMOJI = /^(?:[0-9#*]\uFE0F?\u20E3|\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|[\u200D\uFE0F])+$/u;
const emojiOr = v => (typeof v === 'string' && v.length <= 24 && EMOJI.test(v) ? v : '📦');

/** A group's list — its own if it has one, the built-ins otherwise. */
export function categoriesOf(group) {
  const list = group && group.categories;
  return Array.isArray(list) && list.length ? list.map(c => ({ ...c, emoji: emojiOr(c.emoji) })) : DEFAULT_CATEGORIES;
}

export function catMeta(group, key) {
  const list = categoriesOf(group);
  return list.find(c => c.k === key) || DEFAULT_CATEGORIES.find(c => c.k === key) || { k: key || 'other', emoji: '📦', color: '#94A3B8' };
}

/** 'other' always survives so nothing is ever left without a home. */
export function normaliseCategories(list) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(list) ? list.slice(0, 30) : []) {
    if (!raw || typeof raw !== 'object') continue;
    const k = String(raw.k || '');
    if (!BUILT_IN.has(k) && !CUSTOM_KEY.test(k)) continue;
    if (seen.has(k)) continue;
    seen.add(k);
    const c = { k, emoji: emojiOr(raw.emoji), color: PALETTE.includes(raw.color) ? raw.color : PALETTE[out.length % PALETTE.length] };
    if (!BUILT_IN.has(k)) c.label = String(raw.label || '').slice(0, 30).trim() || '—';
    out.push(c);
  }
  if (!out.length) return null;                                  // back to defaults
  if (!out.some(c => c.k === 'other')) out.push(DEFAULT_CATEGORIES[DEFAULT_CATEGORIES.length - 1]);
  return out;
}

export const newCategoryKey = () => 'c_' + Math.random().toString(36).slice(2, 10).replace(/[^0-9a-z]/g, '0');
