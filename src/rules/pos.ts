// One interface over chessops positions (all lichess variants) and the
// custom Loose positions (fog of war, duck), so the UI never cares which is which.
import { Board } from 'chessops/board';
import { chessgroundDests } from 'chessops/compat';
import { normalizeMove, Position } from 'chessops/chess';
import { INITIAL_FEN, makeFen, parseFen } from 'chessops/fen';
import { makeSanAndPlay, parseSan } from 'chessops/san';
import type { Material } from 'chessops/setup';
import type { Color, Move, NormalMove, Role, Rules, Square, SquareName } from 'chessops/types';
import { isDrop, isNormal } from 'chessops/types';
import { makeSquare, makeUci, opposite, parseSquare, parseUci, squareRank } from 'chessops/util';
import { setupPosition } from 'chessops/variant';
import { Loose, type LooseMode } from './loose';

export type VariantKey =
  | 'standard'
  | 'chess960'
  | 'crazyhouse'
  | 'kingOfTheHill'
  | 'threeCheck'
  | 'antichess'
  | 'atomic'
  | 'horde'
  | 'racingKings'
  | 'fromPosition'
  | 'fogOfWar'
  | 'duck';

export interface VariantInfo {
  key: VariantKey;
  name: string;
  blurb: string;
  rules?: Rules;
  fen: string;
  /** Stockfish (standard chess rules) can evaluate it. */
  engine: boolean;
}

