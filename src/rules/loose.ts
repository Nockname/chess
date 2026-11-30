// Rules for the two variants chessops does not know: Fog of War and Duck Chess.
// Both drop the concept of check: moves are pseudo-legal and the game is won
// by capturing the king.
import { attacks, pawnAttacks } from 'chessops/attacks';
import { Board } from 'chessops/board';
import { Castles } from 'chessops/chess';
import { makeBoardFen, parseFen } from 'chessops/fen';
import { SquareSet } from 'chessops/squareSet';
import type { CastlingSide, Color, NormalMove, Role, Square } from 'chessops/types';
import {
  kingCastlesTo,
  makeSquare,
  opposite,
  parseSquare,
  rookCastlesTo,
  squareFile,
  squareRank,
} from 'chessops/util';

export type LooseMode = 'fogOfWar' | 'duck';

const expandBoard = (part: string): string[] => {
  const out: string[] = [];
  for (const ch of part) {
    if (ch === '/') continue;
    if (ch >= '1' && ch <= '8') for (let i = 0; i < +ch; i++) out.push('');
    else out.push(ch);
  }
  return out;
};

const compressBoard = (cells: string[]): string => {
  let s = '';
  for (let r = 0; r < 8; r++) {
    let empty = 0;
    for (let f = 0; f < 8; f++) {
      const c = cells[r * 8 + f];
      if (!c) empty++;
      else {
        if (empty) s += empty;
        empty = 0;
        s += c;
      }
    }
    if (empty) s += empty;
    if (r < 7) s += '/';
  }
  return s;
};

const ROLE_LETTER: Record<Role, string> = {
  pawn: '',
  knight: 'N',
  bishop: 'B',
  rook: 'R',
  queen: 'Q',
  king: 'K',
};

export class Loose {
  board!: Board;
  turn: Color = 'white';
  castles!: Castles;
  epSquare: Square | undefined;
  halfmoves = 0;
  fullmoves = 1;
  duck: Square | undefined;
  /** Duck chess: the piece has moved and the duck still has to be placed. */
  duckPending = false;

  private constructor(readonly mode: LooseMode) {}

  static fromFen(mode: LooseMode, fen: string): Loose | undefined {
    const parts = fen.trim().split(/\s+/);
    const cells = expandBoard(parts[0]);
    if (cells.length !== 64) return undefined;
    let duck: Square | undefined;
    const idx = cells.indexOf('*');
    if (idx >= 0) {
      duck = (7 - Math.floor(idx / 8)) * 8 + (idx % 8);
      cells[idx] = '';
    }
    if (cells.includes('*')) return undefined;
    parts[0] = compressBoard(cells);
    const res = parseFen(parts.join(' '));
    if (res.isErr) return undefined;
    const setup = res.value;
    const pos = new Loose(mode);
    pos.board = setup.board;
    pos.turn = setup.turn;
    pos.castles = Castles.fromSetup(setup);
    pos.epSquare = setup.epSquare;
    pos.halfmoves = setup.halfmoves;
    pos.fullmoves = setup.fullmoves;
    pos.duck = mode === 'duck' ? duck : undefined;
    if (pos.board.king.size() > 2 || pos.board.king.isEmpty()) return undefined;
    return pos;
  }

  clone(): Loose {
    const pos = new Loose(this.mode);
    pos.board = this.board.clone();
    pos.turn = this.turn;
    pos.castles = this.castles.clone();
    pos.epSquare = this.epSquare;
    pos.halfmoves = this.halfmoves;
    pos.fullmoves = this.fullmoves;
    pos.duck = this.duck;
    pos.duckPending = this.duckPending;
    return pos;
  }

