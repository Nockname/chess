// lichess' "standard" sound set.
import { prefs } from './store';

export type SoundName = 'move' | 'capture' | 'check' | 'start' | 'end' | 'victory' | 'defeat' | 'draw' | 'chat' | 'lowTime';

const FILES: Partial<Record<SoundName, string>> = {
  move: 'Move',
  capture: 'Capture',
  start: 'GenericNotify',
  end: 'GenericNotify',
  victory: 'Victory',
  defeat: 'Defeat',
  draw: 'Draw',
  lowTime: 'LowTime',
};

const cache = new Map<string, HTMLAudioElement>();

export const play = (name: SoundName): void => {
  const file = FILES[name];
  if (!file || !prefs().sound) return;
  try {
    let audio = cache.get(file);
    if (!audio) {
      audio = new Audio(`lila/sound/${file}.mp3`);
      cache.set(file, audio);
    }
    audio.currentTime = 0;
    void audio.play().catch(() => {});
  } catch {
    /* no audio available */
  }
};