export const VARIANTS: VariantInfo[] = [
  { key: 'standard', name: 'Standard', blurb: 'Standard rules of chess (FIDE)', rules: 'chess', fen: INITIAL_FEN, engine: true },
  { key: 'crazyhouse', name: 'Crazyhouse', blurb: 'Captured pieces can be dropped back on the board instead of moving a piece.', rules: 'crazyhouse', fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR[] w KQkq - 0 1', engine: false },
  { key: 'chess960', name: 'Chess960', blurb: 'Starting position of the home rank pieces is randomized.', rules: 'chess', fen: INITIAL_FEN, engine: true },
  { key: 'kingOfTheHill', name: 'King of the Hill', blurb: 'Bring your King to the center to win the game.', rules: 'kingofthehill', fen: INITIAL_FEN, engine: false },
  { key: 'threeCheck', name: 'Three-check', blurb: 'Check your opponent 3 times to win the game.', rules: '3check', fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 3+3 0 1', engine: false },
  { key: 'antichess', name: 'Antichess', blurb: 'Lose all your pieces (or get stalemated) to win the game.', rules: 'antichess', fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w - - 0 1', engine: false },
  { key: 'atomic', name: 'Atomic', blurb: 'Nuke your opponent’s king to win.', rules: 'atomic', fen: INITIAL_FEN, engine: false },
  { key: 'horde', name: 'Horde', blurb: 'Destroy the horde to win!', rules: 'horde', fen: 'rnbqkbnr/pppppppp/8/1PP2PP1/PPPPPPPP/PPPPPPPP/PPPPPPPP/PPPPPPPP w kq - 0 1', engine: false },
  { key: 'racingKings', name: 'Racing Kings', blurb: 'Race your King to the eighth rank to win.', rules: 'racingkings', fen: '8/8/8/8/8/8/krbnNBRK/qrbnNBRQ w - - 0 1', engine: false },
  { key: 'fogOfWar', name: 'Fog of War', blurb: 'You only see the squares your pieces can move to. Capture the king to win.', fen: INITIAL_FEN, engine: false },
  { key: 'duck', name: 'Duck Chess', blurb: 'After every move, place the duck to block a square. Capture the king to win.', fen: INITIAL_FEN, engine: false },
  { key: 'fromPosition', name: 'From Position', blurb: 'Custom starting position', rules: 'chess', fen: INITIAL_FEN, engine: true },
];

export const variantInfo = (key: VariantKey): VariantInfo => VARIANTS.find(v => v.key === key) ?? VARIANTS[0];

export type EndStatus =
  | 'mate'
  | 'stalemate'
  | 'variantEnd'
  | 'insufficient'
  | 'kingCaptured';

export interface PosOutcome {
  winner?: Color;
  status: EndStatus;
}

export interface Pos {
  readonly variant: VariantKey;
  readonly turn: Color;
  readonly board: Board;
  readonly pockets?: Material;
  /** Remaining checks before losing, three-check only. */
  readonly checks?: { white: number; black: number };
  readonly duck?: Square;
  /** Duck chess: piece moved, duck placement outstanding. */
  readonly duckPending: boolean;
  readonly halfmoves: number;
  readonly fullmoves: number;
  fen(): string;
  /** Position identity for repetition detection. */
  key(): string;
  clone(): Pos;
  dests(): Map<SquareName, SquareName[]>;
  dropSquares(): SquareName[];
  duckSquares(): SquareName[];
  /** Does moving from->to need a promotion role? */
  needsPromotion(from: SquareName, to: SquareName): boolean;
  /** Plays a move in our UCI dialect and returns its SAN, or undefined if illegal (position untouched). */
  play(uci: string): string | undefined;
  /** Duck chess only: play just the piece half of a move. */
  playPiece(uci: string): string | undefined;
  isCheck(): boolean;
  outcome(): PosOutcome | undefined;
  /** Can `color` still win on the board? Used for timeouts. */
  canWin(color: Color): boolean;
  /** Squares visible to `color`, fog of war only. */
  visible?(color: Color): Set<SquareName>;
  /** Translates SAN to our UCI dialect (for PGN import). */
  sanToUci(san: string): string | undefined;
}

class OpsPos implements Pos {
  duckPending = false;
  constructor(
    readonly variant: VariantKey,
    readonly p: Position,
  ) {}
  get turn() {
    return this.p.turn;
  }
  get board() {
    return this.p.board;
  }
  get pockets() {
    return this.p.pockets;
  }
  get checks() {
    return this.p.remainingChecks;
  }
  get halfmoves() {
    return this.p.halfmoves;
  }
  get fullmoves() {
    return this.p.fullmoves;
  }
  fen() {
    return makeFen(this.p.toSetup());
  }
  key() {
    return makeFen(this.p.toSetup(), { epd: true });
  }
  clone() {
    return new OpsPos(this.variant, this.p.clone());
  }
  dests() {
    return chessgroundDests(this.p, { chess960: this.variant === 'chess960' });
  }
  dropSquares() {
    if (!this.p.pockets) return [];
    return [...this.p.dropDests()].map(makeSquare);
  }
  duckSquares() {
    return [];
  }
  needsPromotion(from: SquareName, to: SquareName) {
    const piece = this.p.board.get(parseSquare(from));
    if (piece?.role !== 'pawn') return false;
    return squareRank(parseSquare(to)) === (this.p.turn === 'white' ? 7 : 0);
  }
  private parse(uci: string): Move | undefined {
    const raw = parseUci(uci);
    if (!raw) return undefined;
    const move = normalizeMove(this.p, raw);
    return this.p.isLegal(move) ? move : undefined;
  }
  play(uci: string) {
    const move = this.parse(uci);
    return move && makeSanAndPlay(this.p, move);
  }
  playPiece() {
    return undefined;
  }
  isCheck() {
    return this.p.isCheck();
  }
  outcome(): PosOutcome | undefined {
    const p = this.p;
    if (p.isVariantEnd()) return { winner: p.variantOutcome()?.winner, status: 'variantEnd' };
    if (p.isCheckmate()) return { winner: opposite(p.turn), status: 'mate' };
    if (p.isStalemate()) return { winner: p.outcome()?.winner, status: 'stalemate' };
    if (p.isInsufficientMaterial()) return { status: 'insufficient' };
    return undefined;
  }
  canWin(color: Color) {
    return !this.p.hasInsufficientMaterial(color);
  }
  sanToUci(san: string) {
    const move = parseSan(this.p, san);
    return move && makeUci(move);
  }
}

class LoosePos implements Pos {
  constructor(
    readonly variant: VariantKey,
    readonly p: Loose,
  ) {}
  get turn() {
    return this.p.turn;
  }
  get board() {
    return this.p.board;
  }
  get duck() {
    return this.p.duck;
  }
  get duckPending() {
    return this.p.duckPending;
  }
  get halfmoves() {
    return this.p.halfmoves;
  }
  get fullmoves() {
    return this.p.fullmoves;
  }
  fen() {
    return this.p.fen();
  }
  key() {
    return this.p.fen().split(' ').slice(0, 4).join(' ');
  }
  clone() {
    return new LoosePos(this.variant, this.p.clone());
  }
  dests() {
    const out = new Map<SquareName, SquareName[]>();
    for (const [from, set] of this.p.allDests()) {
      const keys: SquareName[] = [];
      for (const to of set) {
        keys.push(makeSquare(to));
        // Castling is stored as king-takes-rook; also offer the familiar two-square king move.
        if (this.p.board.get(from)?.role === 'king' && this.p.board[this.p.turn].has(to)) {
          const file = to > from ? 'g' : 'c';
          keys.push((file + makeSquare(from)[1]) as SquareName);
        }
      }
      out.set(makeSquare(from), keys);
    }
    return out;
  }
  dropSquares() {
    return [];
  }
  duckSquares() {
    return [...this.p.duckDests()].map(makeSquare);
  }
  needsPromotion(from: SquareName, to: SquareName) {
    const piece = this.p.board.get(parseSquare(from));
    if (piece?.role !== 'pawn') return false;
    return squareRank(parseSquare(to)) === (this.p.turn === 'white' ? 7 : 0);
  }
  private parsePiece(uci: string): NormalMove | undefined {
    const move = parseUci(uci);
    if (!move || !isNormal(move)) return undefined;
    return this.p.isLegal(move) ? move : undefined;
  }
  playPiece(uci: string) {
    const move = this.parsePiece(uci);
    if (!move) return undefined;
    const san = this.p.san(move);
    this.p.playPiece(move);
    return san;
  }
  play(uci: string) {
    const [pieceUci, duckName] = uci.split(',');
    if (this.p.mode !== 'duck') return duckName === undefined ? this.playPiece(pieceUci) : undefined;
    const trial = this.p.clone();
    const move = this.parsePiece(pieceUci);
    if (!move) return undefined;
    const san = trial.san(move);
    trial.playPiece(move);
    if (trial.duckPending) {
      const sq = duckName === undefined ? undefined : parseSquare(duckName);
      if (sq === undefined || !trial.placeDuck(sq)) return undefined;
    } else if (duckName !== undefined) return undefined;
    Object.assign(this.p, trial);
    return duckName === undefined ? san : `${san}@${duckName}`;
  }
  isCheck() {
    return false;
  }
  outcome(): PosOutcome | undefined {
    const winner = this.p.winner();
    if (winner) return { winner, status: 'kingCaptured' };
    if (!this.p.duckPending && !this.p.hasMoves()) {
      // Duck chess: the stalemated player wins. Fog of war: draw.
      return this.p.mode === 'duck' ? { winner: this.p.turn, status: 'stalemate' } : { status: 'stalemate' };
    }
    return undefined;
  }
  canWin(color: Color) {
    // Without check, anything that can still capture can win; only a bare king cannot.
    return this.p.board[color].size() > 1;
  }
  visible(color: Color) {
    return new Set([...this.p.visible(color)].map(makeSquare));
  }
  sanToUci(san: string) {
    const [pieceSan, duckName] = san.replace(/[+#!?]+$/, '').split('@');
    for (const [from, set] of this.p.allDests()) {
      for (const to of set) {
        const piece = this.p.board.get(from)!;
        const promos: (Role | undefined)[] =
          piece.role === 'pawn' && squareRank(to) === (this.p.turn === 'white' ? 7 : 0)
            ? ['queen', 'rook', 'bishop', 'knight']
            : [undefined];
        for (const promotion of promos) {
          const move = { from, to, promotion };
          if (this.p.san(move).replace('#', '') === pieceSan) {
            return makeUci(move) + (duckName ? ',' + duckName : '');
          }
        }
      }
    }
    return undefined;
  }
}

export const isLooseVariant = (v: VariantKey): v is LooseMode => v === 'fogOfWar' || v === 'duck';

export const makePos = (variant: VariantKey, fen?: string): Pos | undefined => {
  const info = variantInfo(variant);
  const useFen = fen ?? info.fen;
  if (isLooseVariant(variant)) {
    const loose = Loose.fromFen(variant, useFen);
    return loose && new LoosePos(variant, loose);
  }
  const setup = parseFen(useFen);
  if (setup.isErr) return undefined;
  const pos = setupPosition(info.rules!, setup.value);
  if (pos.isErr) return undefined;
  return new OpsPos(variant, pos.value);
};

/** Scharnagl numbering: 0..959 -> back rank. 518 is the standard position. */
export const chess960Fen = (n = Math.floor(Math.random() * 960)): string => {
  const rank: (string | undefined)[] = Array(8).fill(undefined);
  rank[(n % 4) * 2 + 1] = 'b';
  n = Math.floor(n / 4);
  rank[(n % 4) * 2] = 'b';
  n = Math.floor(n / 4);
  const place = (index: number, piece: string) => {
    for (let i = 0; i < 8; i++) {
      if (rank[i] === undefined) {
        if (index === 0) {
          rank[i] = piece;
          return;
        }
        index--;
      }
    }
  };
  place(n % 6, 'q');
  n = Math.floor(n / 6);
  const knights = [
    [0, 1], [0, 2], [0, 3], [0, 4], [1, 2], [1, 3], [1, 4], [2, 3], [2, 4], [3, 4],
  ][n];
  place(knights[1], 'n');
  place(knights[0], 'n');
  place(0, 'r');
  place(0, 'k');
  place(0, 'r');
  const back = rank.join('');
  return `${back}/pppppppp/8/8/8/8/PPPPPPPP/${back.toUpperCase()} w KQkq - 0 1`;
};

export const initialFen = (variant: VariantKey): string =>
  variant === 'chess960' ? chess960Fen() : variantInfo(variant).fen;

export interface Replay {
  pos: Pos;
  sans: string[];
  fens: string[];
  /** Number of times the final position has occurred. */
  repetitions: number;
}

/** Replays a move list; stops at the first illegal move. */
export const replay = (variant: VariantKey, fen: string, moves: string[]): Replay | undefined => {
  const pos = makePos(variant, fen);
  if (!pos) return undefined;
  const sans: string[] = [];
  const fens = [pos.fen()];
  const counts = new Map<string, number>();
  const bump = () => {
    const k = pos.key();
    const n = (counts.get(k) ?? 0) + 1;
    counts.set(k, n);
    return n;
  };
  let repetitions = bump();
  for (const uci of moves) {
    const san = pos.play(uci);
    if (san === undefined) break;
    sans.push(san);
    fens.push(pos.fen());
    repetitions = bump();
  }
  return { pos, sans, fens, repetitions };
};

export { isDrop };
