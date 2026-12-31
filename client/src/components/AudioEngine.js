// Synthesized foley via Web Audio — no audio files. Runs on the Host browser.
import { TILE_STEP_MS, TILE_LAND_MS } from '../camera.js';

class AudioEngineImpl {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.volume = Number(localStorage.getItem('scrabble.volume') ?? 0.7);
    this.muted = localStorage.getItem('scrabble.muted') === '1';
  }
  unlock() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.connect(this.ctx.destination);
      this.apply();
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
  }
  get ready() { return !!this.ctx && this.ctx.state === 'running'; }
  apply() { if (this.master) this.master.gain.value = this.muted ? 0 : this.volume; }
  setVolume(v) { this.volume = v; localStorage.setItem('scrabble.volume', v); this.apply(); }
  setMuted(m) { this.muted = m; localStorage.setItem('scrabble.muted', m ? '1' : '0'); this.apply(); }

  noise(dur) {
    const len = Math.max(1, Math.floor(this.ctx.sampleRate * dur));
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    return src;
  }
  env(node, t, a, peak, decay) {
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t + a + decay);
    node.connect(g); g.connect(this.master);
    return g;
  }
  /** Wooden tile clack: filtered noise click + resonant body. */
  clack(when = 0, pitch = 1) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + when;
    const n = this.noise(0.05);
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass'; bp.frequency.value = 2400 * pitch; bp.Q.value = 3;
    n.connect(bp); this.env(bp, t, 0.002, 0.8, 0.05); n.start(t); n.stop(t + 0.06);
    const o = this.ctx.createOscillator();
    o.type = 'triangle'; o.frequency.setValueAtTime(520 * pitch, t); o.frequency.exponentialRampToValueAtTime(260 * pitch, t + 0.08);
    this.env(o, t, 0.002, 0.35, 0.09); o.start(t); o.stop(t + 0.12);
  }
  /** One clack per tile, timed to the tiles landing on screen. */
  clacks(count = 3) { for (let i = 0; i < count; i++) this.clack((i * TILE_STEP_MS + TILE_LAND_MS) / 1000, 0.9 + Math.random() * 0.25); }
  /** Cloth bag rattle: many soft bursts through a lowpass. */
  bag() {
    if (!this.ctx) return;
    for (let i = 0; i < 14; i++) {
      const t = this.ctx.currentTime + i * 0.035 + Math.random() * 0.02;
      const n = this.noise(0.04);
      const f = this.ctx.createBiquadFilter();
      f.type = 'bandpass'; f.frequency.value = 900 + Math.random() * 1600; f.Q.value = 1.4;
      n.connect(f); this.env(f, t, 0.004, 0.25 + Math.random() * 0.2, 0.04); n.start(t); n.stop(t + 0.05);
    }
  }
  tone(freq, t, dur, type = 'triangle', peak = 0.3) {
    const o = this.ctx.createOscillator(); o.type = type; o.frequency.value = freq;
    this.env(o, t, 0.01, peak, dur); o.start(t); o.stop(t + dur + 0.05);
  }
  fanfare() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => this.tone(f, t + i * 0.12, 0.25, 'triangle', 0.35));
    [523.25, 659.25, 783.99].forEach((f) => this.tone(f * 2, t + 0.55, 0.9, 'sawtooth', 0.07));
    [523.25, 659.25, 783.99].forEach((f) => this.tone(f, t + 0.55, 0.9, 'triangle', 0.25));
  }
  tick(urgent = false) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.tone(urgent ? 1400 : 900, t, 0.04, 'square', 0.12);
  }
  gavel() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    [0, 0.22].forEach((d) => {
      const o = this.ctx.createOscillator(); o.type = 'sine';
      o.frequency.setValueAtTime(180, t + d); o.frequency.exponentialRampToValueAtTime(60, t + d + 0.15);
      this.env(o, t + d, 0.003, 0.9, 0.18); o.start(t + d); o.stop(t + d + 0.25);
      this.clack(d, 0.5);
    });
  }
  buzzer() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const o = this.ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = 110;
    const f = this.ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 900;
    o.connect(f); this.env(f, t, 0.01, 0.35, 0.6); o.start(t); o.stop(t + 0.7);
  }
  chime() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.tone(880, t, 0.3, 'sine', 0.2); this.tone(1318.5, t + 0.1, 0.4, 'sine', 0.15);
  }
}

export const AudioEngine = new AudioEngineImpl();
export default AudioEngine;
