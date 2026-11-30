// Browser-local persistence: identity, preferences and games.
import type { GameData } from './game/types';

const get = <T>(key: string, fallback: T): T => {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
};

const set = (key: string, value: unknown): void => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage full or blocked: the app still works for this session */
  }
};

export const randomId = (len = 8): string => {
  const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  return [...bytes].map(b => alphabet[b % alphabet.length]).join('');
};

let cachedId: string | undefined;
/** Stable per-browser identity; this is what holds your seat in a game. */
export const playerId = (): string => {
  // `?pid=bob` overrides the identity, so two tabs of one browser can play each other.
  cachedId ??= new URLSearchParams(location.search).get('pid') ?? undefined;
  if (!cachedId) {
    cachedId = get<string>('pid', '');
    if (!cachedId) {
      cachedId = randomId(16);
      set('pid', cachedId);
    }
  }
  return cachedId;
};

export interface Prefs {
  name: string;
  board: 'brown' | 'blue' | 'green' | 'purple' | 'grey';
  sound: boolean;
  coords: boolean;
  multiPv: number;
  /** Variant the lobby's quick time-control tiles start. */
  quickVariant: string;
}

const defaultPrefs: Prefs = { name: '', board: 'brown', sound: true, coords: true, multiPv: 1, quickVariant: 'standard' };

export const prefs = (): Prefs => ({ ...defaultPrefs, ...get<Partial<Prefs>>('prefs', {}) });
export const setPrefs = (patch: Partial<Prefs>): void => {
  set('prefs', { ...prefs(), ...patch });
  window.dispatchEvent(new Event('prefs'));
};

export interface StoredGame {
  game: GameData;
  /** Wall-clock time at which the side to move's clock started running. */
  turnStart: number;
}

export const loadGame = (id: string): StoredGame | undefined => get<StoredGame | undefined>('g:' + id, undefined);

export const saveGame = (stored: StoredGame): void => {
  set('g:' + stored.game.id, stored);
  const ids = get<string[]>('games', []).filter(i => i !== stored.game.id);
  ids.unshift(stored.game.id);
  for (const old of ids.splice(40)) localStorage.removeItem('g:' + old);
  set('games', ids);
};

export const listGames = (): GameData[] =>
  get<string[]>('games', [])
    .map(id => loadGame(id)?.game)
    .filter((g): g is GameData => !!g);

export const forgetGame = (id: string): void => {
  localStorage.removeItem('g:' + id);
  set('games', get<string[]>('games', []).filter(i => i !== id));
};
