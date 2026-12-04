/* Picnic Ninja — an original, gentle swipe-to-slice fruit game. Plain JS + Canvas, no dependencies. */
(() => {
'use strict';

// ---------------------------------------------------------------- utilities
const TAU = Math.PI * 2;
const rand = (a, b) => a + Math.random() * (b - a);
const randi = (a, b) => Math.floor(rand(a, b + 1));
const pick = (arr) => arr[(Math.random() * arr.length) | 0];
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
function lsGet(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch (e) { return d; } }
function lsSet(k, v) { try { localStorage.setItem(k, String(v)); } catch (e) { /* private mode */ } }
function mulberry(seed) { return function () { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function easeOutBack(t) { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); }

const params = new URLSearchParams(location.search);
const TEST = params.has('test');
const NO_AUTO = params.get('auto') === '0';
const START_ROUND = (() => { const v = parseInt(params.get('round') || '1', 10); return isFinite(v) ? clamp(v | 0, 1, 500) : 1; })();
const BEST_KEY = 'picnicSparkle.best.v1';
const MUTE_KEY = 'picnicSparkle.muted.v1';
const MUSIC_KEY = 'picnicNinja.musicOff.v1';
const FONT = '"SF Pro Rounded", ui-rounded, "Arial Rounded MT Bold", "Nunito", "Trebuchet MS", system-ui, sans-serif';
const TOSSES_PER_ROUND = 5;
const MISS_FROM_ROUND = 6;     // missed fruit are free before this round
const TRAIL_LIFE = 0.22;       // seconds a trail point lives
const MAX_PARTICLES = 500;
const MUSIC_LEVEL = 0.2;       // quieter than SFX (SFX bus gain is 0.7)
const SLICE_GAP = 0.09;        // rate-limit for the swish
const SLICE_VOICES = 2;        // cap overlapping swishes
const SLICE_VOICE_WIN = 0.22;
const MUSIC_BPM = 126;
const MUSIC_BAR = 4 * 60 / MUSIC_BPM;

// ---------------------------------------------------------------- canvas
const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d', { alpha: false });
const safeProbe = document.getElementById('safe');
let W = 1, H = 1, DPR = 1, MIN = 1, R = 40, G = 600;
const safe = { t: 0, r: 0, b: 0, l: 0 };
let bg = null;
const SP = {};

function makeLayer(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.ceil(w * DPR)); c.height = Math.max(1, Math.ceil(h * DPR));
  const x = c.getContext('2d'); x.setTransform(DPR, 0, 0, DPR, 0, 0);
  return { c, x, w, h };
}

// ---------------------------------------------------------------- audio (all synthesised, original)
function midi(n) { return 440 * Math.pow(2, (n - 69) / 12); }
function makeNoise(ac) {
  const len = Math.max(1, ac.sampleRate | 0), b = ac.createBuffer(1, len, ac.sampleRate), d = b.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  return b;
}
function sfxBus(ac, dest, level) {
  const out = ac.createGain(); out.gain.value = level;
  const comp = ac.createDynamicsCompressor();
  comp.threshold.value = -14; comp.knee.value = 12; comp.ratio.value = 6; comp.attack.value = 0.003; comp.release.value = 0.12;
  out.connect(comp); comp.connect(dest);
  return out;
}
function musBus(ac, dest) {
  const out = ac.createGain(); out.gain.value = 0;
  const lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 5200; lp.Q.value = 0.55;
  const comp = ac.createDynamicsCompressor();
  // Gentle glue only — a heavy ratio would apply a large makeup boost and spike transients.
  comp.threshold.value = -14; comp.knee.value = 16; comp.ratio.value = 1.6; comp.attack.value = 0.02; comp.release.value = 0.2;
  out.connect(lp); lp.connect(comp); comp.connect(dest);
  return out;
}
function envGain(g, t, a, peak, d) {
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + Math.max(0.001, a));
  g.gain.exponentialRampToValueAtTime(0.0001, t + a + d);
}
function toneTo(ac, dest, type, f0, f1, t, a, d, peak) {
  const o = ac.createOscillator(); o.type = type; o.frequency.setValueAtTime(f0, t);
  if (f1 && f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + a + d);
  const g = ac.createGain(); envGain(g, t, a, peak, d); o.connect(g); g.connect(dest);
  o.start(t); o.stop(t + a + d + 0.05);
}
function hissTo(ac, noise, dest, type, f0, f1, q, t, a, d, peak) {
  const s = ac.createBufferSource(); s.buffer = noise;
  const f = ac.createBiquadFilter(); f.type = type; f.frequency.setValueAtTime(f0, t); f.frequency.exponentialRampToValueAtTime(f1, t + a + d); f.Q.value = q;
  const g = ac.createGain(); envGain(g, t, a, peak, d); s.connect(f); f.connect(g); g.connect(dest);
  const off = (noise.length && ac.sampleRate) ? Math.random() * 0.4 : 0;
  s.start(t, off); s.stop(t + a + d + 0.05);
}

/* Gentle fruit-slice 'swish': soft, airy filtered noise only (no tones, no metallic ring).
   A warm bandpass sweeps lightly up then back down over ~220 ms, with a soft attack and
   release and a low gain. A gentle lowpass keeps it warm rather than hissy. */
function playSlice(ac, noise, dest, t) {
  const k = 0.96 + Math.random() * 0.08;       // slight natural variation between swishes
  const dur = 0.21 + Math.random() * 0.03;     // ~210-240 ms (within 150-250 ms)
  const src = ac.createBufferSource(); src.buffer = noise;
  const bp = ac.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 0.75;
  bp.frequency.setValueAtTime(560 * k, t);
  bp.frequency.exponentialRampToValueAtTime(1450 * k, t + dur * 0.45);
  bp.frequency.exponentialRampToValueAtTime(700 * k, t + dur);
  const warm = ac.createBiquadFilter(); warm.type = 'lowpass'; warm.frequency.value = 2400; warm.Q.value = 0.5;
  // raised-cosine-like envelope drawn with short linear segments: soft attack, gentle swell, soft release
  const g = ac.createGain();
  const peak = 0.15;
  const shape = [[0, 0], [0.12, 0.18], [0.26, 0.62], [0.4, 1], [0.55, 0.86], [0.72, 0.5], [0.86, 0.18], [1, 0]];
  g.gain.setValueAtTime(0, t);
  for (let i = 1; i < shape.length; i++) g.gain.linearRampToValueAtTime(peak * shape[i][1], t + dur * shape[i][0]);
  src.connect(bp); bp.connect(warm); warm.connect(g); g.connect(dest);
  const off = Math.random() * 0.4;
  src.start(t, off); src.stop(t + dur + 0.05);
}

function RateGate(gap, maxVoices, win) {
  this.times = [];
  this.try = function (t) {
    this.times = this.times.filter((t0) => t - t0 < win);
    if (this.times.length && t - this.times[this.times.length - 1] < gap) return false;
    if (this.times.length >= maxVoices) return false;
    this.times.push(t); return true;
  };
}

function musicNoise(ac) {
  if (musicNoise.ac !== ac) { musicNoise.buf = makeNoise(ac); musicNoise.ac = ac; }
  return musicNoise.buf;
}
function kickTo(ac, dest, t, peak) {
  const o = ac.createOscillator(); o.type = 'sine';
  o.frequency.setValueAtTime(132, t);
  o.frequency.exponentialRampToValueAtTime(52, t + 0.14);
  const g = ac.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(peak, t + 0.02);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.24);
  o.connect(g); g.connect(dest);
  o.start(t); o.stop(t + 0.28);
}
function snapTo(ac, noise, dest, t, peak) {
  const s = ac.createBufferSource(); s.buffer = noise;
  const bp = ac.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1750; bp.Q.value = 1.15;
  const lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 3400; lp.Q.value = 0.5;
  const g = ac.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(peak, t + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.1);
  const g2 = ac.createGain();
  g2.gain.setValueAtTime(0, t + 0.012);
  g2.gain.linearRampToValueAtTime(peak * 0.5, t + 0.02);
  g2.gain.exponentialRampToValueAtTime(0.0001, t + 0.11);
  s.connect(bp); bp.connect(lp); lp.connect(g); g.connect(dest); lp.connect(g2); g2.connect(dest);
  s.start(t, Math.random() * 0.3); s.stop(t + 0.15);
}
function tickTo(ac, noise, dest, t, peak) {
  const s = ac.createBufferSource(); s.buffer = noise;
  const hp = ac.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 3200;
  const lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 5400;
  const g = ac.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(peak, t + 0.004);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.045);
  s.connect(hp); hp.connect(lp); lp.connect(g); g.connect(dest);
  s.start(t, Math.random() * 0.3); s.stop(t + 0.07);
}
function bassTo(ac, dest, t, freq, dur, peak) {
  const o1 = ac.createOscillator(); o1.type = 'triangle'; o1.frequency.setValueAtTime(freq, t);
  const o2 = ac.createOscillator(); o2.type = 'sine'; o2.frequency.setValueAtTime(freq, t);
  const lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 0.8;
  lp.frequency.setValueAtTime(820, t);
  lp.frequency.exponentialRampToValueAtTime(380, t + Math.max(0.05, dur * 0.75));
  const g = ac.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(peak, t + 0.02);
  g.gain.setValueAtTime(peak * 0.85, t + dur * 0.45);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o1.connect(lp); o2.connect(lp); lp.connect(g); g.connect(dest);
  o1.start(t); o1.stop(t + dur + 0.04); o2.start(t); o2.stop(t + dur + 0.04);
}
function stabTo(ac, dest, t, freqs, dur, peak) {
  const lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2600; lp.Q.value = 0.5;
  const g = ac.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(peak, t + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  for (const f of freqs) {
    const o = ac.createOscillator(); o.type = 'triangle'; o.frequency.setValueAtTime(f, t);
    o.connect(lp); o.start(t); o.stop(t + dur + 0.04);
  }
  lp.connect(g); g.connect(dest);
}
function leadTo(ac, dest, t, freq, dur, peak) {
  const o = ac.createOscillator(); o.type = 'sine'; o.frequency.setValueAtTime(freq, t);
  const o2 = ac.createOscillator(); o2.type = 'triangle'; o2.frequency.setValueAtTime(freq * 2.003, t);
  const g2 = ac.createGain(); g2.gain.value = 0.13;
  const lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 3600; lp.Q.value = 0.5;
  const g = ac.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(peak, t + 0.018);
  g.gain.setValueAtTime(Math.max(0.0002, peak * 0.8), t + dur * 0.55);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g); o2.connect(g2); g2.connect(g); g.connect(lp); lp.connect(dest);
  o.start(t); o.stop(t + dur + 0.05); o2.start(t); o2.stop(t + dur + 0.05);
}
function pluckLeadTo(ac, dest, t, freq, dur, peak) {
  const o = ac.createOscillator(); o.type = 'sine'; o.frequency.setValueAtTime(freq, t);
  o.frequency.exponentialRampToValueAtTime(freq * 0.99, t + dur);
  const o2 = ac.createOscillator(); o2.type = 'triangle'; o2.frequency.setValueAtTime(freq * 2, t);
  const g2 = ac.createGain(); g2.gain.value = 0.12;
  const lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 3000;
  const g = ac.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(peak, t + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g); o2.connect(g2); g2.connect(g); g.connect(lp); lp.connect(dest);
  o.start(t); o.stop(t + dur + 0.04); o2.start(t); o2.stop(t + dur + 0.04);
}
function padTo(ac, dest, t, freq, dur, peak) {
  const o = ac.createOscillator(); o.type = 'sine'; o.frequency.setValueAtTime(freq, t);
  const g = ac.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(peak, t + 0.08);
  g.gain.setValueAtTime(peak, t + dur - 0.1);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g); g.connect(dest);
  o.start(t); o.stop(t + dur + 0.05);
}

/* Poppy, bouncy picnic tune: 126 BPM, major-pentatonic hook with call-and-response,
   a soft kick/snap groove, a bouncing bass, and light chord stabs. Kept gentle for a
   five-year-old — no lyrics, no harsh highs, no sharp transients. */
function playMusicBar(ac, dest, t0, bar) {
  const b = ((bar % 8) + 8) % 8, beat = MUSIC_BAR / 4, eighth = beat / 2, six = beat / 4;
  const noise = musicNoise(ac);
  const root = [48, 43, 45, 41, 48, 43, 41, 48][b];
  const fifth = root + 7, oct = root + 12;
  const chord = [[60, 64, 67], [59, 62, 67], [57, 60, 64], [53, 57, 60], [60, 64, 67], [59, 62, 67], [53, 57, 60], [60, 64, 67]][b];
  padTo(ac, dest, t0, midi(root + 12), MUSIC_BAR, 0.012);
  padTo(ac, dest, t0, midi(fifth + 12), MUSIC_BAR, 0.008);
  kickTo(ac, dest, t0, 0.15);
  kickTo(ac, dest, t0 + beat * 2, 0.13);
  if (b % 2) kickTo(ac, dest, t0 + beat * 3.5, 0.09);
  snapTo(ac, noise, dest, t0 + beat, 0.055);
  snapTo(ac, noise, dest, t0 + beat * 3, 0.055);
  for (let i = 0; i < 8; i++) tickTo(ac, noise, dest, t0 + i * eighth, i % 2 ? 0.026 : 0.015);
  const bass = [root, 0, 0, root, fifth, 0, root, oct];
  if (b === 3 || b === 7) bass[5] = fifth;
  bass.forEach((n, i) => { if (!n) return; const long = i === 0; bassTo(ac, dest, t0 + i * eighth, midi(n), eighth * (long ? 0.88 : 0.62), long ? 0.11 : 0.09); });
  stabTo(ac, dest, t0 + eighth, chord.map(midi), eighth * 0.85, 0.05);
  stabTo(ac, dest, t0 + beat * 2 + eighth, chord.map(midi), eighth * 0.85, 0.045);
  if (b === 3 || b === 7) {
    const arp = [chord[0], chord[1], chord[2], chord[0] + 12];
    arp.forEach((n, i) => pluckLeadTo(ac, dest, t0 + beat * 2 + i * six * 2, midi(n), eighth * 0.9, 0.04));
  }
  const hook = [
    [76, 79, 81, 79, 76, 0, 74, 72],
    [79, 81, 84, 81, 79, 76, 74, 0],
    [76, 79, 81, 79, 76, 0, 74, 72],
    [74, 76, 79, 76, 74, 72, 67, 0],
    [76, 79, 81, 84, 81, 79, 76, 0],
    [74, 76, 79, 81, 79, 76, 74, 0],
    [76, 0, 79, 81, 84, 81, 79, 76],
    [79, 76, 74, 72, 74, 76, 79, 72]
  ][b];
  const resp = b % 2 === 1;
  hook.forEach((n, i) => {
    if (!n) return;
    const dur = eighth * (hook[i + 1] === 0 ? 1.55 : 0.92);
    if (resp) pluckLeadTo(ac, dest, t0 + i * eighth, midi(n), dur, 0.08);
    else leadTo(ac, dest, t0 + i * eighth, midi(n), dur, 0.10);
  });
}