  fen(): string {
    const cells = expandBoard(makeBoardFen(this.board));
    if (this.duck !== undefined) cells[(7 - squareRank(this.duck)) * 8 + squareFile(this.duck)] = '*';
    let castling = '';
    for (const color of ['white', 'black'] as const) {
      for (const side of ['h', 'a'] as const) {
        if (this.castles.rook[color][side] !== undefined) {
          const ch = side === 'h' ? 'k' : 'q';
          castling += color === 'white' ? ch.toUpperCase() : ch;
        }
      }
    }
    return [
      compressBoard(cells),
      this.turn[0],
      castling || '-',
      this.epSquare !== undefined ? makeSquare(this.epSquare) : '-',
      this.halfmoves,
      this.fullmoves,
    ].join(' ');
  }

  occupied(): SquareSet {
    return this.duck !== undefined ? this.board.occupied.with(this.duck) : this.board.occupied;
  }

  kingOf(color: Color): Square | undefined {
    return this.board.pieces(color, 'king').first();
  }

  /** Pseudo-legal destinations. Castling is encoded as king-takes-own-rook. */
  dests(square: Square, color: Color = this.turn): SquareSet {
    const piece = this.board.get(square);
    if (!piece || piece.color !== color) return SquareSet.empty();
    const occ = this.occupied();
    let d: SquareSet;
    if (piece.role === 'pawn') {
      let targets = this.board[opposite(color)];
      if (this.epSquare !== undefined && color === this.turn) targets = targets.with(this.epSquare);
      d = pawnAttacks(color, square).intersect(targets);
      const delta = color === 'white' ? 8 : -8;
      const step = square + delta;
      if (step >= 0 && step < 64 && !occ.has(step)) {
        d = d.with(step);
        const startRank = color === 'white' ? 1 : 6;
        const step2 = step + delta;
        if (squareRank(square) === startRank && !occ.has(step2)) d = d.with(step2);
      }
    } else {
      d = attacks(piece, square, occ).diff(this.board[color]);
    }
    if (this.duck !== undefined) d = d.without(this.duck);
    if (piece.role === 'king') {
      for (const side of ['a', 'h'] as const) {
        const rook = this.castles.rook[color][side];
        if (rook !== undefined && !this.castles.path[color][side].intersects(occ)) d = d.with(rook);
      }
    }
    return d;
  }

  allDests(color: Color = this.turn): Map<Square, SquareSet> {
    const out = new Map<Square, SquareSet>();
    if (this.duckPending || this.winner()) return out;
    for (const sq of this.board[color]) {
      const d = this.dests(sq, color);
      if (d.nonEmpty()) out.set(sq, d);
    }
    return out;
  }

  /** Squares `color` can see in Fog of War: own pieces plus everywhere they can move. */
  visible(color: Color): SquareSet {
    let v = this.board[color];
    for (const sq of this.board[color]) v = v.union(this.dests(sq, color));
    return v;
  }

  castlingSide(move: NormalMove): CastlingSide | undefined {
    const piece = this.board.get(move.from);
    if (piece?.role !== 'king') return undefined;
    const delta = move.to - move.from;
    if (Math.abs(delta) !== 2 && !this.board[this.turn].has(move.to)) return undefined;
    return delta > 0 ? 'h' : 'a';
  }

  normalize(move: NormalMove): NormalMove {
    const side = this.castlingSide(move);
    if (!side) return move;
    const rook = this.castles.rook[this.turn][side];
    return rook === undefined ? move : { from: move.from, to: rook };
  }

  isLegal(move: NormalMove): boolean {
    if (this.duckPending || this.winner()) return false;
    const m = this.normalize(move);
    const piece = this.board.get(m.from);
    if (!piece || piece.color !== this.turn) return false;
    if (!this.dests(m.from).has(m.to)) return false;
    const lastRank = this.turn === 'white' ? 7 : 0;
    const promotes = piece.role === 'pawn' && squareRank(m.to) === lastRank;
    if (promotes !== !!m.promotion) return false;
    if (m.promotion === 'pawn' || m.promotion === 'king') return false;
    return true;
  }

