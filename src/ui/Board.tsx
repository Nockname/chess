import { Chessground } from 'chessground';
import type { Api } from 'chessground/api';
import type { Config } from 'chessground/config';
import type { DrawShape } from 'chessground/draw';
import type { Key, Piece as CgPiece } from 'chessground/types';
import { makeBoardFen } from 'chessops/fen';
import type { Color, Role, SquareName } from 'chessops/types';
import { makeSquare, opposite, roleToChar } from 'chessops/util';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Pos } from '../rules/pos';
import { prefs } from '../store';

export interface BoardProps {
  pos: Pos;
  orientation: Color;
  /** Who may move pieces. Leave undefined for a read-only board. */
  movable?: Color | 'both';
  /** Our UCI dialect; highlighted on the board. */
  lastMove?: string;
  /** Fog of war: only show what this colour can see. */
  fogFor?: Color;
  premoves?: boolean;
  shapes?: DrawShape[];
  onMove?: (uci: string) => void;
}

type Pending =
  | { kind: 'promotion'; from: SquareName; to: SquareName }
  | { kind: 'duck'; uci: string; pos: Pos };

const ALL_KEYS: SquareName[] = Array.from({ length: 64 }, (_, i) => makeSquare(i));

const lastMoveKeys = (uci: string | undefined): Key[] | undefined => {
  if (!uci) return undefined;
  const piece = uci.split(',')[0];
  if (piece[1] === '@') return [piece.slice(2, 4) as Key];
  return [piece.slice(0, 2) as Key, piece.slice(2, 4) as Key];
};

const POCKET_ROLES: Role[] = ['pawn', 'knight', 'bishop', 'rook', 'queen'];

export interface BoardView {
  /** `div.cg-wrap` plus overlays; put it inside lichess' `.main-board` container. */
  board: preact.ComponentChildren;
  /** Crazyhouse pocket in lichess markup, or null when the variant has none. */
  pocket: (position: 'top' | 'bottom') => preact.ComponentChildren;
}

/**
 * The board, split into the pieces lichess lays out separately: the board itself
 * and the two crazyhouse pockets (which live in the surrounding page grid).
 */
