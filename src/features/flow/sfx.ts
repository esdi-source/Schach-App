/**
 * Flow-Modus: Klänge, live mit WebAudio erzeugt (keine Audiodateien, funktioniert offline).
 * Der AudioContext wird erst beim ersten Ton angelegt, also nach einer Nutzeraktion.
 */

export type SoundName =
  | 'move'
  | 'capture'
  | 'check'
  | 'correct'
  | 'wrong'
  | 'levelUp'
  | 'goal'
  | 'achievement'
  | 'pop'
  | 'tick'
  | 'start'
  | 'end'
  | 'on'
  | 'off';

export interface SoundOptions {
  /** Kombo nach dieser Lösung: bestimmt die Tonhöhe von „correct“. */
  combo?: number;
  /** 0–1, für „pop“ (leichte Variation). */
  variation?: number;
}

let enabled = false;
let ctx: AudioContext | null = null;
let out: GainNode | null = null;

export function setSoundEnabled(on: boolean) {
  enabled = on;
}

function audio(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!ctx) {
    try {
      ctx = new Ctor();
    } catch {
      return null;
    }
    out = ctx.createGain();
    out.gain.value = 0.6;
    // Leichter Kompressor: übereinanderliegende Klänge übersteuern nicht.
    const comp = ctx.createDynamicsCompressor();
    out.connect(comp);
    comp.connect(ctx.destination);
  }
  if (ctx.state === 'suspended') void ctx.resume();
  return ctx;
}

/** iOS gibt Audio nur nach einer Berührung frei: den Kontext bei jeder Berührung bereithalten. */
export function unlockAudio() {
  if (enabled) audio();
}

interface ToneSpec {
  freq: number;
  at?: number;
  dur?: number;
  type?: OscillatorType;
  gain?: number;
  /** Zielfrequenz eines Gleittons. */
  slideTo?: number;
}

function tone(c: AudioContext, t0: number, { freq, at = 0, dur = 0.18, type = 'sine', gain = 0.25, slideTo }: ToneSpec) {
  const t = t0 + at;
  const osc = c.createOscillator();
  const g = c.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t);
  if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  osc.connect(g);
  g.connect(out!);
  osc.start(t);
  osc.stop(t + dur + 0.03);
}

/** Kurzer gefilterter Rauschstoß: das „Klack“ einer Holzfigur. */
function knock(c: AudioContext, t0: number, { freq = 900, dur = 0.05, gain = 0.4, at = 0 } = {}) {
  const t = t0 + at;
  const frames = Math.max(1, Math.floor(c.sampleRate * dur));
  const buf = c.createBuffer(1, frames, c.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < frames; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / frames) ** 2;
  const src = c.createBufferSource();
  src.buffer = buf;
  const filter = c.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.value = freq;
  filter.Q.value = 1.4;
  const g = c.createGain();
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(filter);
  filter.connect(g);
  g.connect(out!);
  src.start(t);
}

/** Pentatonik (C-Dur), damit jede Tonfolge harmonisch klingt. */
const SCALE = [523.25, 587.33, 659.25, 783.99, 880, 1046.5, 1174.66, 1318.51, 1567.98, 1760];

export function playSound(name: SoundName, opts: SoundOptions = {}) {
  if (!enabled) return;
  const c = audio();
  if (!c || !out) return;
  const t = c.currentTime + 0.005;

  switch (name) {
    case 'move':
      knock(c, t, { freq: 750, dur: 0.045, gain: 0.35 });
      break;
    case 'capture':
      knock(c, t, { freq: 520, dur: 0.07, gain: 0.55 });
      knock(c, t, { freq: 1300, dur: 0.03, gain: 0.25, at: 0.01 });
      break;
    case 'check':
      knock(c, t, { freq: 600, dur: 0.06, gain: 0.45 });
      tone(c, t, { freq: 988, at: 0.03, dur: 0.14, type: 'triangle', gain: 0.12 });
      break;
    case 'correct': {
      // Jede Lösung in Folge klingt eine Stufe höher: die Kombo wird hörbar.
      const i = Math.min(Math.max((opts.combo ?? 1) - 1, 0), SCALE.length - 1);
      const f = SCALE[i];
      tone(c, t, { freq: f, dur: 0.22, type: 'triangle', gain: 0.28 });
      tone(c, t, { freq: f * 1.5, at: 0.07, dur: 0.26, type: 'sine', gain: 0.18 });
      tone(c, t, { freq: f * 2, at: 0.13, dur: 0.3, type: 'sine', gain: 0.1 });
      break;
    }
    case 'wrong':
      // Weich und tief statt schrill: signalisiert „nochmal“, nicht „falsch“.
      tone(c, t, { freq: 220, slideTo: 150, dur: 0.22, type: 'triangle', gain: 0.3 });
      break;
    case 'levelUp':
      [0, 1, 2, 3, 4].forEach((n) => tone(c, t, { freq: SCALE[n + 1], at: n * 0.085, dur: 0.3, type: 'triangle', gain: 0.22 }));
      tone(c, t, { freq: SCALE[7], at: 0.45, dur: 0.7, type: 'sine', gain: 0.18 });
      break;
    case 'goal':
      [0, 2, 3, 5].forEach((n, k) => tone(c, t, { freq: SCALE[n], at: k * 0.1, dur: 0.35, type: 'triangle', gain: 0.22 }));
      tone(c, t, { freq: SCALE[5] * 2, at: 0.42, dur: 0.6, type: 'sine', gain: 0.1 });
      break;
    case 'achievement':
      tone(c, t, { freq: SCALE[3], dur: 0.16, type: 'triangle', gain: 0.22 });
      tone(c, t, { freq: SCALE[5], at: 0.1, dur: 0.4, type: 'triangle', gain: 0.24 });
      tone(c, t, { freq: SCALE[7], at: 0.2, dur: 0.5, type: 'sine', gain: 0.14 });
      break;
    case 'pop': {
      const v = opts.variation ?? Math.random();
      tone(c, t, { freq: 380 + v * 260, slideTo: 140, dur: 0.09, type: 'sine', gain: 0.35 });
      break;
    }
    case 'tick':
      knock(c, t, { freq: 2200, dur: 0.025, gain: 0.3 });
      break;
    case 'start':
      [0, 2, 4].forEach((n, k) => tone(c, t, { freq: SCALE[n], at: k * 0.07, dur: 0.18, type: 'triangle', gain: 0.2 }));
      break;
    case 'end':
      [4, 2, 0].forEach((n, k) => tone(c, t, { freq: SCALE[n], at: k * 0.1, dur: 0.28, type: 'triangle', gain: 0.2 }));
      break;
    case 'on':
      tone(c, t, { freq: SCALE[2], dur: 0.12, type: 'triangle', gain: 0.2 });
      tone(c, t, { freq: SCALE[5], at: 0.08, dur: 0.22, type: 'triangle', gain: 0.22 });
      break;
    case 'off':
      tone(c, t, { freq: SCALE[3], dur: 0.1, type: 'triangle', gain: 0.16 });
      tone(c, t, { freq: SCALE[0], at: 0.07, dur: 0.18, type: 'triangle', gain: 0.16 });
      break;
  }
}