const Snd = {
  ac: null, out: null, musGain: null, noise: null,
  muted: lsGet(MUTE_KEY, '0') === '1',
  musicOff: lsGet(MUSIC_KEY, '0') === '1',
  musicPaused: false, unlocked: false, last: {}, sliceGate: new RateGate(SLICE_GAP, SLICE_VOICES, SLICE_VOICE_WIN),
  musNext: 0, musBar: 0,
  unlock() {
    try {
      if (!this.ac) {
        const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
        this.ac = new AC();
        this.out = sfxBus(this.ac, this.ac.destination, this.muted ? 0 : 0.7);
        this.musGain = musBus(this.ac, this.ac.destination);
        this.noise = makeNoise(this.ac);
        const s = this.ac.createBufferSource(); s.buffer = this.ac.createBuffer(1, 1, 22050); s.connect(this.ac.destination); s.start(0);
      }
      const start = () => { this.unlocked = true; this.applyMusicGain(); };
      if (this.ac.state === 'suspended') this.ac.resume().then(start, start);
      else start();
    } catch (e) { /* no audio */ }
  },
  setMuted(m) {
    this.muted = m; lsSet(MUTE_KEY, m ? '1' : '0');
    if (this.out && this.ac) this.out.gain.setTargetAtTime(m ? 0 : 0.7, this.ac.currentTime, 0.02);
  },
  setMusicOff(off) {
    this.musicOff = off; lsSet(MUSIC_KEY, off ? '1' : '0');
    this.applyMusicGain();
  },
  setMusicPaused(p) {
    this.musicPaused = p;
    if (p && this.ac) this.musNext = 0;
    this.applyMusicGain();
  },
  applyMusicGain() {
    if (!this.musGain || !this.ac) return;
    const on = this.unlocked && !this.musicOff && !this.musicPaused;
    const target = on ? MUSIC_LEVEL : 0;
    const now = this.ac.currentTime;
    try { this.musGain.gain.cancelScheduledValues(now); } catch (e) {}
    this.musGain.gain.value = target;
    if (on && this.musNext < now) this.musNext = now + 0.06;
  },
  musicLive() { return !!(this.unlocked && !this.musicOff && !this.musicPaused && this.ac); },
  tickMusic() {
    if (!this.ac || this.ac.state !== 'running') return;
    if (this.unlocked && !this.musicOff && !this.musicPaused && this.musGain && this.musGain.gain.value < MUSIC_LEVEL * 0.5)
      this.applyMusicGain();
    if (!this.musicLive()) return;
    const now = this.ac.currentTime;
    if (this.musNext < now) this.musNext = now + 0.02;
    let guard = 0;
    while (this.musNext < now + 2.4 && guard++ < 8) {
      playMusicBar(this.ac, this.musGain, this.musNext, this.musBar++);
      this.musNext += MUSIC_BAR;
    }
  },
  ok(name, gap) {
    if (!this.ac || this.muted || this.ac.state !== 'running') return false;
    const n = this.ac.currentTime; if (this.last[name] && n - this.last[name] < gap) return false;
    this.last[name] = n; return true;
  },
  env(g, t, a, peak, d) { envGain(g, t, a, peak, d); },
  tone(type, f0, f1, t, a, d, peak) { toneTo(this.ac, this.out, type, f0, f1, t, a, d, peak); },
  hiss(type, f0, f1, q, t, a, d, peak) { hissTo(this.ac, this.noise, this.out, type, f0, f1, q, t, a, d, peak); },
  slice() {
    if (!this.ac || this.muted || this.ac.state !== 'running') return false;
    const t = this.ac.currentTime;
    if (!this.sliceGate.try(t)) return false;
    playSlice(this.ac, this.noise, this.out, t);
    return true;
  },
  combo(n) { if (!this.ok('combo', 0.05)) return; const t = this.ac.currentTime; const sc = [523.25, 659.25, 783.99, 1046.5, 1318.5, 1568, 2093];
    const m = Math.min(n, 7); for (let i = 0; i < m; i++) { const f = sc[i]; this.tone('triangle', f, f, t + i * 0.06, 0.01, 0.35, 0.11); this.tone('sine', f * 2, f * 2, t + i * 0.06, 0.01, 0.22, 0.035); } },
  bonus() { if (!this.ok('bonus', 0.1)) return; const t = this.ac.currentTime; const sc = [784, 988, 1175, 1568, 1976, 2349, 3136];
    sc.forEach((f, i) => this.tone('sine', f, f, t + i * 0.045, 0.006, 0.3, 0.09)); this.hiss('highpass', 5000, 9000, 0.5, t, 0.05, 0.5, 0.05); },
  poof() { if (!this.ok('poof', 0.08)) return; const t = this.ac.currentTime;
    this.hiss('lowpass', 1200, 240, 0.7, t, 0.03, 0.42, 0.22); this.tone('sine', 220, 120, t, 0.02, 0.28, 0.07); },
  pfft() { if (!this.ok('pfft', 0.12)) return; const t = this.ac.currentTime;
    this.hiss('bandpass', 1600, 420, 0.8, t, 0.012, 0.16, 0.055); this.tone('sine', 300, 150, t, 0.008, 0.12, 0.02); },
  lose() { if (!this.ok('lose', 0.25)) return; const t = this.ac.currentTime;
    this.tone('sine', 494, 494, t, 0.01, 0.17, 0.09); this.tone('sine', 392, 392, t + 0.15, 0.01, 0.28, 0.09); },
  round() { if (!this.ok('round', 0.3)) return; const t = this.ac.currentTime;
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => this.tone('triangle', f, f, t + i * 0.09, 0.01, 0.3, 0.09)); },
  tap() { if (!this.ok('tap', 0.06)) return; const t = this.ac.currentTime; this.tone('sine', 700, 1200, t, 0.005, 0.09, 0.1); },
  over() { if (!this.ok('over', 0.5)) return; const t = this.ac.currentTime;
    [659.25, 587.33, 523.25, 659.25, 783.99].forEach((f, i) => this.tone('triangle', f, f, t + i * 0.13, 0.01, 0.35, 0.08)); },
  toss() { if (!this.ok('toss', 0.25)) return; const t = this.ac.currentTime; this.hiss('bandpass', 350, 900, 1.5, t, 0.06, 0.16, 0.035); }
};

window.__PicnicAudio = {
  makeNoise, sfxBus, musBus, playSlice, playMusicBar, RateGate, MUSIC_BAR, MUSIC_LEVEL, SLICE_GAP, SLICE_VOICES, SLICE_VOICE_WIN
};

// ---------------------------------------------------------------- fruit art (drawn in code)
const FRUIT = {
  apple:      { light: '#ff8a7a', skin: '#ea3a32', dark: '#b4201f', line: '#9c1b1b', flesh: '#fff7dc', flesh2: '#ffe9a8', juice: ['#ff5a52', '#ff8a7a', '#ffd0c4'], face: [0, 0.1, 0.9] },
  orange:     { light: '#ffd27a', skin: '#ff9a1f', dark: '#e06a00', line: '#c45a00', flesh: '#ffcf5c', flesh2: '#ff9f1c', juice: ['#ffa21f', '#ffc95c', '#fff0b0'], face: [0, 0.08, 0.9] },
  strawberry: { light: '#ff8aa0', skin: '#f2334f', dark: '#b8172f', line: '#a3142a', flesh: '#ffd6dc', flesh2: '#ff6f86', juice: ['#ff3b5c', '#ff7a90', '#ffd0d8'], face: [0, 0.15, 0.85] },
  banana:     { light: '#fff6a8', skin: '#ffd93b', dark: '#e9b100', line: '#c99400', flesh: '#fffbe0', flesh2: '#fff0a8', juice: ['#ffe36b', '#fff3b0', '#ffffff'], face: [-0.28, 0.12, 0.62] },
  pear:       { light: '#e8ff9a', skin: '#a9dc3c', dark: '#6fae1c', line: '#5a9418', flesh: '#fbffe0', flesh2: '#e9f7a8', juice: ['#d8f06a', '#eefaa8', '#ffffff'], face: [0, 0.32, 0.8] },
  melon:      { light: '#9be86a', skin: '#3fae3a', dark: '#22802a', line: '#1b6b22', flesh: '#ff6b7d', flesh2: '#ff4561', juice: ['#ff5a6e', '#ff8a98', '#ffd0d6'], face: [0, 0.08, 0.95] },
  plum:       { light: '#d59cff', skin: '#9b4fe0', dark: '#6a26b0', line: '#5a1f99', flesh: '#ffe68a', flesh2: '#ffc64a', juice: ['#b46cff', '#d9a8ff', '#ffe68a'], face: [0, 0.1, 0.9] },
  bonus:      { light: '#fffbe0', skin: '#ffd23f', dark: '#f0a000', line: '#d98a00', flesh: '#fff6c2', flesh2: '#ffd23f', juice: ['#ffd23f', '#ff7ad9', '#7ae0ff', '#9cff7a', '#ffffff'], face: [0, 0.12, 0.9] }
};
const FRUIT_TYPES = ['apple', 'orange', 'strawberry', 'banana', 'pear', 'melon', 'plum'];

function fruitPath(c, type, r) {
  c.beginPath();
  switch (type) {
    case 'apple': case 'bonus':
      c.moveTo(0, -r * 0.62);
      c.bezierCurveTo(r * 0.45, -r * 1.05, r * 1.1, -r * 0.7, r * 1.0, -r * 0.05);
      c.bezierCurveTo(r * 0.95, r * 0.65, r * 0.5, r * 1.0, r * 0.18, r * 0.95);
      c.quadraticCurveTo(0, r * 0.86, -r * 0.18, r * 0.95);
      c.bezierCurveTo(-r * 0.5, r * 1.0, -r * 0.95, r * 0.65, -r * 1.0, -r * 0.05);
      c.bezierCurveTo(-r * 1.1, -r * 0.7, -r * 0.45, -r * 1.05, 0, -r * 0.62);
      break;
    case 'strawberry':
      c.moveTo(0, -r * 0.72);
      c.bezierCurveTo(r * 0.6, -r * 1.0, r * 1.05, -r * 0.62, r * 0.97, -r * 0.1);
      c.bezierCurveTo(r * 0.88, r * 0.45, r * 0.38, r * 0.98, 0, r * 1.06);
      c.bezierCurveTo(-r * 0.38, r * 0.98, -r * 0.88, r * 0.45, -r * 0.97, -r * 0.1);
      c.bezierCurveTo(-r * 1.05, -r * 0.62, -r * 0.6, -r * 1.0, 0, -r * 0.72);
      break;
    case 'pear':
      c.moveTo(0, -r * 0.98);
      c.bezierCurveTo(r * 0.36, -r * 0.98, r * 0.46, -r * 0.6, r * 0.52, -r * 0.3);
      c.bezierCurveTo(r * 0.6, -r * 0.05, r * 1.0, r * 0.2, r * 0.96, r * 0.58);
      c.bezierCurveTo(r * 0.92, r * 0.98, r * 0.45, r * 1.08, 0, r * 1.08);
      c.bezierCurveTo(-r * 0.45, r * 1.08, -r * 0.92, r * 0.98, -r * 0.96, r * 0.58);
      c.bezierCurveTo(-r * 1.0, r * 0.2, -r * 0.6, -r * 0.05, -r * 0.52, -r * 0.3);
      c.bezierCurveTo(-r * 0.46, -r * 0.6, -r * 0.36, -r * 0.98, 0, -r * 0.98);
      break;
    case 'banana':
      c.moveTo(-r * 0.82, -r * 0.78);
      c.quadraticCurveTo(-r * 1.0, r * 1.05, r * 1.0, r * 0.32);
      c.quadraticCurveTo(r * 1.08, r * 0.12, r * 0.9, r * 0.04);
      c.quadraticCurveTo(-r * 0.2, r * 0.38, -r * 0.48, -r * 0.82);
      c.quadraticCurveTo(-r * 0.62, -r * 0.95, -r * 0.82, -r * 0.78);
      break;
    case 'melon':
      c.ellipse(0, 0, r * 1.08, r * 0.96, 0, 0, TAU);
      break;
    default:
      c.arc(0, 0, r, 0, TAU);
  }
  c.closePath();
}

