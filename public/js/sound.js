// Cat sounds, synthesised in the browser — no audio files, nothing to download.
//
// A meow is a pitch glide through two vowel formants; a purr is a low rumble
// chopped by a ~25 Hz tremolo. Everything is short and quiet by design: sound
// plays only in response to a tap, and the whole thing has an off switch.

const KEY = 'qtatie:sound';
let ctx = null;
let on = true;

try { on = localStorage.getItem(KEY) !== 'off'; } catch {}

export const soundOn = () => on;
export function setSound(v) {
  on = !!v;
  try { localStorage.setItem(KEY, on ? 'on' : 'off'); } catch {}
  if (on) play('chirp');
}

// Browsers only allow audio after a gesture, so the context is created lazily.
function audio() {
  if (!on) return null;
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return ctx;
}

function env(c, gain, t0, attack, hold, release) {
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(gain, t0 + attack);
  g.gain.setValueAtTime(gain, t0 + attack + hold);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + attack + hold + release);
  return g;
}

/** Two formant band-passes give the sawtooth its "aaow" vowel colour. */
function formants(c, f1, f2) {
  const a = c.createBiquadFilter(), b = c.createBiquadFilter();
  a.type = b.type = 'bandpass';
  a.frequency.value = f1; a.Q.value = 6;
  b.frequency.value = f2; b.Q.value = 8;
  a.connect(b);
  return { input: a, output: b };
}

function meow(c, { base = 620, peak = 880, end = 430, dur = 0.42, gain = 0.09, f1 = 900, f2 = 1900 } = {}) {
  const t = c.currentTime;
  const osc = c.createOscillator();
  osc.type = 'sawtooth';
  osc.frequency.setValueAtTime(base, t);
  osc.frequency.exponentialRampToValueAtTime(peak, t + dur * 0.28);
  osc.frequency.setValueAtTime(peak, t + dur * 0.5);
  osc.frequency.exponentialRampToValueAtTime(end, t + dur);

  // A touch of vibrato keeps it from sounding like a synth beep.
  const lfo = c.createOscillator(), lfoGain = c.createGain();
  lfo.frequency.value = 15; lfoGain.gain.value = peak * 0.02;
  lfo.connect(lfoGain).connect(osc.frequency);

  const f = formants(c, f1, f2);
  const g = env(c, gain, t, 0.05, dur * 0.45, dur * 0.5);
  osc.connect(f.input); f.output.connect(g).connect(c.destination);
  osc.start(t); lfo.start(t);
  osc.stop(t + dur + 0.1); lfo.stop(t + dur + 0.1);
}

function purr(c, { dur = 0.9, gain = 0.075 } = {}) {
  const t = c.currentTime;
  const osc = c.createOscillator();
  osc.type = 'sawtooth';
  osc.frequency.setValueAtTime(58, t);
  osc.frequency.linearRampToValueAtTime(48, t + dur);

  const lp = c.createBiquadFilter();
  lp.type = 'lowpass'; lp.frequency.value = 320;

  // The tremolo is the purr: ~26 chops a second.
  const trem = c.createOscillator(), tremGain = c.createGain();
  trem.frequency.value = 26; tremGain.gain.value = 0.5;
  const body = c.createGain();
  body.gain.value = 0.5;
  trem.connect(tremGain).connect(body.gain);

  const g = env(c, gain, t, 0.12, dur * 0.6, dur * 0.35);
  osc.connect(lp).connect(body).connect(g).connect(c.destination);
  osc.start(t); trem.start(t);
  osc.stop(t + dur + 0.1); trem.stop(t + dur + 0.1);
}

function chirp(c, { from = 780, to = 1500, dur = 0.12, gain = 0.06 } = {}) {
  const t = c.currentTime;
  const osc = c.createOscillator();
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(from, t);
  osc.frequency.exponentialRampToValueAtTime(to, t + dur);
  const g = env(c, gain, t, 0.01, dur * 0.3, dur * 0.7);
  osc.connect(g).connect(c.destination);
  osc.start(t); osc.stop(t + dur + 0.05);
}

function pop(c, { freq = 520, dur = 0.06, gain = 0.035 } = {}) {
  const t = c.currentTime;
  const osc = c.createOscillator();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(freq * 1.6, t);
  osc.frequency.exponentialRampToValueAtTime(freq, t + dur);
  const g = env(c, gain, t, 0.005, 0.01, dur);
  osc.connect(g).connect(c.destination);
  osc.start(t); osc.stop(t + dur + 0.05);
}

const VOICES = {
  // A pleased, rising "mrrow" — money in.
  happy: c => { meow(c, { base: 560, peak: 980, end: 620, dur: 0.4 }); setTimeout(() => purr(c, { dur: 0.7, gain: 0.05 }), 260); },
  // Short and bright — something was approved or voted on.
  chirp: c => chirp(c),
  // Contented rumble — everything is settled.
  purr: c => purr(c),
  // Falling, flatter meow — something went wrong.
  sad: c => meow(c, { base: 520, peak: 560, end: 250, dur: 0.5, gain: 0.075, f1: 650, f2: 1200 }),
  // A soft paw tap for navigation.
  tap: c => pop(c),
  // Petting the mascot.
  pet: c => { meow(c, { base: 700, peak: 1020, end: 700, dur: 0.3, gain: 0.07 }); setTimeout(() => purr(c, { dur: 1.1 }), 200); },
};

export function play(name) {
  const c = audio();
  if (!c || !VOICES[name]) return;
  try { VOICES[name](c); } catch {}
}
