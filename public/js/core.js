// App state, routing, data loading and the op helper shared by all views.

import { api, ApiError } from './api.js';
import { t, errText, setLang } from './i18n.js';
import { toast, confetti } from './ui.js';
import { play } from './sound.js';
import { cycleSummary, lifetimeSummary, balances, settleUp, poolPlan, mood, streaks, withdrawableFrom, poolCash, POOL } from './shared/money.js';

export const S = {
  me: null,            // { id, name, emoji, lang }
  groups: [],          // home list
  pendingJoins: [],
  snaps: {},           // gid → snapshot from the server
  cycle: {},           // gid → cycle being viewed
  route: { name: 'home', params: {} },
  ledgerFilter: 'all',
  booted: false,
  offline: false,
};

export const ACTIONS = {};
let renderer = () => {};
export const setRenderer = fn => { renderer = fn; };
export const render = () => renderer();

// ---------------------------------------------------------------------------
// Routing — clean paths so invite (/j/CODE) and share (/s/TOKEN) links work.
// ---------------------------------------------------------------------------

export function parseRoute() {
  // Decode first: a sign-in link may carry Arabic digits, which arrive percent-encoded.
  let raw = location.pathname;
  try { raw = decodeURIComponent(raw); } catch {}
  const p = raw.replace(/\/+$/, '') || '/';
  let m;
  if ((m = p.match(/^\/g\/([0-9a-z]{16})(?:\/(month|ledger|needs|more))?$/))) S.route = { name: 'group', params: { gid: m[1], tab: m[2] || 'month' } };
  else if ((m = p.match(/^\/j\/([0-9A-Za-z-]{4,20})$/))) S.route = { name: 'join', params: { code: m[1].toUpperCase() } };
  else if ((m = p.match(/^\/s\/([A-Za-z0-9_-]{20,64})$/))) S.route = { name: 'public', params: { token: m[1] } };
  // Tap-to-sign-in links, so nobody has to type a code on a phone keyboard.
  else if ((m = p.match(/^\/r\/([0-9A-Za-z\u0660-\u0669\u06F0-\u06F9-]{4,30})$/))) S.route = { name: 'signin', params: { code: m[1], kind: 'recover' } };
  else if ((m = p.match(/^\/l\/([0-9A-Za-z\u0660-\u0669\u06F0-\u06F9-]{4,30})$/))) S.route = { name: 'signin', params: { code: m[1], kind: 'link' } };
  else if (p === '/link') S.route = { name: 'link', params: {} };
  else if (p === '/settings') S.route = { name: 'settings', params: {} };
  else S.route = { name: 'home', params: {} };
}

export function nav(path, { replace = false } = {}) {
  if (path !== location.pathname) history[replace ? 'replaceState' : 'pushState']({}, '', path);
  parseRoute();
  render();
  window.scrollTo(0, 0);
  onRouteChange();
}

let routeHook = () => {};
export const setRouteHook = fn => { routeHook = fn; };
const onRouteChange = () => routeHook();

// ---------------------------------------------------------------------------
// Local cache — instant start and a read-only offline mode.
// ---------------------------------------------------------------------------

const cacheGet = k => { try { return JSON.parse(localStorage.getItem('qtatie:' + k)); } catch { return null; } };
const cacheSet = (k, v) => { try { localStorage.setItem('qtatie:' + k, JSON.stringify(v)); } catch {} };

export function restoreCache() {
  const me = cacheGet('me');
  if (me) { S.me = me.user; S.groups = me.groups || []; S.pendingJoins = me.pendingJoins || []; }
  for (const g of S.groups) {
    const s = cacheGet('snap:' + g.id);
    if (s) S.snaps[g.id] = s;
  }
}

export async function loadMe() {
  try {
    const r = await api.me();
    S.offline = false;
    S.me = r.user;
    S.groups = r.groups || [];
    S.pendingJoins = r.pendingJoins || [];
    if (S.me) setLang(S.me.lang);
    cacheSet('me', r);
  } catch (e) {
    if (e.code === 'offline') S.offline = true;
    else throw e;
  }
}

// The order of my groups is a per-device preference (no schema change): a list of ids.
export function orderedGroups() {
  const order = cacheGet('order') || [];
  const rank = id => { const i = order.indexOf(id); return i < 0 ? order.length : i; };
  return S.groups.map((g, i) => [g, i]).sort((a, b) => rank(a[0].id) - rank(b[0].id) || a[1] - b[1]).map(x => x[0]);
}

export function moveGroup(id, delta) {
  const list = orderedGroups();
  const ids = list.map(g => g.id);
  const i = ids.indexOf(id);
  if (i < 0) return;
  // Active and completed groups are listed in separate sections: step over the other kind.
  const done = !!list[i].closed_at;
  let j = i + delta;
  while (j >= 0 && j < ids.length && !!list[j].closed_at !== done) j += delta;
  if (j < 0 || j >= ids.length) return;
  [ids[i], ids[j]] = [ids[j], ids[i]];
  cacheSet('order', ids);
}

export function clearLocal() {
  try { Object.keys(localStorage).filter(k => k.startsWith('qtatie:') && k !== 'qtatie:lang').forEach(k => localStorage.removeItem(k)); } catch {}
  S.me = null; S.groups = []; S.snaps = {}; S.pendingJoins = [];
}

// Remember my open requests so we can celebrate when an admin approves them.
const myOpen = {};