function drawFace(c, x, y, s, grumpy) {
  c.save(); c.translate(x, y);
  c.fillStyle = '#2b1a12';
  c.beginPath(); c.ellipse(-s * 0.3, -s * 0.02, s * 0.12, s * 0.15, 0, 0, TAU); c.fill();
  c.beginPath(); c.ellipse(s * 0.3, -s * 0.02, s * 0.12, s * 0.15, 0, 0, TAU); c.fill();
  c.fillStyle = '#fff';
  c.beginPath(); c.arc(-s * 0.26, -s * 0.08, s * 0.045, 0, TAU); c.fill();
  c.beginPath(); c.arc(s * 0.34, -s * 0.08, s * 0.045, 0, TAU); c.fill();
  c.strokeStyle = '#2b1a12'; c.lineCap = 'round'; c.lineWidth = s * 0.075;
  if (grumpy) {
    c.beginPath(); c.moveTo(-s * 0.46, -s * 0.3); c.lineTo(-s * 0.16, -s * 0.2); c.stroke();
    c.beginPath(); c.moveTo(s * 0.46, -s * 0.3); c.lineTo(s * 0.16, -s * 0.2); c.stroke();
    c.beginPath(); c.arc(0, s * 0.42, s * 0.17, Math.PI * 1.2, Math.PI * 1.8); c.stroke();
  } else {
    c.fillStyle = 'rgba(255,120,150,0.55)';
    c.beginPath(); c.ellipse(-s * 0.52, s * 0.2, s * 0.13, s * 0.08, 0, 0, TAU); c.fill();
    c.beginPath(); c.ellipse(s * 0.52, s * 0.2, s * 0.13, s * 0.08, 0, 0, TAU); c.fill();
    c.fillStyle = '#7a2d1c';
    c.beginPath(); c.moveTo(-s * 0.2, s * 0.15); c.quadraticCurveTo(0, s * 0.48, s * 0.2, s * 0.15); c.quadraticCurveTo(0, s * 0.24, -s * 0.2, s * 0.15); c.fill();
  }
  c.restore();
}

function leaf(c, x, y, len, ang) {
  c.save(); c.translate(x, y); c.rotate(ang);
  c.beginPath(); c.moveTo(0, 0); c.quadraticCurveTo(len * 0.5, -len * 0.42, len, 0); c.quadraticCurveTo(len * 0.5, len * 0.42, 0, 0); c.closePath();
  c.fillStyle = '#5cc23a'; c.fill(); c.lineWidth = len * 0.08; c.strokeStyle = '#2f8a22'; c.stroke();
  c.beginPath(); c.moveTo(len * 0.1, 0); c.lineTo(len * 0.85, 0); c.lineWidth = len * 0.05; c.stroke();
  c.restore();
}

function starPath(c, x, y, ro, ri, n, rot) {
  c.beginPath();
  for (let i = 0; i < n * 2; i++) { const rr = i % 2 ? ri : ro, a = rot + (i * Math.PI) / n - Math.PI / 2; c.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr); }
  c.closePath();
}

function fruitTexture(c, type, r) {
  const rng = mulberry(type.length * 97 + 3);
  if (type === 'strawberry') {
    c.fillStyle = '#ffe680';
    for (let yy = -0.5; yy < 0.95; yy += 0.24) for (let xx = -0.9; xx < 0.95; xx += 0.26) {
      const ox = xx + ((Math.round(yy * 10) % 2) ? 0.13 : 0); c.beginPath(); c.ellipse(ox * r, yy * r, r * 0.035, r * 0.055, 0, 0, TAU); c.fill(); }
  } else if (type === 'orange') {
    c.fillStyle = 'rgba(180,70,0,0.18)';
    for (let i = 0; i < 40; i++) { c.beginPath(); c.arc((rng() * 2 - 1) * r, (rng() * 2 - 1) * r, r * 0.03, 0, TAU); c.fill(); }
  } else if (type === 'melon') {
    c.strokeStyle = 'rgba(20,90,25,0.85)'; c.lineWidth = r * 0.15; c.lineCap = 'round';
    for (let i = -3; i <= 3; i++) { c.beginPath(); const x0 = i * r * 0.32;
      for (let k = 0; k <= 12; k++) { const yy = -r + (k / 12) * 2 * r; const xx = x0 * Math.cos(yy / r * 0.9) + Math.sin(k * 1.7) * r * 0.04; k ? c.lineTo(xx, yy) : c.moveTo(xx, yy); } c.stroke(); }
  } else if (type === 'pear') {
    c.fillStyle = 'rgba(110,80,20,0.22)';
    for (let i = 0; i < 26; i++) { c.beginPath(); c.arc((rng() * 2 - 1) * r, (rng() * 1.6 - 0.4) * r, r * 0.025, 0, TAU); c.fill(); }
  } else if (type === 'banana') {
    c.strokeStyle = 'rgba(170,120,0,0.35)'; c.lineWidth = r * 0.05;
    c.beginPath(); c.moveTo(-r * 0.66, -r * 0.72); c.quadraticCurveTo(-r * 0.62, r * 0.6, r * 0.95, r * 0.18); c.stroke();
  } else if (type === 'plum') {
    c.strokeStyle = 'rgba(70,20,120,0.35)'; c.lineWidth = r * 0.05;
    c.beginPath(); c.moveTo(r * 0.05, -r * 0.9); c.quadraticCurveTo(r * 0.35, 0, r * 0.05, r * 0.95); c.stroke();
  } else if (type === 'bonus') {
    const hues = ['#ff7ad9', '#ffb347', '#fff36b', '#8dff7a', '#7ae0ff', '#b88cff'];
    c.globalAlpha = 0.42; c.lineWidth = r * 0.26;
    for (let i = -4; i <= 4; i++) { c.strokeStyle = hues[(i + 8) % hues.length]; c.beginPath(); c.moveTo(-r * 1.4 + i * r * 0.3, r * 1.2); c.lineTo(r * 0.2 + i * r * 0.3, -r * 1.2); c.stroke(); }
    c.globalAlpha = 1;
  }
}

function fruitTop(c, type, r) {
  if (type === 'apple' || type === 'bonus') {
    c.strokeStyle = '#7a4a1e'; c.lineWidth = r * 0.1; c.lineCap = 'round';
    c.beginPath(); c.moveTo(0, -r * 0.56); c.quadraticCurveTo(r * 0.02, -r * 0.85, r * 0.14, -r * 1.0); c.stroke();
    leaf(c, r * 0.1, -r * 0.86, r * 0.55, -0.45);
  } else if (type === 'orange') {
    c.fillStyle = '#7a4a1e'; c.beginPath(); c.arc(0, -r * 0.95, r * 0.07, 0, TAU); c.fill();
    leaf(c, r * 0.02, -r * 0.97, r * 0.48, -0.35);
  } else if (type === 'plum') {
    c.strokeStyle = '#6b3d16'; c.lineWidth = r * 0.08; c.lineCap = 'round';
    c.beginPath(); c.moveTo(0, -r * 0.9); c.lineTo(r * 0.08, -r * 1.12); c.stroke();
    leaf(c, r * 0.06, -r * 1.02, r * 0.42, -0.2);
  } else if (type === 'strawberry') {
    c.save(); c.translate(0, -r * 0.7); c.scale(1, 0.55);
    starPath(c, 0, 0, r * 0.55, r * 0.2, 6, 0.25); c.fillStyle = '#4cb82e'; c.fill(); c.lineWidth = r * 0.07; c.strokeStyle = '#2b7d1d'; c.stroke();
    c.restore();
    c.strokeStyle = '#2b7d1d'; c.lineWidth = r * 0.09; c.lineCap = 'round';
    c.beginPath(); c.moveTo(0, -r * 0.75); c.lineTo(r * 0.05, -r * 1.0); c.stroke();
  } else if (type === 'pear') {
    c.strokeStyle = '#7a4a1e'; c.lineWidth = r * 0.09; c.lineCap = 'round';
    c.beginPath(); c.moveTo(0, -r * 0.94); c.quadraticCurveTo(r * 0.02, -r * 1.12, r * 0.12, -r * 1.24); c.stroke();
    leaf(c, r * 0.08, -r * 1.12, r * 0.46, -0.3);
  } else if (type === 'melon') {
    c.strokeStyle = '#5a7a1e'; c.lineWidth = r * 0.08; c.lineCap = 'round';
    c.beginPath(); c.moveTo(0, -r * 0.92); c.quadraticCurveTo(r * 0.2, -r * 1.12, r * 0.08, -r * 1.2); c.stroke();
  } else if (type === 'banana') {
    c.fillStyle = '#6b4a1e';
    c.beginPath(); c.arc(-r * 0.66, -r * 0.84, r * 0.11, 0, TAU); c.fill();
    c.beginPath(); c.arc(r * 0.97, r * 0.2, r * 0.07, 0, TAU); c.fill();
  }
}

function drawFruitWhole(c, type, r) {
  const f = FRUIT[type];
  fruitPath(c, type, r);
  const g = c.createRadialGradient(-r * 0.35, -r * 0.4, r * 0.08, 0, 0, r * 1.2);
  g.addColorStop(0, f.light); g.addColorStop(0.55, f.skin); g.addColorStop(1, f.dark);
  c.fillStyle = g; c.fill();
  c.lineJoin = 'round'; c.lineWidth = r * 0.07; c.strokeStyle = f.line; c.stroke();
  c.save(); fruitPath(c, type, r); c.clip(); fruitTexture(c, type, r);
  c.fillStyle = 'rgba(255,255,255,0.6)'; c.beginPath(); c.ellipse(-r * 0.4, -r * 0.42, r * 0.26, r * 0.13, -0.7, 0, TAU); c.fill();
  c.fillStyle = 'rgba(255,255,255,0.85)'; c.beginPath(); c.arc(-r * 0.12, -r * 0.6, r * 0.055, 0, TAU); c.fill();
  c.restore();
  fruitTop(c, type, r);
  drawFace(c, f.face[0] * r, f.face[1] * r, f.face[2] * r, false);
}

function drawFruitCut(c, type, r) {
  const f = FRUIT[type];
  fruitPath(c, type, r); c.fillStyle = f.skin; c.fill(); c.lineJoin = 'round'; c.lineWidth = r * 0.07; c.strokeStyle = f.line; c.stroke();
  const inner = (k, fill) => { c.save(); c.scale(k, k); fruitPath(c, type, r); c.restore(); c.fillStyle = fill; c.fill(); };
  if (type === 'melon') { inner(0.9, '#f4ffe8'); }
  const g = c.createRadialGradient(0, 0, r * 0.05, 0, 0, r);
  g.addColorStop(0, f.flesh); g.addColorStop(1, f.flesh2);
  inner(type === 'melon' ? 0.8 : 0.84, g);
  c.save(); c.scale(0.84, 0.84); fruitPath(c, type, r); c.restore(); c.save(); c.clip();
  if (type === 'apple' || type === 'pear') {
    c.fillStyle = '#6b3d16';
    c.beginPath(); c.ellipse(-r * 0.12, r * 0.1, r * 0.06, r * 0.11, 0.3, 0, TAU); c.fill();
    c.beginPath(); c.ellipse(r * 0.12, r * 0.1, r * 0.06, r * 0.11, -0.3, 0, TAU); c.fill();
  } else if (type === 'orange') {
    c.strokeStyle = 'rgba(255,250,220,0.85)'; c.lineWidth = r * 0.05;
    for (let i = 0; i < 10; i++) { const a = (i / 10) * TAU; c.beginPath(); c.moveTo(0, 0); c.lineTo(Math.cos(a) * r, Math.sin(a) * r); c.stroke(); }
    c.fillStyle = '#fff6d8'; c.beginPath(); c.arc(0, 0, r * 0.1, 0, TAU); c.fill();
  } else if (type === 'melon') {
    c.fillStyle = '#2b1a12';
    for (const [sx, sy] of [[-0.4, -0.2], [0, -0.35], [0.4, -0.2], [-0.25, 0.2], [0.25, 0.2], [0, 0.45]]) { c.beginPath(); c.ellipse(sx * r, sy * r, r * 0.045, r * 0.08, 0, 0, TAU); c.fill(); }
  } else if (type === 'strawberry') {
    c.fillStyle = 'rgba(255,255,255,0.7)'; c.beginPath(); c.ellipse(0, r * 0.05, r * 0.2, r * 0.5, 0, 0, TAU); c.fill();
  } else if (type === 'plum') {
    c.fillStyle = '#b8862c'; c.beginPath(); c.ellipse(0, 0, r * 0.22, r * 0.3, 0, 0, TAU); c.fill();
  } else if (type === 'banana') {
    c.fillStyle = 'rgba(170,130,40,0.4)';
    for (let i = 0; i < 6; i++) { const t = i / 5; c.beginPath(); c.arc(lerp(-r * 0.55, r * 0.6, t), lerp(-r * 0.3, r * 0.32, t) + Math.sin(t * 3) * r * 0.12, r * 0.04, 0, TAU); c.fill(); }
  } else if (type === 'bonus') {
    starPath(c, 0, 0, r * 0.45, r * 0.2, 5, 0); c.fillStyle = '#fff'; c.fill();
  }
  c.restore();
  c.fillStyle = 'rgba(255,255,255,0.35)'; c.beginPath(); c.ellipse(-r * 0.3, -r * 0.3, r * 0.22, r * 0.1, -0.7, 0, TAU); c.fill();
}

function cloudBlobs(r) { return [[-0.72, 0.15, 0.48], [-0.28, -0.22, 0.6], [0.34, -0.18, 0.55], [0.76, 0.16, 0.44], [0.02, 0.24, 0.6]].map(([x, y, s]) => [x * r, y * r, s * r]); }
function drawStormCloud(c, r) {
  const blobs = cloudBlobs(r);
  c.lineWidth = r * 0.14; c.strokeStyle = '#6b7383';
  for (const [x, y, s] of blobs) { c.beginPath(); c.arc(x, y, s, 0, TAU); c.stroke(); }
  const g = c.createLinearGradient(0, -r * 0.8, 0, r * 0.8); g.addColorStop(0, '#d4d9e2'); g.addColorStop(1, '#8e97a8');
  c.fillStyle = g; for (const [x, y, s] of blobs) { c.beginPath(); c.arc(x, y, s, 0, TAU); c.fill(); }
  c.fillStyle = 'rgba(255,255,255,0.45)'; c.beginPath(); c.ellipse(-r * 0.35, -r * 0.5, r * 0.25, r * 0.1, -0.3, 0, TAU); c.fill();
  drawFace(c, 0, r * 0.06, r * 0.78, true);
}
function drawWhiteCloud(c, r) {
  const blobs = cloudBlobs(r);
  c.fillStyle = 'rgba(190,225,250,0.9)'; for (const [x, y, s] of blobs) { c.beginPath(); c.arc(x, y + r * 0.08, s, 0, TAU); c.fill(); }
  c.fillStyle = '#ffffff'; for (const [x, y, s] of blobs) { c.beginPath(); c.arc(x, y, s, 0, TAU); c.fill(); }
}

