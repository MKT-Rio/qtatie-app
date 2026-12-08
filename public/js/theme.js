// Cat coats. Picking one swaps the app's accent colours AND the mascot's fur,
// because the mascot is drawn with the same CSS variables as everything else.
// The choice lives on the device (instant, no round-trip) under data-coat.

const KEY = 'qtatie:coat';

export const COATS = [
  { id: 'apricot',  emoji: '🐈',    swatch: ['#F26B1D', '#FFA552', '#FFF4E8'] },
  { id: 'grey',     emoji: '🐈‍⬛',   swatch: ['#5D7A94', '#9AA7B4', '#F1F5F9'] },
  { id: 'tuxedo',   emoji: '🤵',    swatch: ['#3B4252', '#43414B', '#FFFFFF'] },
  { id: 'calico',   emoji: '🐱',    swatch: ['#C2410C', '#F2C078', '#8A5A2B'] },
  { id: 'siamese',  emoji: '😽',    swatch: ['#2E8B9A', '#EADBC4', '#6B4A3A'] },
  { id: 'midnight', emoji: '🌙',    swatch: ['#7C5CE0', '#4A4358', '#1B1726'] },
];

export const COAT_IDS = COATS.map(c => c.id);

let coat = 'apricot';
try {
  const saved = localStorage.getItem(KEY);
  if (saved && COAT_IDS.includes(saved)) coat = saved;
} catch {}

export const getCoat = () => coat;

export function setCoat(id) {
  if (!COAT_IDS.includes(id)) return;
  coat = id;
  try { localStorage.setItem(KEY, id); } catch {}
  apply();
}

export function apply() {
  document.documentElement.dataset.coat = coat;
  // Keep the browser/PWA chrome in step with the coat.
  const dark = matchMedia('(prefers-color-scheme: dark)').matches;
  const brand = getComputedStyle(document.documentElement).getPropertyValue(dark ? '--bg' : '--brand').trim();
  document.querySelectorAll('meta[name=theme-color]').forEach(m => m.setAttribute('content', brand));
}
