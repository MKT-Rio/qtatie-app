// Boot, render dispatch, event delegation, service worker.

import { S, ACTIONS, setRenderer, setRouteHook, parseRoute, nav, render, restoreCache, loadMe, loadSnap, startPolling, showError, derive } from './core.js';
import { initLang, t } from './i18n.js';
import { closeAllSheets, cat } from './ui.js';
import { play } from './sound.js';
import { apply as applyCoat } from './theme.js';
import { welcomeView, bindWelcome, joinView, refreshJoin, resetJoin, linkView, bindLink, publicView, loadPublic, signinView, doSignin, resetSignin } from './views/start.js';
import { homeView, refreshHome, settingsView, bindSettings } from './views/home.js';
import { groupView } from './views/group.js';

const app = document.getElementById('app');

function view() {
  const r = S.route.name;
  if (r === 'public') return publicView();
  if (r === 'join') return joinView();
  if (r === 'signin') return signinView();
  if (r === 'link') return linkView();
  if (!S.me) return welcomeView();
  if (r === 'settings') return settingsView();
  if (r === 'group') return groupView();
  return homeView();
}

setRenderer(() => {
  // Keep focus and scroll stable across re-renders.
  const y = window.scrollY;
  app.innerHTML = view();
  window.scrollTo(0, y);
  bindWelcome();
  bindLink();
  bindSettings();
  document.title = S.route.name === 'group' && S.snaps[S.route.params.gid]
    ? `${S.snaps[S.route.params.gid].group.name} · ${t('app')}` : `${t('app')} · Qtatie`;
  if (location.hash === '#approvals') {
    const el = document.getElementById('approvals');
    if (el) { el.scrollIntoView({ block: 'start' }); history.replaceState({}, '', location.pathname); }
  }
});

async function onRoute() {
  closeAllSheets();
  const r = S.route;
  try {
    if (r.name === 'signin') { resetSignin(); render(); await doSignin(); }
    else if (r.name === 'public') await loadPublic();
    else if (r.name === 'join') { resetJoin(); await refreshJoin(); }
    else if (r.name === 'group' && S.me) {
      const gid = r.params.gid;
      if (!S.snaps[gid]) render();
      await loadSnap(gid);
      render();
    } else if (r.name === 'home' && S.me) await refreshHome();
  } catch (e) {
    if (e.status === 404 && r.name === 'group') { nav('/', { replace: true }); return; }
    showError(e);
  }
}
setRouteHook(onRoute);

// --- Event delegation -------------------------------------------------------

document.addEventListener('click', e => {
  const link = e.target.closest('a[data-link]');
  if (link && !e.metaKey && !e.ctrlKey && !e.shiftKey && link.origin === location.origin) {
    e.preventDefault();
    const url = new URL(link.href);
    play('tap');
    nav(url.pathname + url.hash);
    return;
  }
  const act = e.target.closest('[data-act]');
  if (act && ACTIONS[act.dataset.act]) {
    if (act.tagName !== 'INPUT') e.preventDefault();
    ACTIONS[act.dataset.act](act.dataset, act, e);
  }
});

window.addEventListener('popstate', () => { parseRoute(); render(); onRoute(); });

// --- Boot ---------------------------------------------------------------------

async function boot() {
  initLang();
  applyCoat();
  parseRoute();
  restoreCache();
  if (S.me || S.route.name === 'public') render();
  try { await loadMe(); } catch (e) { showError(e); }
  S.booted = true;
  render();
  await onRoute();
  startPolling();
}

boot();

if ('serviceWorker' in navigator && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
  navigator.serviceWorker.register('/sw.js').then(reg => {
    // When a new build takes over, reload once so nobody is left running old
    // code that talks to endpoints it does not know about.
    let reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (reloading) return;
      reloading = true;
      location.reload();
    });
    reg.addEventListener('updatefound', () => {
      const sw = reg.installing;
      if (sw) sw.addEventListener('statechange', () => { if (sw.state === 'installed') reg.waiting?.postMessage?.('skip'); });
    });
    setInterval(() => reg.update().catch(() => {}), 60 * 60 * 1000);
  }).catch(() => {});
}

// Handy for debugging from the console.
window.__qtatie = { S, derive, cat };

// Petting the mascot: she wiggles and answers. Pure joy, no side effects.
ACTIONS['pet-cat'] = (ds, el) => {
  play('pet');
  const svg = el.querySelector('svg') || el;
  svg.classList.remove('cat-pet');
  void svg.offsetWidth;
  svg.classList.add('cat-pet');
  if (navigator.vibrate) navigator.vibrate(12);
};