// ---- original bomb art (same as the approved mockup) ----
function fuseTip(r) {
  return { x: r * 0.22, y: -r * 1.52 };
}

function drawFuse(c, r) {
  c.lineCap = 'round'; c.lineJoin = 'round';
  const path = () => {
    c.beginPath();
    c.moveTo(0, -r * 0.9);
    c.bezierCurveTo(r * 0.28, -r * 1.02, r * 0.34, -r * 1.18, r * 0.12, -r * 1.32);
    c.bezierCurveTo(-r * 0.08, -r * 1.44, r * 0.06, -r * 1.5, r * 0.22, -r * 1.52);
  };
  path(); c.strokeStyle = '#5a3a16'; c.lineWidth = r * 0.16; c.stroke();
  path(); c.strokeStyle = '#d9a85c'; c.lineWidth = r * 0.1; c.stroke();
  path(); c.strokeStyle = '#f0c97a'; c.lineWidth = r * 0.045; c.stroke();
  // little winding dashes along the fuse
  c.strokeStyle = 'rgba(90,50,16,0.45)'; c.lineWidth = r * 0.035;
  for (const [x, y, a] of [[0.06, -1.0, 0.7], [0.22, -1.16, -0.4], [0.04, -1.34, 0.9], [0.16, -1.46, -0.2]]) {
    c.beginPath();
    c.moveTo(x * r - Math.cos(a) * r * 0.07, y * r - Math.sin(a) * r * 0.07);
    c.lineTo(x * r + Math.cos(a) * r * 0.07, y * r + Math.sin(a) * r * 0.07);
    c.stroke();
  }
}

function drawFlame(c, x, y, s, t) {
  const flick = 0.88 + Math.sin(t * 17.3) * 0.1 + Math.sin(t * 29.1) * 0.07;
  const lean = Math.sin(t * 9.7) * 0.2;
  c.save(); c.translate(x, y); c.rotate(lean); c.scale(1, flick);
  const glow = c.createRadialGradient(0, -s * 0.25, s * 0.1, 0, -s * 0.2, s * 1.8);
  glow.addColorStop(0, 'rgba(255,230,120,0.75)'); glow.addColorStop(0.45, 'rgba(255,160,50,0.28)'); glow.addColorStop(1, 'rgba(255,140,40,0)');
  c.fillStyle = glow; c.beginPath(); c.arc(0, -s * 0.25, s * 1.8, 0, TAU); c.fill();
  // outer peach teardrop
  const tear = (sx, sy, top) => {
    c.beginPath();
    c.moveTo(0, sy);
    c.bezierCurveTo(sx, sy * 0.3, sx * 0.85, -top * 0.45, 0, -top);
    c.bezierCurveTo(-sx * 0.85, -top * 0.45, -sx, sy * 0.3, 0, sy);
    c.closePath();
  };
  tear(s * 0.72, s * 0.4, s * 1.25); c.fillStyle = '#ff8a33'; c.fill();
  tear(s * 0.46, s * 0.28, s * 0.88); c.fillStyle = '#ffd24a'; c.fill();
  c.fillStyle = '#fff8dc'; c.beginPath(); c.ellipse(0, s * 0.02, s * 0.18, s * 0.32, 0, 0, TAU); c.fill();
  c.restore();
  // sparkles around the tip
  const sparks = [
    [1.15, -0.55, 0.22], [-0.95, -0.7, 0.16], [0.35, -1.45, 0.18], [-0.55, -1.15, 0.12]
  ];
  for (let i = 0; i < sparks.length; i++) {
    const [sx, sy, ss] = sparks[i];
    const k = 0.7 + 0.3 * Math.sin(t * 14 + i * 1.7);
    starPath(c, x + sx * s, y + sy * s, s * ss * k, s * ss * 0.4 * k, 4, t * 3 + i);
    c.fillStyle = i % 2 ? '#fff7a0' : '#ffffff';
    c.fill();
  }
}

function drawSleepyFace(c, x, y, s) {
  c.save(); c.translate(x, y);
  c.fillStyle = 'rgba(255,130,155,0.42)';
  c.beginPath(); c.ellipse(-s * 0.5, s * 0.22, s * 0.15, s * 0.09, 0, 0, TAU); c.fill();
  c.beginPath(); c.ellipse(s * 0.5, s * 0.22, s * 0.15, s * 0.09, 0, 0, TAU); c.fill();
  // half-lidded eyes: dark almond + a little pupil peeking under a lid
  const eye = (ex, open) => {
    c.save(); c.translate(ex, 0);
    c.fillStyle = '#2b1a12';
    c.beginPath(); c.ellipse(0, s * 0.02, s * 0.2, s * 0.16 * open, 0, 0, TAU); c.fill();
    c.fillStyle = '#fff';
    c.beginPath(); c.ellipse(-s * 0.05, -s * 0.02, s * 0.055, s * 0.04 * open, 0, 0, TAU); c.fill();
    // droopy lid
    c.fillStyle = '#2b1a12';
    c.beginPath();
    c.ellipse(0, -s * 0.04, s * 0.22, s * 0.12, 0, Math.PI, TAU, true);
    c.fill();
    c.strokeStyle = '#2b1a12'; c.lineCap = 'round'; c.lineWidth = s * 0.08;
    c.beginPath(); c.moveTo(-s * 0.2, -s * 0.02); c.quadraticCurveTo(0, s * 0.06, s * 0.2, -s * 0.02); c.stroke();
    c.restore();
  };
  eye(-s * 0.3, 0.7); eye(s * 0.3, 0.55);
  // tiny peaceful smile
  c.strokeStyle = '#2b1a12'; c.lineCap = 'round'; c.lineWidth = s * 0.08;
  c.beginPath(); c.arc(0, s * 0.16, s * 0.2, Math.PI * 0.18, Math.PI * 0.82); c.stroke();
  c.restore();
}

function drawBomb(c, r, t, opts) {
  opts = opts || {};
  const fade = opts.fade == null ? 1 : opts.fade;
  const scale = opts.scale == null ? 1 : opts.scale;
  c.save();
  c.globalAlpha = fade;
  c.scale(scale, scale * (opts.squash || 1));

  // soft contact shadow
  c.fillStyle = 'rgba(20,30,50,0.16)';
  c.beginPath(); c.ellipse(0, r * 0.95, r * 0.72, r * 0.16, 0, 0, TAU); c.fill();

  // fuse first so the collar covers the join
  if (!opts.noFuse) drawFuse(c, r);

  // chunky slightly wide body
  c.beginPath(); c.ellipse(0, r * 0.04, r * 1.02, r * 0.98, 0, 0, TAU);
  const g = c.createRadialGradient(-r * 0.38, -r * 0.38, r * 0.08, r * 0.1, r * 0.15, r * 1.2);
  g.addColorStop(0, '#8b97ae');
  g.addColorStop(0.2, '#55617a');
  g.addColorStop(0.55, '#2e364c');
  g.addColorStop(1, '#161b2a');
  c.fillStyle = g; c.fill();
  c.lineJoin = 'round'; c.lineWidth = r * 0.08; c.strokeStyle = '#0c0f18'; c.stroke();

  // glossy highlights, same language as the fruit
  c.fillStyle = 'rgba(255,255,255,0.4)';
  c.beginPath(); c.ellipse(-r * 0.4, -r * 0.38, r * 0.3, r * 0.14, -0.7, 0, TAU); c.fill();
  c.fillStyle = 'rgba(255,255,255,0.75)';
  c.beginPath(); c.arc(-r * 0.16, -r * 0.52, r * 0.06, 0, TAU); c.fill();

  // brass collar at the top
  c.beginPath(); c.ellipse(0, -r * 0.9, r * 0.2, r * 0.1, 0, 0, TAU);
  const brass = c.createLinearGradient(-r * 0.2, 0, r * 0.2, 0);
  brass.addColorStop(0, '#8a6a28'); brass.addColorStop(0.45, '#efd28a'); brass.addColorStop(1, '#8a6a28');
  c.fillStyle = brass; c.fill();
  c.lineWidth = r * 0.04; c.strokeStyle = '#6a4a16'; c.stroke();

  if (!opts.noFace) drawSleepyFace(c, 0, r * 0.08, r * 0.9);

  c.restore();

  if (!opts.noFlame && !opts.noFuse) {
    const tip = fuseTip(r);
    c.save(); c.globalAlpha = fade; c.scale(scale, scale * (opts.squash || 1));
    drawFlame(c, tip.x, tip.y, r * 0.36, t);
    c.restore();
  }
}

function buildSprites() {
  const s = R * 2.9;
  for (const t of Object.keys(FRUIT)) {
    const whole = makeLayer(s, s); whole.x.translate(s / 2, s / 2); drawFruitWhole(whole.x, t, R);
    const cut = makeLayer(s, s); cut.x.translate(s / 2, s / 2); drawFruitCut(cut.x, t, R);
    SP[t] = { whole, cut };
  }
  const cw = R * 3.3, ch = R * 2.5;
  SP.storm = makeLayer(cw, ch); SP.storm.x.translate(cw / 2, ch / 2); drawStormCloud(SP.storm.x, R);
  const wr = MIN * 0.09; SP.white = makeLayer(wr * 3.3, wr * 2.5); SP.white.x.translate(wr * 1.65, wr * 1.25); drawWhiteCloud(SP.white.x, wr);
}
function blit(L, x, y, scale, rot) {
  if (rot || scale !== 1) { ctx.save(); ctx.translate(x, y); if (rot) ctx.rotate(rot); if (scale !== 1) ctx.scale(scale, scale); ctx.drawImage(L.c, -L.w / 2, -L.h / 2, L.w, L.h); ctx.restore(); }
  else ctx.drawImage(L.c, x - L.w / 2, y - L.h / 2, L.w, L.h);
}

// ---------------------------------------------------------------- background (sunny picnic orchard)
function buildBackground() {
  bg = makeLayer(W, H); const c = bg.x; const rng = mulberry(42);
  const hz = H * 0.6;
  const sky = c.createLinearGradient(0, 0, 0, hz); sky.addColorStop(0, '#3fb4f5'); sky.addColorStop(0.6, '#8fd8ff'); sky.addColorStop(1, '#dff6ff');
  c.fillStyle = '#dff6ff'; c.fillRect(0, 0, W, H); c.fillStyle = sky; c.fillRect(0, 0, W, hz + 4);
  // far hills
  c.fillStyle = '#b4e893'; c.beginPath(); c.moveTo(0, hz + 10);
  for (let x = 0; x <= W + 40; x += 40) c.lineTo(x, hz - Math.sin(x / W * 5 + 1) * H * 0.03 - H * 0.015);
  c.lineTo(W, H); c.lineTo(0, H); c.closePath(); c.fill();
  c.fillStyle = '#8fdc63'; c.beginPath(); c.moveTo(0, hz + H * 0.05);
  for (let x = 0; x <= W + 40; x += 40) c.lineTo(x, hz + H * 0.04 - Math.sin(x / W * 3.4 + 2.2) * H * 0.035);
  c.lineTo(W, H); c.lineTo(0, H); c.closePath(); c.fill();
  const gr = c.createLinearGradient(0, hz + H * 0.06, 0, H); gr.addColorStop(0, '#7ed957'); gr.addColorStop(1, '#4fb33a');
  c.fillStyle = gr; c.beginPath(); c.moveTo(0, hz + H * 0.1);
  for (let x = 0; x <= W + 40; x += 40) c.lineTo(x, hz + H * 0.09 - Math.sin(x / W * 2.2 + 0.4) * H * 0.025);
  c.lineTo(W, H); c.lineTo(0, H); c.closePath(); c.fill();
  // small distant trees
  for (let i = 0; i < 7; i++) { const x = rng() * W, y = hz + H * 0.02 + rng() * H * 0.03, s = MIN * (0.025 + rng() * 0.015);
    c.fillStyle = '#5bb83f'; c.beginPath(); c.arc(x, y - s, s, 0, TAU); c.fill(); c.fillStyle = '#ffb3d1'; c.beginPath(); c.arc(x - s * 0.3, y - s * 1.3, s * 0.25, 0, TAU); c.fill(); }
  // flowers in the grass
  const fl = ['#ffffff', '#ffe066', '#ff9ec7', '#ffffff', '#c9a6ff'];
  for (let i = 0; i < Math.round(W * H / 5000); i++) { const x = rng() * W, y = hz + H * 0.1 + rng() * (H * 0.3); const s = MIN * (0.006 + rng() * 0.006);
    c.fillStyle = fl[(rng() * fl.length) | 0]; for (let k = 0; k < 5; k++) { const a = k / 5 * TAU; c.beginPath(); c.arc(x + Math.cos(a) * s, y + Math.sin(a) * s, s * 0.8, 0, TAU); c.fill(); }
    c.fillStyle = '#ffcc33'; c.beginPath(); c.arc(x, y, s * 0.6, 0, TAU); c.fill(); }
  // blossom trees at both edges
  const tree = (x, s, dir) => {
    c.fillStyle = '#8a5a32'; c.beginPath(); c.moveTo(x - s * 0.12, hz + H * 0.14); c.quadraticCurveTo(x - s * 0.05, hz - s * 0.3, x + dir * s * 0.1, hz - s * 0.7);
    c.lineTo(x + dir * s * 0.22, hz - s * 0.62); c.quadraticCurveTo(x + s * 0.1, hz - s * 0.2, x + s * 0.14, hz + H * 0.14); c.closePath(); c.fill();
    const cy = hz - s * 0.95; const blobs = [];
    for (let i = 0; i < 9; i++) blobs.push([x + dir * s * 0.1 + (rng() - 0.5) * s * 1.1, cy + (rng() - 0.5) * s * 0.7, s * (0.28 + rng() * 0.12)]);
    c.fillStyle = '#3f9e2d'; for (const [bx, by, br] of blobs) { c.beginPath(); c.arc(bx, by + br * 0.15, br, 0, TAU); c.fill(); }
    c.fillStyle = '#5cc53f'; for (const [bx, by, br] of blobs) { c.beginPath(); c.arc(bx, by, br * 0.92, 0, TAU); c.fill(); }
    for (let i = 0; i < 26; i++) { const b = blobs[(rng() * blobs.length) | 0]; const a = rng() * TAU, d = rng() * b[2] * 0.8;
      const px = b[0] + Math.cos(a) * d, py = b[1] + Math.sin(a) * d, ps = s * 0.045;
      c.fillStyle = '#ff9ec7'; for (let k = 0; k < 5; k++) { const aa = k / 5 * TAU; c.beginPath(); c.arc(px + Math.cos(aa) * ps, py + Math.sin(aa) * ps, ps * 0.85, 0, TAU); c.fill(); }
      c.fillStyle = '#fff3a0'; c.beginPath(); c.arc(px, py, ps * 0.5, 0, TAU); c.fill(); }
  };
  const ts = clamp(MIN * 0.34, 110, 270);
  tree(ts * 0.1, ts, 1); tree(W - ts * 0.1, ts, -1);
  // gingham picnic blanket
  const bh = clamp(H * 0.11, 38, 110), top = H - bh;
  c.save(); c.beginPath(); c.moveTo(W * 0.1, top); c.lineTo(W * 0.9, top); c.lineTo(W * 1.06, H + 2); c.lineTo(-W * 0.06, H + 2); c.closePath();
  c.fillStyle = '#fffaf5'; c.fill(); c.clip();
  const sw = clamp(bh * 0.3, 14, 34); c.fillStyle = 'rgba(232,48,64,0.55)';
  for (let x = -sw; x < W + sw; x += sw * 2) c.fillRect(x, top, sw, bh + 4);
  for (let y = top; y < H + 4; y += sw * 2) c.fillRect(0, y, W, sw);
  c.restore();
  c.fillStyle = 'rgba(0,0,0,0.06)'; c.fillRect(W * 0.1, top, W * 0.8, 3);
}