  san(move: NormalMove): string {
    const m = this.normalize(move);
    const piece = this.board.get(m.from)!;
    const side = this.castlingSide(m);
    if (side) return side === 'h' ? 'O-O' : 'O-O-O';
    const victim = this.board.get(m.to);
    const capture = !!victim || (piece.role === 'pawn' && squareFile(m.from) !== squareFile(m.to));
    let s = ROLE_LETTER[piece.role];
    if (piece.role === 'pawn') {
      if (capture) s += makeSquare(m.from)[0];
    } else {
      let others = SquareSet.empty();
      for (const sq of this.board.pieces(this.turn, piece.role)) {
        if (sq !== m.from && this.dests(sq).has(m.to)) others = others.with(sq);
      }
      if (others.nonEmpty()) {
        let sameFile = false;
        let sameRank = false;
        for (const sq of others) {
          if (squareFile(sq) === squareFile(m.from)) sameFile = true;
          if (squareRank(sq) === squareRank(m.from)) sameRank = true;
        }
        const name = makeSquare(m.from);
        s += !sameFile ? name[0] : !sameRank ? name[1] : name;
      }
    }
    if (capture) s += 'x';
    s += makeSquare(m.to);
    if (m.promotion) s += '=' + ROLE_LETTER[m.promotion];
    if (victim?.role === 'king') s += '#';
    return s;
  }

  /** Plays the piece part of a move. In duck chess the turn only passes after placeDuck. */
  playPiece(move: NormalMove): void {
    const m = this.normalize(move);
    const turn = this.turn;
    const ep = this.epSquare;
    const side = this.castlingSide(m);
    this.epSquare = undefined;
    this.halfmoves += 1;
    const piece = this.board.take(m.from)!;
    let captured = false;
    if (piece.role === 'pawn') {
      this.halfmoves = 0;
      if (m.to === ep) {
        this.board.take(m.to + (turn === 'white' ? -8 : 8));
        captured = true;
      }
      const delta = m.from - m.to;
      if (Math.abs(delta) === 16) this.epSquare = (m.from + m.to) >> 1;
      if (m.promotion) piece.role = m.promotion;
    } else if (piece.role === 'rook') {
      this.castles.discardRook(m.from);
    } else if (piece.role === 'king') {
      if (side) {
        const rookFrom = this.castles.rook[turn][side];
        if (rookFrom !== undefined) {
          const rook = this.board.take(rookFrom)!;
          this.board.set(kingCastlesTo(turn, side), piece);
          this.board.set(rookCastlesTo(turn, side), rook);
        }
      }
      this.castles.discardColor(turn);
    }
    if (!side) {
      const victim = this.board.set(m.to, piece);
      if (victim) {
        captured = true;
        if (victim.role === 'rook') this.castles.discardRook(m.to);
        if (victim.role === 'king') this.castles.discardColor(victim.color);
      }
    }
    if (captured) this.halfmoves = 0;
    if (this.mode === 'duck' && !this.winner()) this.duckPending = true;
    else this.passTurn();
  }

  private passTurn(): void {
    if (this.turn === 'black') this.fullmoves += 1;
    this.turn = opposite(this.turn);
    this.duckPending = false;
  }

  duckDests(): SquareSet {
    if (!this.duckPending) return SquareSet.empty();
    let d = SquareSet.full().diff(this.board.occupied);
    if (this.duck !== undefined) d = d.without(this.duck);
    return d;
  }

  placeDuck(square: Square): boolean {
    if (!this.duckDests().has(square)) return false;
    this.duck = square;
    this.passTurn();
    return true;
  }

  winner(): Color | undefined {
    const white = this.board.pieces('white', 'king').nonEmpty();
    const black = this.board.pieces('black', 'king').nonEmpty();
    if (white && !black) return 'white';
    if (black && !white) return 'black';
    return undefined;
  }

  hasMoves(): boolean {
    for (const sq of this.board[this.turn]) if (this.dests(sq).nonEmpty()) return true;
    return false;
  }
}

export const parseDuckSquare = (s: string | undefined): Square | undefined =>
  s === undefined ? undefined : parseSquare(s);
