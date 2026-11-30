// Tiny synthesised sound set (no audio assets to ship).
import { prefs } from './store';

let ctx: AudioContext | undefined;

const tone = (freq: number, at: number, dur: number, type: OscillatorType = 'sine', gain = 0.15): void => {
  if (!ctx) return;
  const osc = ctx.createOscillator();
  const env = ctx.createGain();
  osc.type = type;
  osc.frequency.value = freq;
  const t = ctx.currentTime + at;
  env.gain.setValueAtTime(0, t);
  env.gain.linearRampToValueAtTime(gain, t + 0.005);
  env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  osc.connect(env).connect(ctx.destination);
  osc.start(t);
  osc.stop(t + dur + 0.02);
};

export type SoundName = 'move' | 'capture' | 'check' | 'start' | 'end' | 'chat' | 'lowTime';

export const play = (name: SoundName): void => {
  if (!prefs().sound) return;
  try {
    ctx ??= new AudioContext();
    if (ctx.state === 'suspended') void ctx.resume();
  } catch {
    return;
  }
  switch (name) {
    case 'move':
      tone(180, 0, 0.07, 'triangle', 0.3);
      break;
    case 'capture':
      tone(140, 0, 0.05, 'square', 0.12);
      tone(260, 0.03, 0.09, 'triangle', 0.25);
      break;
    case 'check':
      tone(660, 0, 0.12, 'sine', 0.08);
      break;
    case 'start':
      tone(440, 0, 0.15);
      tone(660, 0.12, 0.25);
      break;
    case 'end':
      tone(660, 0, 0.15);
      tone(440, 0.14, 0.35);
      break;
    case 'chat':
      tone(880, 0, 0.06, 'sine', 0.05);
      break;
    case 'lowTime':
      tone(880, 0, 0.1, 'square', 0.06);
      tone(880, 0.18, 0.1, 'square', 0.06);
      break;
  }
};