// ---------------------------------------------------------------- game state
const game = {
  state: 'start', score: 0, best: parseInt(lsGet(BEST_KEY, '0'), 10) || 0, lives: 3, round: START_ROUND, toss: 0,
  tossTimer: 0, roundBreak: 0, graceT: 0, endT: 0, overT: 0, newBest: false,
  comboN: 0, comboShow: 0, scoreBump: 0, roundFlash: 0, lifeAnim: [0, 0, 0], startT: 0,
  stats: { sliced: 0, combos: 0, bonus: 0, clouds: 0, bombs: 0, missedFree: 0, missedCost: 0, launched: 0, maxCombo: 0 }
};
let objs = [], pending = [], halves = [], drops = [], stars = [], puffs = [], pops = [], badges = [], confetti = [], fizzles = [];
let shakeT = 0;
const trails = new Map();
let T = 0, timeScale = 1, uid = 0, drifting = [];
const ui = {};

function roundParams(r) {
  return {
    speed: 1 + Math.min(r - 1, 24) * 0.022,
    minFruit: clamp(Math.floor(r * 0.4), 1, 6),
    maxFruit: clamp(1 + Math.floor(r * 0.55), 2, 8),
    gap: Math.max(0.9, 2.1 - (r - 1) * 0.07),
    cloudChance: r < 3 ? 0 : Math.min(0.3 + (r - 3) * 0.05, 0.8),
    maxClouds: r < 3 ? 0 : r < 8 ? 1 : r < 15 ? 2 : 3,
    bonusChance: r < 2 ? 0 : 0.1,
    bombChance: r < 8 ? 0 : Math.min(0.12 + (r - 8) * 0.01, 0.22),
    stagger: r < 5 ? 0 : Math.min(0.08 + (r - 5) * 0.012, 0.25)
  };
}

function launch(kind, type, apexX, apexY, tA) {
  const y0 = H + R * 1.3, h = Math.max(R * 2, y0 - apexY), g = (2 * h) / (tA * tA), vy = -g * tA;
  const x0 = clamp(apexX - rand(-0.12, 0.12) * W, R, W - R), vx = (apexX - x0) / tA;
  const o = { id: ++uid, kind, type, x: x0, y: y0, vx, vy, g, rot: rand(-0.25, 0.25), vr: rand(-1.1, 1.1),
    hit: kind === 'cloud' ? R * 0.9 : kind === 'bomb' ? R * 1.05 : R * 1.2, born: T, seen: false };
  objs.push(o); game.stats.launched++;
  if (kind === 'bomb') game.stats.bombSpawns = (game.stats.bombSpawns || 0) + 1;
  return o;
}

function doToss() {
  const p = roundParams(game.round), n = randi(p.minFruit, p.maxFruit);
  const tA = rand(1.05, 1.25) / p.speed;
  const topY = safe.t + clamp(MIN * 0.2, 70, 170);
  const line = Math.random() < 0.6;
  const baseY = rand(topY + R, Math.max(topY + R * 1.5, H * 0.45));
  let delay = 0;
  for (let i = 0; i < n; i++) {
    const ax = line ? lerp(W * 0.18, W * 0.82, n === 1 ? 0.5 : i / (n - 1)) + rand(-0.03, 0.03) * W : rand(W * 0.15, W * 0.85);
    const ay = line ? baseY + rand(-0.04, 0.04) * H : rand(topY + R, Math.max(topY + R * 2, H * 0.55));
    pending.push({ t: delay, kind: 'fruit', type: pick(FRUIT_TYPES), ax, ay: Math.max(topY, ay), tA: tA * rand(0.96, 1.04) });
    delay += p.stagger * rand(0.5, 1.5);
  }
  if (Math.random() < p.cloudChance) {
    const nc = randi(1, p.maxClouds);
    for (let i = 0; i < nc; i++) pending.push({ t: rand(0, delay + 0.25), kind: 'cloud', type: 'storm', ax: rand(W * 0.2, W * 0.8), ay: rand(topY + R, H * 0.5), tA });
  }
  if (!objs.some((o) => o.kind === 'bonus') && Math.random() < p.bonusChance)
    pending.push({ t: rand(0.1, delay + 0.4), kind: 'bonus', type: 'bonus', ax: rand(W * 0.25, W * 0.75), ay: rand(topY + R, H * 0.4), tA: tA * 1.15 });
  if (p.bombChance > 0 && !objs.some((o) => o.kind === 'bomb') && !pending.some((q) => q.kind === 'bomb') && Math.random() < p.bombChance)
    pending.push({ t: rand(0, delay + 0.3), kind: 'bomb', type: 'bomb', ax: rand(W * 0.25, W * 0.75), ay: rand(topY + R * 1.5, H * 0.46), tA: tA * 1.05 });
  Snd.toss();
}

function resetWorld() {
  objs = []; pending = []; halves = []; drops = []; stars = []; puffs = []; pops = []; badges = []; confetti = []; fizzles = []; trails.clear(); shakeT = 0;
}

function startGame() {
  resetWorld();
  Snd.setMusicPaused(false);
  Object.assign(game, { state: 'play', score: 0, lives: 3, round: START_ROUND, toss: 0, tossTimer: 0.7, roundBreak: 0, graceT: 0,
    endT: 0, overT: 0, newBest: false, comboN: 0, comboShow: 0, scoreBump: 0, roundFlash: 0, lifeAnim: [0, 0, 0], startT: T });
  for (const k of Object.keys(game.stats)) game.stats[k] = 0;
}

function nextRound() {
  game.round++; game.toss = 0; game.roundBreak = 1.1; game.roundFlash = 1;
  if (game.round % 5 === 0 && game.lives < 3) { game.lives++; game.lifeAnim[game.lives - 1] = -1; }
  Snd.round();
  for (let i = 0; i < 14; i++) addStar(ui.sunX || W * 0.8, ui.sunY || H * 0.9, rand(-1, 1) * MIN * 0.5, rand(-1.2, -0.2) * MIN * 0.6, ['#ffd23f', '#fff36b', '#ff9f1c']);
}

function loseLife(x, y) {
  if (game.state !== 'play' || game.graceT > 0) return false;
  game.lives--; game.graceT = 1.6; game.lifeAnim[game.lives] = 1; Snd.lose();
  if (game.lives <= 0) endGame();
  return true;
}

function endGame() {
  game.state = 'ending'; game.endT = 1.3; pending = [];
  for (const tr of trails.values()) finalizeCombo(tr);
}

function finishGame() {
  game.state = 'over'; game.overT = 0;
  if (game.score > game.best) { game.best = game.score; game.newBest = game.score > 0; lsSet(BEST_KEY, game.best); }
  Snd.over();
  if (game.newBest) for (let i = 0; i < 60; i++) addStar(W / 2, H * 0.35, rand(-1, 1) * MIN, rand(-1.5, -0.3) * MIN, ['#ffd23f', '#ff7ad9', '#7ae0ff', '#8dff7a', '#ffffff']);
}

// ---------------------------------------------------------------- particles
function full() { return drops.length + stars.length + puffs.length > MAX_PARTICLES; }
function addStar(x, y, vx, vy, colors, size) { if (full()) return; stars.push({ x, y, vx, vy, s: size || rand(0.12, 0.22) * R, rot: rand(0, TAU), vr: rand(-6, 6), life: 0, max: rand(0.6, 1.0), col: pick(colors) }); }
function splash(o) {
  const f = FRUIT[o.type];
  for (let i = 0; i < 16; i++) { if (full()) break; const a = rand(0, TAU), sp = rand(0.4, 1.6) * R * 4;
    drops.push({ x: o.x, y: o.y, vx: Math.cos(a) * sp + o.vx * 0.3, vy: Math.sin(a) * sp - R * 2, r: rand(0.06, 0.16) * R, life: 0, max: rand(0.5, 0.9), col: pick(f.juice) }); }
  for (let i = 0; i < 6; i++) addStar(o.x, o.y, rand(-1, 1) * R * 5, rand(-1.4, -0.2) * R * 5, ['#ffd23f', '#fff36b', '#ffffff']);
}
function poof(o) {
  for (let i = 0; i < 16; i++) { if (full()) break; const a = rand(0, TAU), sp = rand(0.2, 1) * R * 2;
    puffs.push({ x: o.x + Math.cos(a) * R * 0.4, y: o.y + Math.sin(a) * R * 0.3, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - R * 0.6, r: rand(0.25, 0.5) * R, grow: rand(0.6, 1.2) * R, life: 0, max: rand(0.6, 1.0), col: pick(['#d9dee6', '#eef1f5', '#b9c0cc', '#ffffff']) }); }
  for (let i = 0; i < 6; i++) addStar(o.x, o.y, rand(-1, 1) * R * 3, rand(-1, 0.2) * R * 3, ['#ffe680', '#ffffff', '#c9d7ff'], R * 0.12);
}
const CONFETTI = ['#ff8aa0', '#ffd24a', '#8dff7a', '#7ae0ff', '#d9a8ff', '#ffb347', '#ffffff'];
function fizzle(o) {
  fizzles.push({ x: o.x, y: o.y, rot: o.rot * 0.4, life: 0, max: 0.75 });
  for (let i = 0; i < 10; i++) { if (full()) break; const a = rand(0, TAU), sp = rand(0.6, 1.6) * R * 2;
    puffs.push({ x: o.x + Math.cos(a) * R * 0.9, y: o.y + Math.sin(a) * R * 0.25, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - R * 0.8, r: rand(0.3, 0.5) * R, grow: rand(0.3, 0.6) * R, life: 0, max: rand(0.6, 0.9), col: pick(['#f4efe6', '#e8e4dc', '#d9d6cf', '#c8cdd6', '#f7e7d0']), soft: true }); }
  for (let i = 0; i < 22; i++) { if (full()) break; const a = rand(0, TAU), sp = rand(0.9, 2.0) * R * 2.2;
    confetti.push({ x: o.x, y: o.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - R * 2.5, w: rand(0.2, 0.34) * R, h: rand(0.34, 0.56) * R, rot: rand(0, TAU), vr: rand(-9, 9), sway: rand(0, TAU), life: 0, max: rand(1.0, 1.5), col: pick(CONFETTI) }); }
  for (let i = 0; i < 8; i++) addStar(o.x, o.y, rand(-1, 1) * R * 4, rand(-1.6, -0.2) * R * 4, ['#fff36b', '#ffffff', '#ffd24a'], R * 0.12);
  for (let i = 0; i < 3; i++) { if (full()) break; const a = rand(-0.2, Math.PI + 0.2), sp = rand(0.4, 0.9) * R * 2;
    confetti.push({ x: o.x, y: o.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - R, w: rand(0.3, 0.5) * R, h: rand(0.25, 0.4) * R, rot: rand(0, TAU), vr: rand(-6, 6), sway: 0, life: 0, max: rand(0.7, 1.0), col: '#2b3244', shell: true }); }
}
function cancelCombo(tr) {
  if (tr) {
    if (tr.badge && !tr.badge.done) { const i = badges.indexOf(tr.badge); if (i >= 0) badges.splice(i, 1); }
    tr.n = 0; tr.badge = null; tr.noCombo = true;
  }
  game.comboN = 0; game.comboShow = 0;
}
function addPop(x, y, text, color, size) { pops.push({ x, y, text, color, size: size || clamp(MIN * 0.07, 26, 56), life: 0, max: 0.9 }); if (pops.length > 30) pops.shift(); }

// ---------------------------------------------------------------- slicing
function segDist2(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  let t = l2 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0; t = clamp(t, 0, 1);
  const x = ax + t * dx - px, y = ay + t * dy - py; return x * x + y * y;
}

