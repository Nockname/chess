import type { Color } from 'chessops/types';
import type { VariantKey } from '../rules/pos';

export interface Clock {
  /** Seconds. */
  initial: number;
  increment: number;
}

export type Reason =
  | 'mate'
  | 'resign'
  | 'stalemate'
  | 'outoftime'
  | 'draw'
  | 'repetition'
  | 'fiftyMoves'
  | 'insufficient'
  | 'variantEnd'
  | 'kingCaptured'
  | 'aborted';

export interface ChatLine {
  name: string;
  text: string;
  /** Spectator lines are shown differently. */
  color?: Color;
}

export interface GameData {
  id: string;
  variant: VariantKey;
  fen: string;
  clock?: Clock;
  /** Player ids by seat. The creator's seat is filled at creation. */
  players: { white?: string; black?: string };
  names: Record<string, string>;
  creator: string;
  moves: string[];
  /** Milliseconds left for each side as of the last move. */
  times?: { white: number; black: number };
  status: 'created' | 'started' | 'ended';
  winner?: Color;
  reason?: Reason;
  /** Bumped on every change; the higher revision wins when peers resync. */
  rev: number;
  createdAt: number;
  chat: ChatLine[];
  rematch?: string;
}

export type OfferKind = 'draw' | 'takeback' | 'rematch';

export type Msg =
  | { t: 'hello'; pid: string; name: string }
  | { t: 'state'; game: GameData; elapsed: number }
  | { t: 'move'; ply: number; uci: string; time?: number }
  | { t: 'end'; winner?: Color; reason: Reason }
  | { t: 'offer'; kind: OfferKind; action: 'offer' | 'accept' | 'decline'; game?: GameData }
  | { t: 'chat'; text: string }
  | { t: 'moretime' };

export const timeControlLabel = (clock?: Clock): string => {
  if (!clock) return '∞';
  const m = clock.initial / 60;
  const mins = m === 0.25 ? '¼' : m === 0.5 ? '½' : m === 0.75 ? '¾' : String(m);
  return `${mins}+${clock.increment}`;
};

/** Same buckets lichess uses: estimated duration = initial + 40 * increment. */
export const speedName = (clock?: Clock): string => {
  if (!clock) return 'Unlimited';
  const total = clock.initial + 40 * clock.increment;
  if (total < 30) return 'UltraBullet';
  if (total < 180) return 'Bullet';
  if (total < 480) return 'Blitz';
  if (total < 1500) return 'Rapid';
  return 'Classical';
};