export function useBoard(props: BoardProps): BoardView {
  const el = useRef<HTMLDivElement>(null);
  const cg = useRef<Api | undefined>(undefined);
  const latest = useRef(props);
  latest.current = props;
  const [pending, setPending] = useState<Pending>();
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  const [nonce, setNonce] = useState(0);
  const resync = () => setNonce(n => n + 1);
  const { pos, orientation, movable, fogFor } = props;
  const fen = pos.fen();

  // A pending promotion / duck placement belongs to one position only.
  useEffect(() => setPending(undefined), [fen]);

  const submit = (uci: string) => {
    const p = latest.current;
    if (p.pos.variant === 'duck') {
      const half = p.pos.clone();
      if (half.playPiece(uci) === undefined) return resync();
      if (half.duckPending) return setPending({ kind: 'duck', uci, pos: half });
    }
    p.onMove?.(uci);
    resync();
  };

  useEffect(() => {
    if (!el.current) return;
    cg.current = Chessground(el.current, {
      animation: { duration: 200 },
      addDimensionsCssVarsTo: document.body,
      movable: { free: false, showDests: true, rookCastle: true },
      draggable: { showGhost: true },
      drawable: { enabled: true },
      highlight: { lastMove: true, check: true },
      events: {
        select: key => {
          const pend = pendingRef.current;
          if (pend?.kind === 'duck' && pend.pos.duckSquares().includes(key as SquareName)) {
            setPending(undefined);
            latest.current.onMove?.(`${pend.uci},${key}`);
          }
        },
      },
    });
    return () => cg.current?.destroy();
  }, []);

  useEffect(() => {
    const api = cg.current;
    if (!api) return;
    const shown = pending?.kind === 'duck' ? pending.pos : pos;
    const board = shown.board.clone();
    const custom = new Map<Key, string>();
    let visible: Set<SquareName> | undefined;
    if (fogFor && shown.visible) {
      visible = shown.visible(fogFor);
      for (const key of ALL_KEYS) {
        if (!visible.has(key)) {
          custom.set(key, 'fog');
          board.take(ALL_KEYS.indexOf(key));
        }
      }
    }
    let last = pending?.kind === 'duck' ? lastMoveKeys(pending.uci) : lastMoveKeys(props.lastMove);
    if (visible && last && !last.every(k => visible!.has(k as SquareName))) last = undefined;
    const canMove = !pending && movable !== undefined;
    const color = movable === 'both' ? shown.turn : movable;
    const myTurn = canMove && color === shown.turn;
    const config: Config = {
      fen: makeBoardFen(board),
      orientation,
      turnColor: shown.turn,
      check: shown.isCheck() ? shown.turn : false,
      lastMove: last,
      coordinates: prefs().coords,
      coordinatesOnSquares: false,
      highlight: { custom },
      movable: {
        color: canMove ? color : undefined,
        dests: myTurn ? (shown.dests() as Map<Key, Key[]>) : new Map(),
        events: {
          after: (orig, dest, meta) => {
            const p = latest.current.pos;
            if (p.needsPromotion(orig as SquareName, dest as SquareName)) {
              if (meta.premove) submit(orig + dest + 'q');
              else setPending({ kind: 'promotion', from: orig as SquareName, to: dest as SquareName });
            } else submit(orig + dest);
          },
          afterNewPiece: (role, key) => submit(`${roleToChar(role).toUpperCase()}@${key}`),
        },
      },
      premovable: { enabled: !!props.premoves },
      predroppable: { enabled: !!props.premoves && !!shown.pockets },
      drawable: { autoShapes: props.shapes ?? [] },
      selectable: { enabled: !pending },
    };
    api.set(config);
    if (shown.duck !== undefined) {
      // The duck rides along as a pseudo-piece chessground merely draws.
      api.setPieces(new Map([[makeSquare(shown.duck) as Key, { role: 'duck', color: 'white' } as unknown as CgPiece]]));
    }
    if (myTurn && props.premoves) {
      const drops = shown.dropSquares();
      if (!api.playPremove()) api.playPredrop(drop => drops.includes(drop.key as SquareName));
    }
  }, [fen, orientation, movable, fogFor, pending, nonce, props.lastMove, props.shapes, props.premoves]);

  useEffect(() => {
    const onPrefs = () => resync();
    window.addEventListener('prefs', onPrefs);
    return () => window.removeEventListener('prefs', onPrefs);
  }, []);

  const choosePromotion = (role: Role | undefined) => {
    if (pending?.kind !== 'promotion') return;
    setPending(undefined);
    if (role) submit(pending.from + pending.to + roleToChar(role));
    else resync();
  };

  const startDrop = (role: Role, color: Color, e: MouseEvent | TouchEvent) => {
    // Off-turn drags become predrops when premoves are on.
    const turnOk = movable === 'both' ? pos.turn === color : movable === color && (pos.turn === color || !!props.premoves);
    if (!turnOk || pending || !cg.current) return;
    e.preventDefault();
    cg.current.dragNewPiece({ role, color }, e as any);
  };

  const pocket = (position: 'top' | 'bottom') => {
    if (!pos.pockets) return null;
    const color = position === 'bottom' ? orientation : opposite(orientation);
    const side = pos.pockets[color];
    const usable = movable === 'both' ? pos.turn === color : movable === color;
    return (
      <div class={`pocket is2d pocket-${position} pos-${orientation} ${usable ? 'usable' : ''}`}>
        {POCKET_ROLES.map(role => (
          <div class="pocket-c1">
            <div class="pocket-c2">
              <piece
                class={`${role} ${color}`}
                data-role={role}
                data-color={color}
                data-nb={side[role]}
                onMouseDown={(e: MouseEvent) => side[role] && startDrop(role, color, e)}
                onTouchStart={(e: TouchEvent) => side[role] && startDrop(role, color, e)}
              />
            </div>
          </div>
        ))}
      </div>
    );
  };

  const promoColor = pos.turn;
  const promoRoles: Role[] = ['queen', 'knight', 'rook', 'bishop'];
  if (pos.variant === 'antichess') promoRoles.push('king');
  let promoLeft = 0;
  if (pending?.kind === 'promotion') {
    const file = pending.to.charCodeAt(0) - 97;
    promoLeft = (orientation === 'white' ? file : 7 - file) * 12.5;
  }

  const board = (
    <>
      <div class="cg-wrap" ref={el} />
      {pending?.kind === 'promotion' && (
        <div id="promotion-choice" class={promoColor === orientation ? 'top' : 'bottom'} onClick={() => choosePromotion(undefined)}>
          {promoRoles.map((role, i) => (
            <square
              style={{ top: `${(promoColor === orientation ? i : 7 - i) * 12.5}%`, left: `${promoLeft}%` }}
              onClick={(e: MouseEvent) => {
                e.stopPropagation();
                choosePromotion(role);
              }}
            >
              <piece class={`${role} ${promoColor}`} />
            </square>
          ))}
        </div>
      )}
      {pending?.kind === 'duck' && (
        <div class="duck-hint">
          Click an empty square to place the duck
          <button onClick={() => setPending(undefined)}>Undo move</button>
        </div>
      )}
    </>
  );

  return { board, pocket };
}