function slice(o, ang, tr) {
  o.dead = true;
  if (o.kind === 'cloud') { poof(o); Snd.poof(); game.stats.clouds++; loseLife(o.x, o.y); return; }
  if (o.kind === 'bomb') {
    fizzle(o); Snd.pfft(); game.stats.bombs++; shakeT = 0.3;
    cancelCombo(tr);
    game.score = Math.max(0, game.score - 20);
    addPop(o.x, o.y - R * 0.9, '-20', '#ffffff', clamp(MIN * 0.08, 28, 64));
    return;
  }
  const sp = SP[o.type]; const nx = -Math.sin(ang), ny = Math.cos(ang), push = R * 2.2;
  for (const side of [-1, 1]) {
    halves.push({ sp, x: o.x + nx * side * R * 0.08, y: o.y + ny * side * R * 0.08, vx: o.vx * 0.5 + nx * side * push, vy: Math.min(o.vy, 0) * 0.3 + ny * side * push - R * 1.5,
      rot: ang, a0: ang, base: o.rot, vr: side * rand(2, 4), side, life: 0 });
  }
  splash(o);
  if (o.kind === 'bonus') {
    game.score += 50; game.stats.bonus++; addPop(o.x, o.y - R, '+50', '#ffd23f', clamp(MIN * 0.1, 34, 80));
    for (let i = 0; i < 30; i++) addStar(o.x, o.y, rand(-1, 1) * R * 7, rand(-1.5, 0.5) * R * 6, ['#ffd23f', '#ff7ad9', '#7ae0ff', '#8dff7a', '#ffffff']);
    if (game.lives < 3 && game.state === 'play') { game.lives++; game.lifeAnim[game.lives - 1] = -1; }
    Snd.bonus();
  } else {
    game.score += 10; addPop(o.x, o.y - R * 0.6, '+10', '#ffffff'); Snd.slice();
  }
  game.stats.sliced++; game.scoreBump = 1;
  if (tr && !tr.noCombo) {
    tr.n++; tr.last = T; game.comboN = tr.n; game.comboShow = 1.3;
    if (tr.n >= 3) {
      game.stats.maxCombo = Math.max(game.stats.maxCombo, tr.n);
      if (tr.badge && !tr.badge.done) { tr.badge.n = tr.n; tr.badge.life = Math.min(tr.badge.life, 0.2); tr.badge.kick = 1; }
      else { tr.badge = { n: tr.n, life: 0, max: 1.5, kick: 1, x: clamp(o.x, W * 0.3, W * 0.7), y: clamp(o.y, H * 0.3, H * 0.6) }; badges.push(tr.badge); }
      Snd.combo(tr.n);
    }
  }
}

function finalizeCombo(tr) {
  if (tr.n >= 3) {
    const bonus = tr.n * 10; game.score += bonus; game.stats.combos++; game.scoreBump = 1;
    const b = tr.badge; addPop(b ? b.x : W / 2, (b ? b.y : H / 2) + clamp(MIN * 0.12, 40, 100), '+' + bonus, '#ffd23f');
    if (b) b.done = true;
  }
  tr.n = 0; tr.badge = null;
}

function addPoint(tr, x, y) {
  const pts = tr.pts, last = pts[pts.length - 1];
  if (last) {
    const dx = x - last.x, dy = y - last.y; if (dx * dx + dy * dy < 2) return;
    if (game.state === 'play') {
      const ang = Math.atan2(dy, dx);
      for (const o of objs) {
        if (o.dead || o.y - o.hit * 0.5 > H) continue;
        if (segDist2(o.x, o.y, last.x, last.y, x, y) <= o.hit * o.hit) slice(o, ang, tr);
      }
    }
    if (Math.random() < 0.5) addStar(x, y, rand(-1, 1) * R, rand(-1, 1) * R, ['#ffffff', '#fff36b', '#ff9ef0', '#9ef3ff'], rand(0.06, 0.12) * R);
  }
  pts.push({ x, y, t: T }); if (pts.length > 48) pts.shift();
}

// ---------------------------------------------------------------- input
function evPos(e) { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
function hitBtn(b, p) { return b && Math.hypot(p.x - b.x, p.y - b.y) <= b.r * 1.15; }

function handleUI(p) {
  const s = game.state;
  if (hitBtn(ui.music, p)) { Snd.setMusicOff(!Snd.musicOff); Snd.tap(); return true; }
  if (hitBtn(ui.mute, p) && s !== 'play' && s !== 'ending') { Snd.setMuted(!Snd.muted); Snd.tap(); return true; }
  if (s === 'start') { if (hitBtn(ui.play, p)) { Snd.tap(); startGame(); } return true; }
  if (s === 'play') { if (hitBtn(ui.pause, p)) { Snd.tap(); pauseGame(); return true; } return false; }
  if (s === 'paused') {
    if (hitBtn(ui.resume, p)) { Snd.tap(); resumeGame(); }
    else if (hitBtn(ui.restart, p)) { Snd.tap(); startGame(); }
    return true;
  }
  if (s === 'over') { if (game.overT > 0.9 && hitBtn(ui.again, p)) { Snd.tap(); startGame(); } return true; }
  return true;
}
function pauseGame() {
  if (game.state !== 'play') return;
  game.state = 'paused';
  Snd.setMusicPaused(true);
  for (const tr of trails.values()) { finalizeCombo(tr); tr.active = false; }
}
function resumeGame() { if (game.state !== 'paused') return; game.state = 'play'; Snd.setMusicPaused(false); }

canvas.addEventListener('pointerdown', (e) => {
  e.preventDefault(); Snd.unlock();
  const p = evPos(e);
  if (handleUI(p)) return;
  try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
  const old = trails.get(e.pointerId); if (old) finalizeCombo(old);
  trails.set(e.pointerId, { pts: [], active: true, n: 0, last: T, hue: rand(0, 360), badge: null });
  addPoint(trails.get(e.pointerId), p.x, p.y);
  if (trails.size > 8) { for (const [id, tr] of trails) { if (!tr.active) { trails.delete(id); if (trails.size <= 8) break; } } }
}, { passive: false });
canvas.addEventListener('pointermove', (e) => {
  const tr = trails.get(e.pointerId); if (!tr || !tr.active) return;
  e.preventDefault();
  const list = (e.getCoalescedEvents && e.getCoalescedEvents()) || [];
  if (list.length) for (const ce of list) { const p = evPos(ce); addPoint(tr, p.x, p.y); }
  else { const p = evPos(e); addPoint(tr, p.x, p.y); }
}, { passive: false });
function endPointer(e) { Snd.unlock(); const tr = trails.get(e.pointerId); if (tr && tr.active) { tr.active = false; finalizeCombo(tr); } }
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);
canvas.addEventListener('lostpointercapture', endPointer);
document.addEventListener('touchmove', (e) => e.preventDefault(), { passive: false });
document.addEventListener('touchend', () => Snd.unlock(), { passive: true });
['gesturestart', 'gesturechange', 'gestureend', 'dblclick', 'contextmenu', 'selectstart'].forEach((n) => document.addEventListener(n, (e) => e.preventDefault(), { passive: false }));
document.addEventListener('keydown', (e) => { if (e.key === ' ' || e.key === 'Escape' || e.key === 'p') { if (game.state === 'play') pauseGame(); else if (game.state === 'paused') resumeGame(); } });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { pauseGame(); Snd.setMusicPaused(true); }
  else if (game.state !== 'paused') Snd.setMusicPaused(false);
});

// ---------------------------------------------------------------- update
function update(dt) {
  T += dt;
  const s = game.state;
  if (s === 'play') {
    game.graceT -= dt;
    if (game.roundBreak > 0) game.roundBreak -= dt;
    else if (!NO_AUTO && game.toss < TOSSES_PER_ROUND) {
      game.tossTimer -= dt;
      if (game.tossTimer <= 0) { doToss(); game.toss++; game.tossTimer = roundParams(game.round).gap; }
    } else if (!NO_AUTO && pending.length === 0 && !objs.some((o) => !o.dead && o.kind !== 'cloud' && o.kind !== 'bomb')) { nextRound(); game.tossTimer = 0.4; }
  } else if (s === 'ending') { game.endT -= dt; if (game.endT <= 0) finishGame(); }
  else if (s === 'over') game.overT += dt;

  if (s !== 'paused') {
    for (let i = pending.length - 1; i >= 0; i--) { const p = pending[i]; p.t -= dt; if (p.t <= 0) { pending.splice(i, 1); if (game.state === 'play') launch(p.kind, p.type, p.ax, p.ay, p.tA); } }
    for (const o of objs) {
      if (o.dead) continue;
      o.vy += o.g * dt; o.x += o.vx * dt; o.y += o.vy * dt; o.rot += o.vr * dt * 0.5;
      if (o.y < H) o.seen = true;
      if (o.vy > 0 && o.y - R * 1.4 > H) {
        o.dead = true;
        if (o.kind === 'fruit' && game.state === 'play') {
          if (game.round >= MISS_FROM_ROUND) { if (loseLife(o.x, H)) game.stats.missedCost++; } else game.stats.missedFree++;
        }
      }
    }
    objs = objs.filter((o) => !o.dead);
    for (const h of halves) { h.vy += G * dt; h.x += h.vx * dt; h.y += h.vy * dt; h.rot += h.vr * dt; h.life += dt; }
    halves = halves.filter((h) => h.y < H + R * 3 && h.life < 4);
    for (const d of drops) { d.vy += G * dt; d.x += d.vx * dt; d.y += d.vy * dt; d.life += dt; }
    drops = drops.filter((d) => d.life < d.max);
    for (const st of stars) { st.vy += G * 0.35 * dt; st.x += st.vx * dt; st.y += st.vy * dt; st.rot += st.vr * dt; st.life += dt; }
    stars = stars.filter((st) => st.life < st.max);
    for (const p of puffs) { p.x += p.vx * dt; p.y += p.vy * dt; p.vx *= 0.96; p.vy *= 0.96; p.r += p.grow * dt; p.life += dt; }
    puffs = puffs.filter((p) => p.life < p.max);
    for (const k of confetti) { k.vy += G * (k.shell ? 1 : 0.22) * dt; k.sway += dt * 6; k.x += (k.vx + Math.sin(k.sway) * R * (k.shell ? 0 : 1.2)) * dt; k.y += k.vy * dt; k.vx *= 0.97; k.rot += k.vr * dt; k.life += dt; }
    confetti = confetti.filter((k) => k.life < k.max && k.y < H + R * 2);
    for (const f of fizzles) f.life += dt;
    fizzles = fizzles.filter((f) => f.life < f.max);
  }
  shakeT = Math.max(0, shakeT - dt);
  for (const p of pops) p.life += dt; pops = pops.filter((p) => p.life < p.max);
  for (const b of badges) { b.life += dt; b.kick = Math.max(0, b.kick - dt * 4); } badges = badges.filter((b) => b.life < b.max);
  for (const [id, tr] of trails) {
    while (tr.pts.length && T - tr.pts[0].t > TRAIL_LIFE) tr.pts.shift();
    if (tr.active && tr.n > 0 && T - tr.last > 0.45) finalizeCombo(tr);
    if (!tr.active && !tr.pts.length) trails.delete(id);
  }
  game.comboShow -= dt; game.scoreBump = Math.max(0, game.scoreBump - dt * 4); game.roundFlash = Math.max(0, game.roundFlash - dt * 0.8);
  for (let i = 0; i < 3; i++) { const v = game.lifeAnim[i]; if (v > 0) game.lifeAnim[i] = Math.max(0, v - dt * 1.5); else if (v < 0) game.lifeAnim[i] = Math.min(0, v + dt * 1.5); }
  for (const d of drifting) { d.x += d.v * dt; if (d.x - d.w > W) d.x = -d.w; }
}

// ---------------------------------------------------------------- drawing helpers
function numText(text, x, y, size, fill, stroke, align) {
  ctx.font = `900 ${size}px ${FONT}`; ctx.textAlign = align || 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
  ctx.fillStyle = 'rgba(60,30,0,0.18)'; ctx.fillText(text, x, y + size * 0.07);
  ctx.lineWidth = size * 0.2; ctx.strokeStyle = stroke; ctx.strokeText(text, x, y);
  ctx.fillStyle = fill; ctx.fillText(text, x, y);
}
function roundBtn(x, y, r, fill, ring) {
  ctx.fillStyle = 'rgba(0,0,0,0.15)'; ctx.beginPath(); ctx.arc(x, y + r * 0.08, r, 0, TAU); ctx.fill();
  const g = ctx.createLinearGradient(0, y - r, 0, y + r); g.addColorStop(0, fill[0]); g.addColorStop(1, fill[1]);
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill();
  ctx.lineWidth = Math.max(3, r * 0.1); ctx.strokeStyle = ring || '#ffffff'; ctx.stroke();
}
function iconPlay(x, y, r) { ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.moveTo(x - r * 0.3, y - r * 0.42); ctx.lineTo(x + r * 0.46, y); ctx.lineTo(x - r * 0.3, y + r * 0.42); ctx.closePath(); ctx.lineJoin = 'round'; ctx.lineWidth = r * 0.12; ctx.strokeStyle = '#fff'; ctx.stroke(); ctx.fill(); }
function iconRestart(x, y, r, col) {
  ctx.strokeStyle = col || '#fff'; ctx.fillStyle = col || '#fff'; ctx.lineWidth = r * 0.16; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.arc(x, y, r * 0.42, -Math.PI * 0.35, Math.PI * 1.35); ctx.stroke();
  const a = -Math.PI * 0.35, ex = x + Math.cos(a) * r * 0.42, ey = y + Math.sin(a) * r * 0.42;
  ctx.beginPath(); ctx.moveTo(ex + r * 0.24, ey - r * 0.02); ctx.lineTo(ex - r * 0.06, ey - r * 0.28); ctx.lineTo(ex - r * 0.04, ey + r * 0.16); ctx.closePath(); ctx.fill();
}
function iconSpeaker(x, y, r, muted) {
  ctx.fillStyle = '#2aa39a'; ctx.beginPath(); ctx.moveTo(x - r * 0.45, y - r * 0.18); ctx.lineTo(x - r * 0.2, y - r * 0.18); ctx.lineTo(x + r * 0.08, y - r * 0.42);
  ctx.lineTo(x + r * 0.08, y + r * 0.42); ctx.lineTo(x - r * 0.2, y + r * 0.18); ctx.lineTo(x - r * 0.45, y + r * 0.18); ctx.closePath(); ctx.fill();
  ctx.lineWidth = r * 0.1; ctx.lineCap = 'round';
  if (muted) { ctx.strokeStyle = '#ff5a6e'; ctx.beginPath(); ctx.moveTo(x + r * 0.2, y - r * 0.2); ctx.lineTo(x + r * 0.5, y + r * 0.2); ctx.moveTo(x + r * 0.5, y - r * 0.2); ctx.lineTo(x + r * 0.2, y + r * 0.2); ctx.stroke(); }
  else { ctx.strokeStyle = '#2aa39a'; ctx.beginPath(); ctx.arc(x + r * 0.1, y, r * 0.22, -0.9, 0.9); ctx.stroke(); ctx.beginPath(); ctx.arc(x + r * 0.1, y, r * 0.4, -0.9, 0.9); ctx.stroke(); }
}
function iconNotes(x, y, r, off) {
  ctx.fillStyle = '#2aa39a'; ctx.strokeStyle = '#2aa39a'; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.beginPath(); ctx.ellipse(x - r * 0.28, y + r * 0.22, r * 0.16, r * 0.12, -0.4, 0, TAU); ctx.fill();
  ctx.beginPath(); ctx.ellipse(x + r * 0.18, y + r * 0.28, r * 0.16, r * 0.12, -0.4, 0, TAU); ctx.fill();
  ctx.lineWidth = r * 0.08;
  ctx.beginPath(); ctx.moveTo(x - r * 0.14, y + r * 0.2); ctx.lineTo(x - r * 0.14, y - r * 0.32); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(x + r * 0.32, y + r * 0.26); ctx.lineTo(x + r * 0.32, y - r * 0.26); ctx.stroke();
  ctx.lineWidth = r * 0.12;
  ctx.beginPath(); ctx.moveTo(x - r * 0.14, y - r * 0.32); ctx.lineTo(x + r * 0.32, y - r * 0.26); ctx.stroke();
  if (off) { ctx.strokeStyle = '#ff5a6e'; ctx.lineWidth = r * 0.1; ctx.beginPath(); ctx.moveTo(x - r * 0.42, y + r * 0.38); ctx.lineTo(x + r * 0.42, y - r * 0.4); ctx.stroke(); }
}