export async function loadSnap(gid) {
  try {
    const snap = await api.snapshot(gid);
    S.offline = false;
    const prevOpen = myOpen[gid];
    const mine = snap.requests.filter(r => r.created_by === snap.me.member_id);
    myOpen[gid] = new Set(mine.filter(r => r.status === 'pending').map(r => r.id));
    if (prevOpen) {
      for (const r of mine) {
        if (!prevOpen.has(r.id)) continue;
        if (r.status === 'approved') { toast(t('approved_yours')); confetti(); }
        else if (r.status === 'rejected') toast(t('rejected_yours') + (r.reason ? ` — ${r.reason}` : ''), 'warn');
      }
    }
    S.snaps[gid] = snap;
    DERIVED.delete(gid);
    cacheSet('snap:' + gid, snap);
    return snap;
  } catch (e) {
    if (e.code === 'offline') { S.offline = true; return S.snaps[gid]; }
    if (e.status === 404) { delete S.snaps[gid]; }
    throw e;
  }
}

// ---------------------------------------------------------------------------
// Live-ish updates: poll the group's rev (one tiny row) while visible.
// ---------------------------------------------------------------------------

let pollTimer = null;
export function startPolling() {
  clearInterval(pollTimer);
  pollTimer = setInterval(pollOnce, 15000);
}

export async function pollOnce() {
  if (document.hidden || !S.me) return;
  try {
    if (S.route.name === 'group') {
      const gid = S.route.params.gid;
      const { rev } = await api.rev(gid);
      if (!S.snaps[gid] || S.snaps[gid].group.rev !== rev) { await loadSnap(gid); render(); }
    } else if (S.route.name === 'home') {
      const before = JSON.stringify(S.groups.map(g => [g.id, g.rev]));
      await loadMe();
      if (JSON.stringify(S.groups.map(g => [g.id, g.rev])) !== before) {
        await Promise.all(S.groups.filter(g => S.snaps[g.id]?.group.rev !== g.rev).map(g => loadSnap(g.id).catch(() => {})));
        render();
      }
    }
  } catch {}
}

document.addEventListener('visibilitychange', () => { if (!document.hidden) pollOnce(); });

// ---------------------------------------------------------------------------
// Running an op: applied now, or waiting for approval.
// ---------------------------------------------------------------------------

export async function doOp(gid, op, data = {}, { ok = t('saved'), celebrate = false, silent = false, reload = true } = {}) {
  try {
    const r = await api.op(gid, op, data);
    if (r.pending) { toast(t('sent_for_approval')); play('chirp'); }
    else {
      if (!silent) { toast(ok); if (!celebrate) play('chirp'); }
      if (celebrate) confetti();
    }
    if (reload) await loadSnap(gid);
    render();
    return r;
  } catch (e) {
    showError(e);
    return null;
  }
}

export function showError(e) {
  const code = e instanceof ApiError ? e.code : 'server_error';
  toast(code === 'offline' ? t('offline') : errText(code), 'err');
}

// ---------------------------------------------------------------------------
// Derived numbers per group (memoised by rev + cycle).
// ---------------------------------------------------------------------------

const DERIVED = new Map();

export function viewCycle(gid) {
  const snap = S.snaps[gid];
  // A completed group opens on the month it was closed in.
  return S.cycle[gid] || snap?.group.closed_cycle || snap?.group.current_cycle;
}

export function derive(gid) {
  const snap = S.snaps[gid];
  if (!snap) return null;
  const cycle = viewCycle(gid);
  const key = `${snap.group.rev}|${cycle}`;
  const hit = DERIVED.get(gid);
  if (hit && hit.key === key) return hit.value;

  const data = { members: snap.members, expenses: snap.expenses, payments: snap.payments };
  const summary = cycleSummary(data, cycle);
  const net = balances(data);
  const cash = poolCash(data);
  const memberById = Object.fromEntries(snap.members.map(m => [m.id, m]));
  const me = memberById[snap.me.member_id];
  const pending = snap.requests.filter(r => r.status === 'pending');
  const value = {
    snap, cycle, summary, net, memberById, me,
    isAdmin: snap.me.role === 'owner' || snap.me.role === 'admin',
    myRow: summary.byId[snap.me.member_id],
    pending,
    myPending: pending.filter(r => r.created_by === snap.me.member_id),
    approvalsCount: pending.length + snap.joins.length,
    transfers: snap.group.mode === 'split' ? settleUp(Object.fromEntries(Object.entries(net).filter(([k]) => k !== POOL || net[POOL]))) : poolPlan(summary),
    mood: mood(summary),
    // Worked out once per change, not on every render.
    streakOf: streaks(data, snap.group.current_cycle),
    withdrawableOf: id => snap.group.mode === 'pool' ? withdrawableFrom(net, id, cash) : 0,
    cur: snap.group.currency,
    closed: !!snap.group.closed_at,
    // A trip or project: one period, no monthly cycles.
    once: snap.group.period === 'once',
    // All-time totals: a completed group's final statement, and a trip's running tally.
    lifetime: snap.group.closed_at || snap.group.period === 'once' ? lifetimeSummary(data) : null,
  };
  DERIVED.set(gid, { key, value });
  return value;
}

/** Name for an account id (member or the pool). */
export function who(d, id) {
  if (id === POOL) return t('pool_label');
  const m = d.memberById[id];
  return m ? m.name : '?';
}
