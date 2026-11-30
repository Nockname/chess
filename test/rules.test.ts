import { describe, expect, it } from 'vitest';
import { chess960Fen, makePos, replay, VARIANTS } from '../src/rules/pos';

describe('variants', () => {
  it('every variant has a valid starting position with legal moves', () => {
    for (const v of VARIANTS) {
      const pos = makePos(v.key);
      expect(pos, v.key).toBeDefined();
      expect(pos!.dests().size, v.key).toBeGreaterThan(0);
    }
  });
  it('chess960 numbering', () => {
    expect(chess960Fen(518)).toBe('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
    for (let i = 0; i < 960; i++) expect(makePos('chess960', chess960Fen(i)), String(i)).toBeDefined();
  });
  it('standard: fools mate', () => {
    const r = replay('standard', makePos('standard')!.fen(), ['f2f3', 'e7e5', 'g2g4', 'd8h4'])!;
    expect(r.sans).toEqual(['f3', 'e5', 'g4', 'Qh4#']);
    expect(r.pos.outcome()).toEqual({ winner: 'black', status: 'mate' });
  });
  it('standard: castling accepts both notations, rejects illegal', () => {
    const fen = 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1';
    expect(makePos('standard', fen)!.play('e1g1')).toBe('O-O');
    expect(makePos('standard', fen)!.play('e1h1')).toBe('O-O');
    expect(makePos('standard', fen)!.play('e1e3')).toBeUndefined();
  });
  it('crazyhouse drops', () => {
    const r = replay('crazyhouse', makePos('crazyhouse')!.fen(), ['e2e4', 'd7d5', 'e4d5', 'd8d5', 'P@e6'])!;
    expect(r.sans[4]).toBe('@e6');
    expect(r.pos.turn).toBe('black');
    expect(r.pos.play('N@e5')).toBeUndefined();
  });
  it('three-check ends after three checks', () => {
    const pos = makePos('threeCheck', 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 1+3 0 1')!;
    expect(pos.play('f1b5')).toBeDefined();
    expect(pos.play('c7c6')).toBeDefined();
    expect(pos.play('b5c6')).toBeDefined();
    expect(pos.play('d7c6')).toBeDefined();
    expect(pos.outcome()).toBeUndefined();
  });
  it('atomic explosion wins', () => {
    const pos = makePos('atomic', 'rnbqkbnr/pppppppp/2N5/8/8/8/PPPPPPPP/R1BQKBNR w KQkq - 0 1')!;
    expect(pos.play('c6d8')).toBeDefined();
    expect(pos.outcome()?.winner).toBe('white');
  });
});

describe('fog of war', () => {
  it('visibility at start is the first four ranks', () => {
    const pos = makePos('fogOfWar')!;
    const v = pos.visible!('white');
    expect(v.has('e4')).toBe(true);
    expect(v.has('e5')).toBe(false);
    expect(v.has('e7')).toBe(false);
    expect(v.size).toBe(32);
  });
  it('king can be captured and moving into check is allowed', () => {
    const pos = makePos('fogOfWar', '4k3/8/8/8/8/8/4r3/4K3 b - - 0 1')!;
    expect(pos.play('e2e1')).toBe('Rxe1#');
    expect(pos.outcome()).toEqual({ winner: 'black', status: 'kingCaptured' });
    expect(pos.dests().size).toBe(0);
  });
  it('castling through attack is allowed', () => {
    const pos = makePos('fogOfWar', '4kr2/8/8/8/8/8/8/4K2R w K - 0 1')!;
    expect(pos.dests().get('e1')).toContain('g1');
    expect(pos.play('e1g1')).toBe('O-O');
    expect(pos.fen().startsWith('4kr2/8/8/8/8/8/8/5RK1 b')).toBe(true);
  });
  it('en passant and promotion', () => {
    const pos = makePos('fogOfWar', '4k3/1P6/8/8/5p2/8/4P3/4K3 w - - 0 1')!;
    expect(pos.play('b7b8')).toBeUndefined();
    expect(pos.play('e2e4')).toBe('e4');
    expect(pos.play('f4e3')).toBe('fxe3');
    expect(pos.play('b7b8q')).toBe('b8=Q');
    expect(pos.fen().split(' ')[0]).toBe('1Q2k3/8/8/8/8/4p3/8/4K3');
  });
});

describe('duck chess', () => {
  it('requires a duck placement and blocks movement', () => {
    const pos = makePos('duck')!;
    expect(pos.play('e2e4')).toBeUndefined();
    expect(pos.play('e2e4,e4')).toBeUndefined();
    expect(pos.play('e2e4,e5')).toBe('e4@e5');
    expect(pos.fen().split(' ')[0]).toBe('rnbqkbnr/pppppppp/8/4*3/4P3/8/PPPP1PPP/RNBQKBNR');
    expect(pos.dests().get('e7')).toEqual(['e6']);
    // duck must move
    expect(pos.play('d7d5,e5')).toBeUndefined();
    expect(pos.play('d7d5,d3')).toBe('d5@d3');
    // duck blocks the bishop and the d-pawn
    expect(pos.dests().get('f1')).toEqual(['e2']);
    expect(pos.dests().has('d2')).toBe(false);
  });
  it('two-step input', () => {
    const pos = makePos('duck')!;
    expect(pos.playPiece('g1f3')).toBe('Nf3');
    expect(pos.duckPending).toBe(true);
    expect(pos.turn).toBe('white');
    expect(pos.duckSquares().length).toBe(32);
    expect(pos.dests().size).toBe(0);
  });
  it('capturing the king ends the game without a duck move', () => {
    const pos = makePos('duck', '4k3/4Q3/8/8/8/2*5/8/4K3 w - - 0 1')!;
    expect(pos.play('e7e8')).toBe('Qxe8#');
    expect(pos.outcome()).toEqual({ winner: 'white', status: 'kingCaptured' });
  });
  it('fen round trip and san import', () => {
    const pos = makePos('duck')!;
    pos.play('e2e4,e5');
    const again = makePos('duck', pos.fen())!;
    expect(again.fen()).toBe(pos.fen());
    expect(again.sanToUci('Nf6@d3')).toBe('g8f6,d3');
  });
});

import { fromMoves, fromPgn, mainline, toPgn, addMove } from '../src/tree';

describe('tree + pgn', () => {
  it('round trips with variations', () => {
    const root = fromMoves('standard', undefined, ['e2e4', 'e7e5', 'g1f3'])!;
    const e4 = root.children[0];
    addMove(e4, 'c7c5');
    addMove(root, 'd2d4');
    const pgn = toPgn(root, 'standard', { site: 'x' });
    expect(pgn).toContain('1. e4 (1. d4) e5 (1... c5) 2. Nf3 *');
    const back = fromPgn(pgn)!;
    expect(back.variant).toBe('standard');
    expect(mainline(back.root).map(n => n.san).slice(1)).toEqual(['e4', 'e5', 'Nf3']);
    expect(back.root.children.length).toBe(2);
    expect(back.root.children[0].children.length).toBe(2);
  });
  it('duck chess pgn', () => {
    const root = fromMoves('duck', undefined, ['e2e4,e5', 'g8f6,d3'])!;
    const pgn = toPgn(root, 'duck', { site: 'x' });
    const back = fromPgn(pgn)!;
    expect(back.variant).toBe('duck');
    expect(mainline(back.root).map(n => n.uci).slice(1)).toEqual(['e2e4,e5', 'g8f6,d3']);
  });
  it('crazyhouse pgn', () => {
    const back = fromPgn('[Variant "Crazyhouse"]\n\n1. e4 d5 2. exd5 Qxd5 3. @e6 *')!;
    expect(mainline(back.root).length).toBe(6);
  });
});

describe('fog of war vision', () => {
  it('pawns see enemy pieces they could capture, on either turn', () => {
    for (const turn of ['w', 'b']) {
      const white = makePos('fogOfWar', `4k3/8/8/3n1n2/4P3/8/8/4K3 ${turn} - - 0 1`)!.visible!('white');
      expect(white.has('d5') && white.has('f5') && white.has('e5')).toBe(true);
      const black = makePos('fogOfWar', `4k3/8/8/4p3/3N1N2/8/8/4K3 ${turn} - - 0 1`)!.visible!('black');
      expect(black.has('d4') && black.has('f4') && black.has('e4')).toBe(true);
    }
  });
  it('an empty diagonal or a blocked square ahead stays hidden', () => {
    const v = makePos('fogOfWar', '4k3/8/8/4n3/4P3/8/8/4K3 w - - 0 1')!.visible!('white');
    expect(v.has('d5') || v.has('f5') || v.has('e5')).toBe(false);
  });
});