function iconCrown(x, y, s) {
  ctx.beginPath(); ctx.moveTo(x - s * 0.5, y + s * 0.3); ctx.lineTo(x - s * 0.55, y - s * 0.25); ctx.lineTo(x - s * 0.25, y); ctx.lineTo(x, y - s * 0.4); ctx.lineTo(x + s * 0.25, y); ctx.lineTo(x + s * 0.55, y - s * 0.25); ctx.lineTo(x + s * 0.5, y + s * 0.3); ctx.closePath();
  ctx.fillStyle = '#ffd23f'; ctx.fill(); ctx.lineJoin = 'round'; ctx.lineWidth = s * 0.08; ctx.strokeStyle = '#d98a00'; ctx.stroke();
  ctx.fillStyle = '#ff5a8a'; ctx.beginPath(); ctx.arc(x, y + s * 0.1, s * 0.08, 0, TAU); ctx.fill();
}
function iconStar(x, y, s, fill, line) { starPath(ctx, x, y, s * 0.5, s * 0.22, 5, 0); ctx.fillStyle = fill || '#ffd23f'; ctx.fill(); ctx.lineJoin = 'round'; ctx.lineWidth = s * 0.08; ctx.strokeStyle = line || '#d98a00'; ctx.stroke(); }
function iconSun(x, y, s, lit) {
  ctx.fillStyle = lit ? '#ffb31f' : 'rgba(150,150,150,0.55)';
  starPath(ctx, x, y, s * 0.5, s * 0.36, 8, 0); ctx.fill();
  ctx.fillStyle = lit ? '#ffe14d' : 'rgba(205,205,205,0.9)'; ctx.beginPath(); ctx.arc(x, y, s * 0.3, 0, TAU); ctx.fill();
}
function pill(x, y, w, h) { const r = h / 2; ctx.beginPath(); ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y); ctx.arc(x + w - r, y + r, r, -Math.PI / 2, Math.PI / 2); ctx.lineTo(x + r, y + h); ctx.arc(x + r, y + r, r, Math.PI / 2, Math.PI * 1.5); ctx.closePath(); }

// ---------------------------------------------------------------- render
function drawWorld() {
  ctx.drawImage(bg.c, 0, 0, W, H);
  // sun with slowly turning rays
  const sx = W - safe.r - clamp(MIN * 0.3, 110, 250), sy = safe.t + clamp(MIN * 0.17, 60, 150), sr = clamp(MIN * 0.07, 26, 60);
  ctx.save(); ctx.translate(sx, sy); ctx.rotate(T * 0.15);
  ctx.fillStyle = 'rgba(255,236,120,0.35)'; ctx.beginPath(); ctx.arc(0, 0, sr * 1.9, 0, TAU); ctx.fill();
  ctx.fillStyle = '#ffd84d'; for (let i = 0; i < 12; i++) { ctx.rotate(TAU / 12); ctx.beginPath(); ctx.moveTo(-sr * 0.18, -sr * 1.15); ctx.lineTo(0, -sr * 1.6); ctx.lineTo(sr * 0.18, -sr * 1.15); ctx.fill(); }
  ctx.restore();
  const sg = ctx.createRadialGradient(sx - sr * 0.3, sy - sr * 0.3, sr * 0.1, sx, sy, sr); sg.addColorStop(0, '#fff7c2'); sg.addColorStop(1, '#ffcf2e');
  ctx.fillStyle = sg; ctx.beginPath(); ctx.arc(sx, sy, sr, 0, TAU); ctx.fill();
  for (const d of drifting) ctx.drawImage(SP.white.c, d.x, d.y, d.w, d.w * (SP.white.h / SP.white.w));
}

function drawObjects() {
  for (const o of objs) {
    if (o.kind === 'cloud') { blit(SP.storm, o.x, o.y + Math.sin(T * 6 + o.id) * R * 0.04, 1, Math.sin(T * 3 + o.id) * 0.06); continue; }
    if (o.kind === 'bomb') {
      ctx.save(); ctx.translate(o.x, o.y + Math.sin(T * 5 + o.id) * R * 0.03); ctx.rotate(Math.sin(T * 2.4 + o.id) * 0.07);
      drawBomb(ctx, R, T + o.id * 0.37); ctx.restore(); continue;
    }
    if (o.kind === 'bonus') {
      const pr = R * (1.6 + Math.sin(T * 6) * 0.15);
      const g = ctx.createRadialGradient(o.x, o.y, R * 0.4, o.x, o.y, pr); g.addColorStop(0, 'rgba(255,240,150,0.85)'); g.addColorStop(1, 'rgba(255,240,150,0)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(o.x, o.y, pr, 0, TAU); ctx.fill();
      for (let i = 0; i < 6; i++) { const a = T * 2.5 + i * TAU / 6; starPath(ctx, o.x + Math.cos(a) * R * 1.35, o.y + Math.sin(a) * R * 1.35, R * 0.16, R * 0.07, 4, a); ctx.fillStyle = ['#fff36b', '#ff9ef0', '#9ef3ff'][i % 3]; ctx.fill(); }
    }
    blit(SP[o.type].whole, o.x, o.y, 1, o.rot);
  }
}

function drawHalves() {
  const big = R * 3;
  for (const h of halves) {
    ctx.save(); ctx.translate(h.x, h.y); ctx.rotate(h.rot);
    ctx.beginPath(); if (h.side > 0) ctx.rect(-big, 0, big * 2, big); else ctx.rect(-big, -big, big * 2, big); ctx.clip();
    ctx.rotate(-h.a0 + h.base); ctx.drawImage(h.sp.cut.c, -h.sp.cut.w / 2, -h.sp.cut.h / 2, h.sp.cut.w, h.sp.cut.h);
    ctx.restore();
  }
}

function drawParticles() {
  for (const f of fizzles) {
    const age = f.life / f.max;
    ctx.save(); ctx.translate(f.x, f.y); ctx.rotate(f.rot);
    drawBomb(ctx, R, T, { fade: clamp(1.05 - age * 0.95, 0, 1), scale: 1 - age * 0.25, squash: 1 + age * 0.18, noFlame: true, noFuse: age > 0.3, noFace: age > 0.7 });
    ctx.restore();
  }
  for (const d of drops) { ctx.globalAlpha = 1 - d.life / d.max; ctx.fillStyle = d.col; ctx.beginPath(); ctx.arc(d.x, d.y, d.r, 0, TAU); ctx.fill(); }
  for (const p of puffs) { ctx.globalAlpha = (p.soft ? 0.5 : 0.85) * (1 - p.life / p.max); ctx.fillStyle = p.col; ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, TAU); ctx.fill(); }
  for (const s of stars) { ctx.globalAlpha = 1 - s.life / s.max; starPath(ctx, s.x, s.y, s.s, s.s * 0.45, 5, s.rot); ctx.fillStyle = s.col; ctx.fill(); }
  for (const k of confetti) {
    const t = k.life / k.max; ctx.globalAlpha = t < 0.65 ? 1 : 1 - (t - 0.65) / 0.35;
    ctx.save(); ctx.translate(k.x, k.y); ctx.rotate(k.rot);
    if (k.shell) {
      const gg = ctx.createRadialGradient(-k.w * 0.3, -k.h * 0.3, 0, 0, 0, k.w); gg.addColorStop(0, '#5a6578'); gg.addColorStop(1, '#1c2230');
      ctx.fillStyle = gg; ctx.beginPath(); ctx.ellipse(0, 0, k.w, k.h, 0, 0, TAU); ctx.fill();
    } else {
      ctx.fillStyle = k.col; ctx.scale(1, Math.abs(Math.cos(k.sway * 0.8)) * 0.6 + 0.4);
      ctx.fillRect(-k.w / 2, -k.h / 2, k.w, k.h);
    }
    ctx.restore();
  }
  ctx.globalAlpha = 1;
}

function drawTrails() {
  const maxW = clamp(MIN * 0.04, 12, 30);
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  for (const tr of trails.values()) {
    const pts = tr.pts; if (pts.length < 2) continue;
    for (let pass = 0; pass < 3; pass++) {
      for (let i = 1; i < pts.length; i++) {
        const a = clamp((T - pts[i].t) / TRAIL_LIFE, 0, 1), k = (1 - a) * (0.35 + 0.65 * (i / pts.length));
        if (k <= 0.02) continue;
        ctx.beginPath(); ctx.moveTo(pts[i - 1].x, pts[i - 1].y); ctx.lineTo(pts[i].x, pts[i].y);
        if (pass === 0) { ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = maxW * 1.7 * k; }
        else if (pass === 1) { ctx.strokeStyle = `hsl(${(tr.hue + i * 16 + T * 240) % 360},100%,62%)`; ctx.lineWidth = maxW * k; }
        else { ctx.strokeStyle = 'rgba(255,255,255,0.95)'; ctx.lineWidth = maxW * 0.3 * k; }
        ctx.stroke();
      }
    }
  }
}

function drawPopsAndBadges() {
  for (const p of pops) { const t = p.life / p.max; ctx.globalAlpha = t < 0.7 ? 1 : 1 - (t - 0.7) / 0.3;
    const sc = t < 0.15 ? easeOutBack(t / 0.15) : 1; numText(p.text, p.x, p.y - t * R * 1.2, p.size * sc, p.color, p.color === '#ffffff' ? '#ff9f1c' : '#d9480f'); }
  ctx.globalAlpha = 1;
  for (const b of badges) {
    const t = b.life / b.max; const sc = (t < 0.12 ? easeOutBack(t / 0.12) : 1) * (1 + b.kick * 0.15);
    ctx.globalAlpha = t < 0.75 ? 1 : 1 - (t - 0.75) / 0.25;
    const s = clamp(MIN * 0.14, 56, 130) * sc;
    ctx.save(); ctx.translate(b.x, b.y); ctx.rotate(T * 0.8);
    starPath(ctx, 0, 0, s, s * 0.72, 12, 0); ctx.fillStyle = '#ffb31f'; ctx.fill(); ctx.lineWidth = s * 0.06; ctx.strokeStyle = '#fff'; ctx.stroke();
    ctx.restore();
    ctx.fillStyle = '#ffe14d'; ctx.beginPath(); ctx.arc(b.x, b.y, s * 0.62, 0, TAU); ctx.fill();
    numText('x' + b.n, b.x, b.y + s * 0.04, s * 0.7, '#ffffff', '#8a4b00');
  }
  ctx.globalAlpha = 1;
}

function layoutHUD() {
  const pad = clamp(MIN * 0.025, 10, 24);
  ui.top = safe.t + pad; ui.left = safe.l + pad; ui.right = W - safe.r - pad; ui.bottom = H - safe.b - pad;
  const pr = clamp(MIN * 0.055, 24, 44);
  ui.pause = { x: ui.right - pr, y: ui.top + pr, r: pr };
  ui.mute = { x: ui.right - pr, y: ui.top + pr, r: pr };
  ui.music = { x: ui.right - pr * 2.4, y: ui.top + pr, r: pr };
  ui.scoreSize = clamp(MIN * 0.12, 46, 104);
}

function drawHUD() {
  // score
  const ss = ui.scoreSize * (1 + game.scoreBump * 0.12), sy = ui.top + ui.scoreSize * 0.55;
  numText(String(game.score), W / 2, sy, ss, '#ffffff', '#ffb31f');
  ctx.font = `900 ${ui.scoreSize}px ${FONT}`; const sw = ctx.measureText(String(game.score)).width;
  // combo under score
  if (game.comboShow > 0 && game.comboN >= 2) { ctx.globalAlpha = clamp(game.comboShow * 2, 0, 1); numText('x' + game.comboN, W / 2 - sw * 0.5 - ui.scoreSize * 0.1, sy + ui.scoreSize * 0.75, ui.scoreSize * 0.45, '#ffe14d', '#d97a00'); ctx.globalAlpha = 1; }
  // strawberry lives
  const ls = clamp(MIN * 0.075, 30, 62), st = SP.strawberry.whole, scl = ls / (R * 2.2);
  for (let i = 0; i < 3; i++) {
    const x = ui.left + ls * 0.55 + i * ls * 1.05, y = ui.top + ls * 0.6, a = game.lifeAnim[i];
    const wob = a > 0 ? Math.sin(a * 20) * 0.3 * a : 0, pop = a < 0 ? 1 + Math.sin(-a * Math.PI) * 0.5 : 1;
    if (i < game.lives) blit(st, x, y, scl * pop, wob);
    else { ctx.save(); ctx.globalAlpha = 0.45; ctx.translate(x, y); ctx.scale(scl * (a > 0 ? 1 + a * 0.3 : 1), scl * (a > 0 ? 1 + a * 0.3 : 1)); fruitPath(ctx, 'strawberry', R);
      ctx.fillStyle = '#ffffff'; ctx.fill(); ctx.lineWidth = R * 0.12; ctx.strokeStyle = '#7d8796'; ctx.stroke(); ctx.restore(); ctx.globalAlpha = 1; }
  }
  // pause button
  const p = ui.pause; roundBtn(p.x, p.y, p.r, ['#ffffff', '#e9f6ff'], '#bfe3f7');
  ctx.fillStyle = '#2aa39a'; const bw = p.r * 0.2, bh = p.r * 0.75; ctx.fillRect(p.x - p.r * 0.3, p.y - bh / 2, bw, bh); ctx.fillRect(p.x + p.r * 0.1, p.y - bh / 2, bw, bh);
  drawMusicBtn();
  // sun round meter
  const su = clamp(MIN * 0.055, 22, 40), mw = su * (TOSSES_PER_ROUND * 1.1 + 0.6) + su * 1.3, mh = su * 1.35;
  const mx = ui.right - mw, my = ui.bottom - mh;
  ui.sunX = mx + mw / 2; ui.sunY = my;
  ctx.fillStyle = 'rgba(255,252,235,0.9)'; pill(mx, my, mw, mh); ctx.fill(); ctx.lineWidth = 3; ctx.strokeStyle = '#ffcf4d'; ctx.stroke();
  ctx.fillStyle = '#ff9f1c'; ctx.beginPath(); ctx.arc(mx + mh / 2, my + mh / 2, mh * 0.4, 0, TAU); ctx.fill();
  const rs = String(game.round); numText(rs, mx + mh / 2, my + mh / 2 + 1, mh * (rs.length > 2 ? 0.36 : rs.length > 1 ? 0.46 : 0.56), '#ffffff', '#c25e00');
  const lit = game.roundBreak > 0 ? TOSSES_PER_ROUND : game.toss;
  for (let i = 0; i < TOSSES_PER_ROUND; i++) { const fl = game.roundFlash > 0 ? 1 + Math.sin(game.roundFlash * 18 + i) * 0.15 * game.roundFlash : 1;
    iconSun(mx + mh + su * 0.3 + su * 0.55 + i * su * 1.1, my + mh / 2, su * fl, i < lit); }
}

function drawStart() {
  const cx = W / 2, cy = H * 0.56, r = clamp(MIN * 0.17, 66, 140);
  const types = ['apple', 'orange', 'strawberry', 'banana', 'pear', 'melon', 'plum'];
  for (let i = 0; i < types.length; i++) { const a = Math.PI * (1.05 + (i / (types.length - 1)) * 0.9); const d = r * 2.0;
    blit(SP[types[i]].whole, cx + Math.cos(a) * d * (W > H ? 1.4 : 1), cy + Math.sin(a) * d * 0.95 + Math.sin(T * 3 + i) * R * 0.15, 0.85, Math.sin(T * 2 + i) * 0.15); }
  const pulse = 1 + Math.sin(T * 4) * 0.04;
  ui.play = { x: cx, y: cy, r: r };
  ctx.save(); ctx.translate(cx, cy); ctx.scale(pulse, pulse); ctx.translate(-cx, -cy);
  roundBtn(cx, cy, r, ['#7de86a', '#33b347']); iconPlay(cx + r * 0.06, cy, r); ctx.restore();
  for (let i = 0; i < 8; i++) { const a = T * 1.2 + i * TAU / 8; starPath(ctx, cx + Math.cos(a) * r * 1.3, cy + Math.sin(a) * r * 1.3, r * 0.09, r * 0.04, 4, a); ctx.fillStyle = ['#fff36b', '#ff9ef0', '#9ef3ff', '#ffffff'][i % 4]; ctx.fill(); }
  if (game.best > 0) { const by = Math.min(cy + r * 1.55, ui.bottom - r * 0.3), bs = clamp(MIN * 0.08, 30, 64);
    ctx.font = `900 ${bs}px ${FONT}`; const tw = ctx.measureText(String(game.best)).width;
    iconCrown(cx - tw / 2 - bs * 0.45, by, bs); numText(String(game.best), cx + bs * 0.35, by, bs, '#ffffff', '#ffb31f'); }
  drawToggles();
}
function drawMute() { const m = ui.mute; roundBtn(m.x, m.y, m.r, ['#ffffff', '#e9f6ff'], '#bfe3f7'); iconSpeaker(m.x, m.y, m.r, Snd.muted); }
function drawMusicBtn() { const m = ui.music; if (!m) return; roundBtn(m.x, m.y, m.r, ['#ffffff', '#e9f6ff'], '#bfe3f7'); iconNotes(m.x, m.y, m.r, Snd.musicOff); }
function drawToggles() { drawMute(); drawMusicBtn(); }

function dim(a) { ctx.fillStyle = `rgba(30,80,140,${a})`; ctx.fillRect(0, 0, W, H); }

function drawPaused() {
  dim(0.35);
  const cx = W / 2, cy = H / 2, r = clamp(MIN * 0.15, 60, 120), sr = r * 0.65, off = Math.min(r * 2.1, W / 2 - sr - 12);
  ui.resume = { x: cx, y: cy, r }; ui.restart = { x: cx - off, y: cy, r: sr };
  roundBtn(cx, cy, r, ['#7de86a', '#33b347']); iconPlay(cx + r * 0.06, cy, r);
  roundBtn(ui.restart.x, cy, sr, ['#ffd27a', '#ff9f1c']); iconRestart(ui.restart.x, cy, sr);
  ui.mute = { x: cx + off, y: cy, r: sr }; drawMute();
}

function drawOver() {
  dim(clamp(game.overT * 0.8, 0, 0.35));
  const cx = W / 2, land = W > H * 1.2;
  const big = clamp(MIN * 0.17, 60, 150), mid = clamp(MIN * 0.09, 34, 80), r = clamp(MIN * 0.14, 56, 120);
  const t = clamp(game.overT / 0.35, 0, 1), sc = easeOutBack(t);
  const y1 = land ? H * 0.28 : H * 0.3, y2 = y1 + big * 0.6 + mid * 0.9, y3 = Math.min(y2 + mid * 0.8 + r * 1.4, ui.bottom - r);
  ctx.save(); ctx.translate(cx, y1); ctx.scale(sc, sc); ctx.translate(-cx, -y1);
  ctx.font = `900 ${big}px ${FONT}`; const w1 = ctx.measureText(String(game.score)).width;
  iconStar(cx - w1 / 2 - big * 0.45, y1, big * 0.85); numText(String(game.score), cx + big * 0.25, y1, big, '#ffffff', '#ffb31f');
  ctx.restore();
  ctx.font = `900 ${mid}px ${FONT}`; const w2 = ctx.measureText(String(game.best)).width;
  const cs = mid * (game.newBest ? 1.1 + Math.sin(T * 8) * 0.12 : 1);
  iconCrown(cx - w2 / 2 - mid * 0.5, y2, cs); numText(String(game.best), cx + mid * 0.3, y2, mid, '#fff6c2', '#d98a00');
  if (game.newBest) for (let i = 0; i < 2; i++) if (Math.random() < 0.3) addStar(cx - w2 / 2 - mid * 0.5 + rand(-mid, mid) * 0.6, y2 + rand(-mid, mid) * 0.5, rand(-1, 1) * R, rand(-1, 0) * R, ['#ffd23f', '#ffffff', '#ff9ef0'], R * 0.12);
  const ready = game.overT > 0.9, pulse = ready ? 1 + Math.sin(T * 4) * 0.05 : 0.85;
  ui.again = { x: cx, y: y3, r };
  ctx.save(); ctx.globalAlpha = ready ? 1 : 0.5; ctx.translate(cx, y3); ctx.scale(pulse, pulse); ctx.translate(-cx, -y3);
  roundBtn(cx, y3, r, ['#7de86a', '#33b347']); iconRestart(cx, y3, r); ctx.restore();
  drawToggles();
}

function render() {
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  layoutHUD();
  if (shakeT > 0) { const k = shakeT / 0.3, a = MIN * 0.006 * k; ctx.translate(Math.sin(T * 70) * a, Math.cos(T * 61) * a * 0.7); }
  drawWorld();
  const s = game.state;
  if (s === 'start') { drawParticles(); drawStart(); return; }
  drawObjects(); drawHalves(); drawParticles(); drawTrails(); drawPopsAndBadges();
  if (s === 'over') { drawOver(); return; }
  drawHUD();
  if (s === 'paused') drawPaused();
}

// ---------------------------------------------------------------- resize + loop
function resize() {
  const cs = getComputedStyle(safeProbe);
  safe.t = parseFloat(cs.paddingTop) || 0; safe.r = parseFloat(cs.paddingRight) || 0; safe.b = parseFloat(cs.paddingBottom) || 0; safe.l = parseFloat(cs.paddingLeft) || 0;
  const oW = W, oH = H;
  W = Math.max(1, Math.round(window.innerWidth)); H = Math.max(1, Math.round(window.innerHeight));
  DPR = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(W * DPR); canvas.height = Math.round(H * DPR); canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
  MIN = Math.min(W, H); R = clamp(MIN * 0.085, 30, 74); G = H * 1.6;
  if (oW > 1 && (oW !== W || oH !== H)) {
    const fx = W / oW, fy = H / oH;
    for (const list of [objs, halves, drops, stars, puffs, pops, badges, confetti, fizzles]) for (const o of list) { o.x *= fx; o.y *= fy; if (o.vx !== undefined) { o.vx *= fx; o.vy *= fy; } if (o.g) o.g *= fy; }
    for (const p of pending) { p.ax *= fx; p.ay *= fy; }
    trails.clear();
  }
  buildBackground(); buildSprites();
  drifting = []; const n = W > H ? 4 : 3;
  for (let i = 0; i < n; i++) drifting.push({ x: (i / n) * W + rand(0, W / n * 0.5), y: safe.t + H * (0.05 + (i % 2) * 0.12) + rand(0, H * 0.05), w: MIN * rand(0.22, 0.34), v: MIN * rand(0.01, 0.025) });
}
let resizeQueued = false;
function queueResize() { if (resizeQueued) return; resizeQueued = true; requestAnimationFrame(() => { resizeQueued = false; resize(); }); }
window.addEventListener('resize', queueResize);
window.addEventListener('orientationchange', () => setTimeout(resize, 250));

let lastNow = 0, frames = 0, fpsT = 0, fps = 60;
function loop(now) {
  requestAnimationFrame(loop);
  const raw = lastNow ? (now - lastNow) / 1000 : 1 / 60; lastNow = now;
  frames++; fpsT += raw; if (fpsT >= 1) { fps = frames / fpsT; frames = 0; fpsT = 0; }
  const dt = Math.min(raw, 1 / 30) * timeScale;
  try { Snd.tickMusic(); update(dt); render(); } catch (err) { console.error(err); }
}
resize();
requestAnimationFrame(loop);

// ---------------------------------------------------------------- test hooks (only with ?test)
if (TEST) {
  window.__ps = {
    get state() { return game.state; }, get score() { return game.score; }, get lives() { return game.lives; }, get round() { return game.round; },
    get toss() { return game.toss; }, get best() { return game.best; }, get stats() { return Object.assign({}, game.stats); }, get fps() { return fps; },
    get size() { return { W, H, R, DPR }; }, get badges() { return badges.map((b) => b.n); }, get halves() { return halves.length; },
    objs() { return objs.filter((o) => !o.dead).map((o) => ({ id: o.id, kind: o.kind, type: o.type, x: o.x, y: o.y, vy: o.vy })); },
    start() { startGame(); },
    setTimeScale(v) { timeScale = v; },
    spawnAt(kind, type, x, y) { const o = launch(kind, type || (kind === 'cloud' ? 'storm' : kind === 'bonus' ? 'bonus' : kind === 'bomb' ? 'bomb' : 'apple'), x, y, 1); o.x = x; o.y = y; o.vx = 0; o.vy = 0; o.g = H * 0.05; return o.id; },
    clear() { objs = []; pending = []; },
    setLives(n) { game.lives = n; },
    setScore(n) { game.score = n; },
    setRound(n) { game.round = n; },
    pause() { pauseGame(); }, resume() { resumeGame(); }, ui() { return JSON.parse(JSON.stringify(ui)); },
    get shake() { return shakeT; }, get fizzles() { return fizzles.length; },
    trailCombos() { return [...trails.values()].map((t) => ({ n: t.n, noCombo: !!t.noCombo, active: t.active })); },
    pendingKinds() { return pending.map((p) => p.kind); },
    tossKinds(n) { const out = []; for (let i = 0; i < n; i++) { const before = pending.length; doToss(); out.push(pending.slice(before).map((p) => p.kind)); pending.length = before; } return out; },
    unlock() { Snd.unlock(); },
    get musicOff() { return Snd.musicOff; }, get musicPaused() { return Snd.musicPaused; },
    get musicLive() { return Snd.musicLive(); },
    get sfxMuted() { return Snd.muted; },
    musicGain() { return Snd.musGain ? Snd.musGain.gain.value : 0; },
    setMusicOff(v) { Snd.setMusicOff(!!v); },
    slice() { return Snd.slice(); }
  };
}
})();
