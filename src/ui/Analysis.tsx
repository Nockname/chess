// The analysis board. The markup mirrors lila's analyse page (ui/analyse/src/view,
// ui/analyse/src/treeView, ui/lib/src/ceval/view) so that its stylesheets apply as is.
import type { DrawShape } from 'chessground/draw';
import type { Key } from 'chessground/types';
import type { Color } from 'chessops/types';
import type { ComponentChildren, HTMLAttributes, JSX } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'preact/hooks';
import { usePageCss, useCss } from '../css';
import { Engine, ENGINE_NAME, formatScore, winningChances, type EngineInfo, type Score } from '../engine';
import { scoreText } from '../game/ctrl';
import { timeControlLabel } from '../game/types';
import { licon } from '../licon';
import { chess960Fen, VARIANTS, variantInfo, type Pos, type VariantKey } from '../rules/pos';
import { play as playSound } from '../sound';
import { loadGame, prefs, setPrefs } from '../store';
import {
  addMove,
  deleteNode,
  fromMoves,
  fromPgn,
  isOnMainline,
  mainline,
  makeRoot,
  promote,
  toPgn,
  type PgnMeta,
  type TreeNode,
} from '../tree';
import extra from './analyse.extra.css?inline';
import { useBoard } from './Board';

const LIVE_DEPTH = 24;
const REVIEW_DEPTH = 14;
const MAX_PV_MOVES = 16;
const MAX_MULTI_PV = 5;

// lila's stylesheets target these custom elements by tag name.
const tag = (name: string) => name as unknown as (props: HTMLAttributes<HTMLElement> & { p?: string }) => JSX.Element;
const Move = tag('move');
const Index = tag('index');
const San = tag('san');
const Eval = tag('eval');
const Glyph = tag('glyph');
const Interrupt = tag('interrupt');
const Lines = tag('lines');
const Line = tag('line');
const Branch = tag('branch');
const Inline = tag('inline');
const Pearl = tag('pearl');
const Tick = tag('tick');
const Icon = tag('icon');

interface State {
  variant: VariantKey;
  root: TreeNode;
  node: TreeNode;
  meta: PgnMeta;
}

const initialState = (gameId?: string): State => {
  const stored = gameId ? loadGame(gameId)?.game : undefined;
  if (stored) {
    const root = fromMoves(stored.variant, stored.fen, stored.moves);
    if (root) {
      const name = (pid?: string) => (pid && stored.names[pid]) || 'Anonymous';
      return {
        variant: stored.variant,
        root,
        node: root,
        meta: {
          white: name(stored.players.white),
          black: name(stored.players.black),
          result: scoreText(stored).replace(/½/g, '1/2'),
          timeControl: stored.clock ? `${stored.clock.initial}+${stored.clock.increment}` : '-',
          date: new Date(stored.createdAt),
        },
      };
    }
  }
  const root = makeRoot('standard')!;
  return { variant: 'standard', root, node: root, meta: {} };
};

/** PV in SAN, from our UCI. */
const pvSans = (pos: Pos, moves: string[], max = MAX_PV_MOVES): { san: string; uci: string }[] => {
  const p = pos.clone();
  const out: { san: string; uci: string }[] = [];
  for (const uci of moves.slice(0, max)) {
    const san = p.play(uci);
    if (san === undefined) break;
    out.push({ san, uci });
  }
  return out;
};

const terminalScore = (pos: Pos): Score | undefined => {
  const out = pos.outcome();
  if (!out) return undefined;
  return out.winner ? { mate: out.winner === 'white' ? 0.5 : -0.5 } : { cp: 0 };
};

/** Terminal positions carry a pseudo "mate in half a move" score that is never shown as text. */
const isTerminalScore = (s: Score): boolean => s.mate !== undefined && Math.abs(s.mate) < 1;

interface Summary {
  accuracy: number;
  acpl: number;
  inaccuracy: number;
  mistake: number;
  blunder: number;
}

const summarise = (line: TreeNode[]): Record<Color, Summary> | undefined => {
  const blank = () => ({ accuracy: 0, acpl: 0, inaccuracy: 0, mistake: 0, blunder: 0, n: 0 });
  const acc = { white: blank(), black: blank() };
  for (let i = 1; i < line.length; i++) {
    const before = line[i - 1].eval;
    const after = line[i].eval;
    if (!before || !after) return undefined;
    const mover: Color = line[i].pos.turn === 'white' ? 'black' : 'white';
    const sign = mover === 'white' ? 1 : -1;
    const lost = Math.max(0, (winningChances(before) - winningChances(after)) * sign);
    const s = acc[mover];
    s.n++;
    // lichess accuracy curve, on win% (0..100) lost.
    s.accuracy += Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * (lost * 50)) - 3.1669));
    const cp = (x: Score) => (x.mate !== undefined ? Math.sign(x.mate) * 1000 : Math.max(-1000, Math.min(1000, x.cp ?? 0)));
    s.acpl += Math.max(0, (cp(before) - cp(after)) * sign);
    line[i].glyph = lost >= 0.3 ? '??' : lost >= 0.2 ? '?' : lost >= 0.1 ? '?!' : undefined;
    if (line[i].glyph === '??') s.blunder++;
    else if (line[i].glyph === '?') s.mistake++;
    else if (line[i].glyph === '?!') s.inaccuracy++;
  }
  const fin = (s: ReturnType<typeof blank>): Summary => ({
    ...s,
    accuracy: s.n ? Math.round(s.accuracy / s.n) : 0,
    acpl: s.n ? Math.round(s.acpl / s.n) : 0,
  });
  return { white: fin(acc.white), black: fin(acc.black) };
};

const GLYPHS = {
  '?!': { cls: 'inaccuracy', name: 'Inaccuracy' },
  '?': { cls: 'mistake', name: 'Mistake' },
  '??': { cls: 'blunder', name: 'Blunder' },
} as const;

const ADVICES = [
  { symbol: '?!', kind: 'inaccuracy', one: 'inaccuracy', many: 'inaccuracies' },
  { symbol: '?', kind: 'mistake', one: 'mistake', many: 'mistakes' },
  { symbol: '??', kind: 'blunder', one: 'blunder', many: 'blunders' },
] as const;

const VARIANT_ICON: Record<VariantKey, string> = {
  standard: licon.CrownElite,
  fromPosition: licon.CrownElite,
  chess960: licon.DieSix,
  crazyhouse: licon.Crazyhouse,
  kingOfTheHill: licon.FlagKingHill,
  threeCheck: licon.ThreeCheckStack,
  antichess: licon.Antichess,
  atomic: licon.Atom,
  horde: licon.Keypad,
  racingKings: licon.FlagRacingKings,
  fogOfWar: licon.Eye,
  duck: licon.Feather,
};

const STATUS_TEXT = {
  mate: 'Checkmate',
  stalemate: 'Stalemate',
  variantEnd: 'Variant ending',
  insufficient: 'Insufficient material',
  kingCaptured: 'King captured',
} as const;

const plyToTurn = (ply: number): number => Math.floor((ply + 1) / 2);
const evalText = (s: Score): string => formatScore(s).replace('-', '−');
const nodeFullName = (n: TreeNode): string =>
  n.san ? `${plyToTurn(n.ply)}${n.ply % 2 === 1 ? '.' : '...'} ${n.san}` : 'Initial position';

// --- lila's tree view rules (ui/analyse/src/treeView), without comments or collapsing ---

type Disclose = 'expanded' | undefined;

interface LineArgs {
  isMainline: boolean;
  parentNode: TreeNode;
  parentDisclose?: Disclose;
  parenthetical?: boolean;
}

const hasBranching = (node: TreeNode, maxDepth: number): boolean =>
  maxDepth <= 0 || !!node.children[1] || (!!node.children[0] && hasBranching(node.children[0], maxDepth - 1));

const discloseOf = (node: TreeNode, isMainline: boolean): Disclose => {
  const [, second, third] = node.children;
  return third || (second && hasBranching(second, 6)) || (isMainline && second) ? 'expanded' : undefined;
};

const isParenthetical = (node: TreeNode): boolean => {
  const [, second, third] = node.children;
  return !third && !!second && !hasBranching(second, 6);
};

/** How many layout columns lila's CSS is currently using (1 on phones, up to 3). */
const useDisplayColumns = (): number => {
  const [columns, setColumns] = useState(2);
  useLayoutEffect(() => {
    const read = () => setColumns(Number(getComputedStyle(document.body).getPropertyValue('---display-columns')) || 1);
    read();
    window.addEventListener('resize', read);
    return () => window.removeEventListener('resize', read);
  }, []);
  return columns;
};

export function Analysis({ gameId }: { gameId?: string }) {
  usePageCss('analyse');
  useCss('analyse-extra', extra);

  const state = useRef<State | undefined>(undefined);
  state.current ??= initialState(gameId);
  const s = state.current;
  const [, redraw] = useReducer((x: number) => x + 1, 0);
  const [orientation, setOrientation] = useState<Color>('white');
  const [engineOn, setEngineOn] = useState(false);
  const [info, setInfo] = useState<EngineInfo>();
  const [review, setReview] = useState<{ done: number; total: number }>();
  const [error, setError] = useState('');
  /** What the user typed into the PGN box; undefined while it mirrors the tree. */
  const [pgnText, setPgnText] = useState<string>();
  const [multiPv, setMultiPv] = useState(prefs().multiPv);
  const [menuOpen, setMenuOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<{ node: TreeNode; x: number; y: number }>();
  const engine = useRef<Engine | undefined>(undefined);
  const reviewing = useRef(false);
  const mainEl = useRef<HTMLElement>(null);
  const movesEl = useRef<HTMLDivElement>(null);
  const variantToggle = useRef<HTMLInputElement>(null);
  const gaugeLast = useRef(0);
  const columns = useDisplayColumns();

  const canEngine = variantInfo(s.variant).engine;
  const node = s.node;

  const go = (to: TreeNode | undefined) => {
    const cur = state.current!;
    if (!to || to === cur.node) return;
    cur.node = to;
    redraw(0);
  };

  const load = (variant: VariantKey, root: TreeNode | undefined, meta: PgnMeta = {}) => {
    if (!root) return setError('Invalid position');
    setError('');
    stopReview();
    state.current = { variant, root, node: root, meta };
    setInfo(undefined);
    setPgnText(undefined);
    redraw(0);
  };

  const reset = () => load(s.variant, makeRoot(s.variant, s.variant === 'chess960' ? chess960Fen() : undefined));

  const onMove = (uci: string) => {
    const from = state.current!.node;
    const before = from.pos.board.occupied.size();
    const next = addMove(from, uci);
    if (!next) return;
    playSound(next.pos.board.occupied.size() < before ? 'capture' : 'move');
    setPgnText(undefined);
    go(next);
  };

  const flip = () => setOrientation(o => (o === 'white' ? 'black' : 'white'));

  const removeNode = (n: TreeNode) => {
    const cur = state.current!;
    const parent = deleteNode(n);
    if (!parent) return;
    // Step out of the deleted branch if we were inside it.
    for (let at: TreeNode | undefined = cur.node; at; at = at.parent) if (at === n) cur.node = parent;
    redraw(0);
  };

  const promoteNode = (n: TreeNode) => {
    promote(n);
    redraw(0);
  };

  const stopReview = () => {
    reviewing.current = false;
    setReview(undefined);
    engine.current?.stop();
  };

  // Live engine analysis of the current node.
  useEffect(() => {
    if (reviewing.current) return;
    if (!engineOn || !canEngine || node.pos.outcome()) {
      engine.current?.stop();
      setInfo(undefined);
      return;
    }
    engine.current ??= new Engine();
    const target = node;
    setInfo(undefined);
    engine.current.analyse({
      fen: node.fen,
      multiPv,
      depth: LIVE_DEPTH,
      onInfo: i => {
        if (state.current?.node !== target) return;
        const best = i.lines[0];
        if (best && (!target.eval || best.depth >= target.eval.depth)) {
          target.eval = { cp: best.cp, mate: best.mate, depth: best.depth };
        }
        setInfo(i);
      },
    });
  }, [node, engineOn, canEngine, multiPv, review === undefined]);

  useEffect(() => () => engine.current?.destroy(), []);

  const startReview = () => {
    if (!canEngine || reviewing.current) return;
    const line = mainline(s.root);
    engine.current ??= new Engine();
    reviewing.current = true;
    let i = 0;
    const step = () => {
      if (!reviewing.current) return;
      while (i < line.length) {
        const n = line[i];
        const term = terminalScore(n.pos);
        if (term) n.eval = { ...term, depth: 99 };
        if (n.eval && n.eval.depth >= REVIEW_DEPTH) i++;
        else break;
      }
      setReview({ done: i, total: line.length });
      if (i >= line.length) {
        summarise(line);
        reviewing.current = false;
        setReview(undefined);
        return;
      }
      const n = line[i];
      engine.current!.analyse({
        fen: n.fen,
        multiPv: 1,
        depth: REVIEW_DEPTH,
        onInfo: inf => {
          if (!inf.done || !reviewing.current) return;
          const best = inf.lines[0];
          n.eval = best ? { cp: best.cp, mate: best.mate, depth: REVIEW_DEPTH } : { cp: 0, depth: REVIEW_DEPTH };
          step();
        },
      });
    };
    step();
  };

  // Keyboard navigation.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = (e.target as HTMLElement)?.tagName;
      if (el === 'INPUT' || el === 'TEXTAREA' || el === 'SELECT') return;
      const cur = state.current!;
      if (e.key === 'ArrowLeft') go(cur.node.parent);
      else if (e.key === 'ArrowRight') go(cur.node.children[0]);
      else if (e.key === 'ArrowUp') go(cur.root);
      else if (e.key === 'ArrowDown') go(mainline(cur.root).pop());
      else if (e.key === 'f') flip();
      else if (e.key === 'l') setEngineOn(on => !on);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Keep the active move centred in the move list, like lila's autoScroll.
  useEffect(() => {
    const view = movesEl.current;
    if (!view) return;
    const active = view.querySelector<HTMLElement>('.active');
    if (!active) return view.scrollTo({ top: 0 });
    const [m, v] = [active.getBoundingClientRect(), view.getBoundingClientRect()];
    const visible = Math.min(v.bottom, window.innerHeight) - Math.max(v.top, 0);
    view.scrollTo({ top: view.scrollTop + m.top - v.top - (visible - m.height) / 2 });
  }, [node]);

  // lila's layout sizes the tools column from the board's height.
  useLayoutEffect(() => {
    const wrap = mainEl.current?.querySelector<HTMLElement>('.analyse__board .cg-wrap');
    if (!wrap || typeof ResizeObserver === 'undefined') return;
    const style = document.body.style;
    const observer = new ResizeObserver(() => {
      const r = wrap.getBoundingClientRect();
      style.setProperty('---cg-width', `${r.width}px`);
      style.setProperty('---cg-height', `${r.height}px`);
    });
    observer.observe(wrap);
    return () => {
      observer.disconnect();
      style.removeProperty('---cg-width');
      style.removeProperty('---cg-height');
    };
  }, []);

  // Popups close on a click anywhere else.
  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (e.button === 2) return;
      const target = e.target as HTMLElement;
      setContextMenu(undefined);
      if (!target.closest('#ceval-settings, .settings-gear')) setSettingsOpen(false);
      if (!target.closest('.mselect') && variantToggle.current) variantToggle.current.checked = false;
    };
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, []);

  const line = mainline(s.root);
  const summary = useMemo(() => (review ? undefined : summarise(line)), [review, s.root, line.length, line[line.length - 1]?.eval]);

  const outcome = node.pos.outcome();
  const enabled = engineOn && canEngine;
  const liveBest = info && info.fen === node.fen ? info.lines[0] : undefined;
  const bestEval: Score | undefined = liveBest ?? (node.eval && !isTerminalScore(node.eval) ? node.eval : undefined);
  const computing = enabled && !outcome && !info?.done;

  const shapes = useMemo<DrawShape[]>(() => {
    const uci = liveBest?.moves[0];
    if (!uci || !engineOn) return [];
    // Engine castling is king-takes-rook; point the arrow at where the king lands.
    const p = node.pos.clone();
    if (p.play(uci) === undefined) return [];
    let dest = uci.slice(2, 4);
    const from = uci.slice(0, 2);
    if (s.variant !== 'chess960' && node.pos.board.get(parseKey(from))?.role === 'king') {
      if (from === 'e1' && dest === 'h1') dest = 'g1';
      if (from === 'e1' && dest === 'a1') dest = 'c1';
      if (from === 'e8' && dest === 'h8') dest = 'g8';
      if (from === 'e8' && dest === 'a8') dest = 'c8';
    }
    return [{ orig: from as Key, dest: dest as Key, brush: 'paleBlue' }];
  }, [liveBest?.moves[0], engineOn, node]);

  const { board, pocket } = useBoard({ pos: node.pos, orientation, movable: 'both', lastMove: node.uci, shapes, onMove });

  // --- move tree (lila's column view) ---

  const renderIndex = (ply: number, withDots: boolean) => <Index>{plyToTurn(ply) + (withDots ? (ply % 2 === 1 ? '.' : '...') : '')}</Index>;

  const emptyMove = () => <Move class="empty">...</Move>;

  const moveNode = (n: TreeNode, { isMainline, parentNode, parenthetical }: LineArgs) => {
    const withIndex = !isMainline && (n.ply % 2 === 1 || (parentNode.children.length > 1 && (!parenthetical || parentNode.children[0] !== n)));
    const glyph = n.glyph && GLYPHS[n.glyph];
    const classes = [n === node && 'active', contextMenu?.node === n && 'context-menu', glyph?.cls].filter(Boolean).join(' ');
    const ev = n.eval && !isTerminalScore(n.eval) ? n.eval : undefined;
    return (
      <Move
        key={n.id}
        p={String(n.id)}
        class={classes || undefined}
        onClick={() => go(n)}
        onContextMenu={e => {
          e.preventDefault();
          setContextMenu({ node: n, x: e.pageX, y: e.pageY });
        }}
      >
        {withIndex && renderIndex(n.ply, true)}
        <San title={!isMainline && ev ? evalText(ev) : undefined}>{n.san}</San>
        {glyph && <Glyph title={glyph.name}>{n.glyph}</Glyph>}
        {isMainline && ev && <Eval>{evalText(ev)}</Eval>}
      </Move>
    );
  };

  const renderLines = (nodes: TreeNode[], args: LineArgs): ComponentChildren => {
    const { parentDisclose, parentNode, isMainline } = args;
    if (!nodes.length) return null;
    const lineArgs: LineArgs = { parentNode, isMainline: false };
    if (!isMainline && args.parenthetical) return <Inline>{sidelineNodes(nodes, lineArgs)}</Inline>;
    return (
      <Lines class={parentDisclose === 'expanded' && !isMainline ? 'anchor' : undefined}>
        {nodes.map(n => (
          <Line key={n.id}>
            {parentDisclose && <Branch />}
            {sidelineNodes([n], lineArgs)}
          </Line>
        ))}
      </Lines>
    );
  };

  const sidelineNodes = ([child, ...siblings]: TreeNode[], args: LineArgs): ComponentChildren => {
    if (!child) return null;
    const childArgs: LineArgs = {
      isMainline: false,
      parentNode: child,
      parentDisclose: discloseOf(child, false),
      parenthetical: isParenthetical(child),
    };
    return [
      moveNode(child, args),
      args.parenthetical && renderLines(siblings, args),
      child.children.length < 2 || childArgs.parenthetical ? sidelineNodes(child.children, childArgs) : renderLines(child.children, childArgs),
      !args.parenthetical && renderLines(siblings, args),
    ];
  };

  const columnNodes = (): ComponentChildren => {
    const out: ComponentChildren[] = [];
    let parent = s.root;
    while (parent.children.length) {
      const [child, ...siblings] = parent.children;
      const args: LineArgs = { isMainline: true, parentNode: parent, parentDisclose: discloseOf(parent, true) };
      const isWhite = child.ply % 2 === 1;
      if (isWhite) out.push(renderIndex(child.ply, false));
      out.push(moveNode(child, args));
      if (siblings.length) {
        if (isWhite) out.push(emptyMove());
        out.push(<Interrupt class={args.parentDisclose === 'expanded' ? 'anchor' : undefined}>{renderLines(siblings, args)}</Interrupt>);
        if (isWhite && child.children.length) out.push(renderIndex(child.ply, false), emptyMove());
      }
      parent = child;
    }
    return out;
  };

  // --- engine ---

  const renderCevalSwitch = () => (
    <span class="cmn-toggle" role="button">
      <input
        id="cmn-tg-analyse-toggle-ceval"
        type="checkbox"
        checked={enabled}
        onChange={e => setEngineOn((e.target as HTMLInputElement).checked)}
        onClick={e => (e.target as HTMLInputElement).blur()}
      />
      <label for="cmn-tg-analyse-toggle-ceval" title="Toggle local evaluation (L)" />
    </span>
  );

  const renderCeval = () => {
    let pearl: ComponentChildren;
    if (!enabled && !bestEval) pearl = <Icon />;
    else if (bestEval) pearl = formatScore(bestEval);
    else if (!enabled) pearl = <Icon />;
    else if (outcome) pearl = '-';
    else pearl = <Icon class="ddloader" />;
    const percent = outcome || info?.done ? 100 : info ? Math.min(100, (100 * info.depth) / LIVE_DEPTH) : 0;
    const name = [
      <span title={ENGINE_NAME}>{ENGINE_NAME}</span>,
      <span class="technology" title="Single-threaded WebAssembly">
        NNUE
      </span>,
    ];
    const knps = info ? Math.round(info.nps / 1000) : 0;
    return (
      <>
        <div class={`ceval ${enabled ? 'enabled' : ''} ${computing ? 'computing' : ''}`}>
          {renderCevalSwitch()}
          <Pearl>{pearl}</Pearl>
          {enabled ? (
            <div class="engine">
              {name}
              <span class="info">
                {outcome
                  ? 'Game over'
                  : engine.current?.failed
                    ? 'Engine failed'
                    : info
                      ? `Depth ${info.depth}${computing && knps > 0 ? ` · ${knps > 1000 ? (knps / 1000).toFixed(1) + ' Mn/s' : knps + ' kn/s'}` : ''}`
                      : 'Loading engine…'}
              </span>
            </div>
          ) : (
            <div class="engine">
              {name}
              <br />
              in local browser
            </div>
          )}
          <button
            class={`settings-gear ${settingsOpen ? 'active' : ''}`}
            role="button"
            data-icon={licon.Gear}
            title="Engine settings"
            onClick={() => setSettingsOpen(o => !o)}
          />
          {enabled && (
            <div class="bar">
              <span key={node.id} style={{ width: `${percent}%` }} />
            </div>
          )}
        </div>
        {settingsOpen && (
          <div id="ceval-settings-anchor">
            <div id="ceval-settings">
              <div class="setting" title="Number of engine lines shown">
                <label for="analyse-multipv">Multiple lines</label>
                <input
                  id="analyse-multipv"
                  type="range"
                  min={1}
                  max={MAX_MULTI_PV}
                  step={1}
                  value={multiPv}
                  onInput={e => {
                    const n = +(e.target as HTMLInputElement).value;
                    setMultiPv(n);
                    setPrefs({ multiPv: n });
                  }}
                />
                <div class="range_value">
                  {multiPv} / {MAX_MULTI_PV}
                </div>
              </div>
            </div>
          </div>
        )}
      </>
    );
  };

  const playPv = (ucis: string[]) => {
    let n: TreeNode | undefined = node;
    for (const uci of ucis) n = n && addMove(n, uci);
    setPgnText(undefined);
    go(n);
  };

  const renderPvs = () => (
    <div class="pv_box" data-fen={node.fen}>
      {Array.from({ length: multiPv }, (_, i) => {
        const pv = info?.fen === node.fen ? info.lines[i] : undefined;
        const sans = pv ? pvSans(node.pos, pv.moves) : [];
        const wrapToggle = (
          <button
            class="pv-wrap-toggle"
            onMouseDown={e => {
              e.stopPropagation();
              (e.currentTarget as HTMLElement).closest('.pv')?.classList.toggle('pv--nowrap');
            }}
            onClick={e => e.stopPropagation()}
          />
        );
        if (!pv) return <div class="pv pv--nowrap">{wrapToggle}</div>;
        return (
          <div class="pv pv--nowrap" data-uci={pv.moves[0]} onClick={() => sans.length && playPv([sans[0].uci])}>
            {wrapToggle}
            {multiPv > 1 && <strong>{formatScore(pv)}</strong>}
            {sans.map((m, j) => {
              const ply = node.ply + j;
              const turn = ply % 2 === 0 ? `${Math.floor(ply / 2) + 1}.` : j === 0 ? `${Math.floor(ply / 2) + 1}...` : undefined;
              return (
                <>
                  {turn && <span>{turn}</span>}
                  <span
                    class="pv-san"
                    data-move-index={j}
                    onClick={e => {
                      e.stopPropagation();
                      playPv(sans.slice(0, j + 1).map(x => x.uci));
                    }}
                  >
                    {m.san}
                  </span>
                </>
              );
            })}
          </div>
        );
      })}
    </div>
  );

  const renderGauge = () => {
    let ev: number;
    if (outcome) ev = outcome.winner === 'white' ? 1 : outcome.winner === 'black' ? -1 : 0;
    else if (bestEval) ev = gaugeLast.current = winningChances(bestEval);
    else ev = gaugeLast.current;
    return (
      <div
        class={`eval-gauge ${!outcome && !bestEval ? 'empty' : ''} ${orientation === 'black' ? 'reverse' : ''}`}
        style={{ '--eval-percent': `${100 - (ev + 1) * 50}%` }}
      >
        {Array.from({ length: 7 }, (_, i) => (
          <Tick class={i === 3 ? 'zero' : undefined} style={{ height: `${(i + 1) * 12.5}%` }} />
        ))}
      </div>
    );
  };

  // --- whole-game computer analysis ---

  const jumpToGlyph = (color: Color, symbol: string) => {
    const matches = line.filter(n => n.glyph === symbol && (n.ply % 2 === 1) === (color === 'white'));
    go(matches.find(n => n.ply > node.ply) ?? matches[0]);
  };

  const playerTable = (color: Color, side: Summary) => (
    <div class="advice-summary__side">
      <div class="advice-summary__player">
        <Icon class={`is color-icon ${color} text`} />
        <span>{(color === 'white' ? s.meta.white : s.meta.black) || (color === 'white' ? 'White' : 'Black')}</span>
      </div>
      <div class="advice-summary__sections">
        <div class="advice-summary__acpl">
          {ADVICES.map(a => {
            const nb = side[a.kind];
            return (
              <div
                class={`advice-summary__error ${nb ? `symbol ${a.kind}` : 'no-error'}`}
                data-color={nb ? color : undefined}
                data-symbol={nb ? a.symbol : undefined}
                onClick={() => nb && jumpToGlyph(color, a.symbol)}
              >
                <strong>{nb}</strong> {nb === 1 ? a.one : a.many}
              </div>
            );
          })}
          <div>
            <strong>{side.acpl}</strong>
            <span> Average centipawn loss</span>
          </div>
        </div>
        <div class="advice-summary__accuracy">
          <div class="advice-summary__phase">
            <strong>{side.accuracy}%</strong>
            <span>Accuracy</span>
          </div>
        </div>
      </div>
    </div>
  );

  const renderChart = () => {
    const last = line.length - 1;
    const x = (i: number) => (i / last) * 100;
    // Same vertical scale as lila's advantage chart: winning chances in [-1.05, 1.05].
    const y = (n: TreeNode) => 50 - (50 / 1.05) * winningChances(n.eval!);
    const known = line.map((n, i) => ({ n, i })).filter(p => p.n.eval);
    const pts = known.map(p => `${x(p.i).toFixed(2)},${y(p.n).toFixed(2)}`);
    const area = known.length > 1 ? `${x(known[0].i).toFixed(2)},50 ${pts.join(' ')} ${x(known[known.length - 1].i).toFixed(2)},50` : '';
    const at = isOnMainline(node) ? line.indexOf(node) : -1;
    return (
      <svg
        id="acpl-chart"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        onClick={e => {
          const r = (e.currentTarget as SVGElement).getBoundingClientRect();
          go(line[Math.round(((e.clientX - r.left) / r.width) * last)]);
        }}
      >
        <defs>
          <clipPath id="acpl-clip-white">
            <rect x="0" y="0" width="100" height="50" />
          </clipPath>
          <clipPath id="acpl-clip-black">
            <rect x="0" y="50" width="100" height="50" />
          </clipPath>
        </defs>
        {area && <polygon class="white-area" clip-path="url(#acpl-clip-white)" points={area} />}
        {area && <polygon class="black-area" clip-path="url(#acpl-clip-black)" points={area} />}
        <line class="zero" x1="0" y1="50" x2="100" y2="50" />
        {pts.length > 1 && <polyline class="advantage" points={pts.join(' ')} />}
        {known
          .filter(p => p.n.glyph)
          .map(p => (
            <line class={`point ${GLYPHS[p.n.glyph!].cls}`} x1={x(p.i)} y1={y(p.n)} x2={x(p.i)} y2={y(p.n)} />
          ))}
        {at >= 0 && <line class="cursor" x1={x(at)} y1="0" x2={x(at)} y2="100" />}
      </svg>
    );
  };

  const renderComputerAnalysis = () => (
    <div class="analyse__underboard__panels">
      <div class="computer-analysis active">
        {review || summary ? (
          <>
            <div id="acpl-chart-container" class="analysis-chart">
              {renderChart()}
              {review && (
                <div class="analysis-chart-actions">
                  <i class="delete" role="button" title="Cancel the analysis" data-icon={licon.X} tabIndex={0} onClick={stopReview} />
                </div>
              )}
            </div>
            {review && (
              <div id="acpl-chart-container-loader">
                <span>
                  {ENGINE_NAME}
                  <br />
                  move {Math.min(review.done + 1, review.total - 1)} of {review.total - 1}
                </span>
                <div class="spinner" aria-label="loading" />
              </div>
            )}
          </>
        ) : (
          <form
            class="future-game-analysis"
            onSubmit={e => {
              e.preventDefault();
              startReview();
            }}
          >
            <button type="submit" class="button text">
              <span class="is3 text" data-icon={licon.BarChart}>
                Request a computer analysis
              </span>
            </button>
          </form>
        )}
      </div>
    </div>
  );

  // --- FEN / PGN inputs ---

  const exportedPgn = toPgn(s.root, s.variant, s.meta);

  const importPgn = (): boolean => {
    const text = (pgnText ?? '').trim();
    if (!text || text === exportedPgn.trim()) return false;
    // A bare FEN is accepted too.
    if (/^[\w*~/[\]]+ [wb] /.test(text)) {
      const variant = s.variant === 'standard' ? 'fromPosition' : s.variant;
      load(variant, makeRoot(variant, text));
      return true;
    }
    const imported = fromPgn(text);
    if (!imported) {
      setError('Could not read that PGN');
      return true;
    }
    load(imported.variant, imported.root, {
      white: imported.headers.get('White')?.replace(/^\?$/, ''),
      black: imported.headers.get('Black')?.replace(/^\?$/, ''),
      result: imported.headers.get('Result'),
    });
    return true;
  };

  const renderInputs = () => (
    <div class="copyables">
      <div class="pair">
        <label class="name">FEN</label>
        <input
          class="copyable"
          spellcheck={false}
          enterkeyhint="done"
          value={node.fen}
          onChange={e => {
            const fen = (e.target as HTMLInputElement).value.trim();
            if (fen === node.fen) return;
            const variant = s.variant === 'standard' && fen !== variantInfo('standard').fen ? 'fromPosition' : s.variant;
            load(variant, makeRoot(variant, fen));
          }}
        />
      </div>
      <div class="pgn">
        <div class="pair">
          <label class="name">PGN</label>
          <textarea
            class={`copyable ${error ? 'is-error' : ''}`}
            spellcheck={false}
            value={pgnText ?? exportedPgn}
            onInput={e => {
              setPgnText((e.target as HTMLTextAreaElement).value);
              setError('');
            }}
            onBlur={() => pgnText === exportedPgn && setPgnText(undefined)}
            onKeyDown={e => {
              if (e.key !== 'Enter' || e.isComposing || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
              if (importPgn()) e.preventDefault();
            }}
          />
          <button class="button button-thin bottom-item bottom-action text" data-icon={licon.PlayTriangle} onClick={importPgn}>
            Import PGN
          </button>
          <div class={`bottom-item bottom-error ${error ? 'is-error' : ''}`} data-icon={licon.CautionTriangle}>
            {error}
          </div>
        </div>
      </div>
    </div>
  );

  // --- side column, controls and menus ---

  const closeVariants = () => {
    if (variantToggle.current) variantToggle.current.checked = false;
  };

  const renderSide = () => (
    <aside class="analyse__side">
      <div class="mselect">
        <input type="checkbox" class="mselect__toggle mselect__toggle--mask fullscreen-toggle" id="mselect-analyse-variant" autocomplete="off" ref={variantToggle} />
        <label for="mselect-analyse-variant" class="mselect__label" role={'menu' as never}>
          <span class="text" data-icon={VARIANT_ICON[s.variant]}>
            {variantInfo(s.variant).name}
          </span>
        </label>
        <nav class="mselect__list">
          {VARIANTS.filter(v => v.key !== 'fromPosition').map(v => (
            <a
              class={`mselect__item ${s.variant === v.key ? 'current' : ''}`}
              role="menuitem"
              data-icon={VARIANT_ICON[v.key]}
              onClick={() => {
                closeVariants();
                load(v.key, makeRoot(v.key, v.key === 'chess960' ? chess960Fen() : undefined));
              }}
            >
              {v.name}
            </a>
          ))}
        </nav>
      </div>
      {s.variant === 'chess960' && (
        <div class="jump-960">
          <button class="button button-empty text" data-icon={licon.DieSix} onClick={reset}>
            New starting position
          </button>
        </div>
      )}
      {s.meta.timeControl && (
        <div class="analyse__game">
          {(['white', 'black'] as const).map(c => (
            <div class={`player color-icon is ${c} text`}>{s.meta[c]}</div>
          ))}
          <div class="status">{s.meta.result?.replace(/1\/2/g, '½')}</div>
        </div>
      )}
    </aside>
  );

  const jumpButton = (icon: string, act: string, enabledBtn: boolean, onClick: () => void) => (
    <button class="fbt move" disabled={!enabledBtn} data-act={act} data-icon={icon} onClick={onClick} />
  );

  const renderControls = () => (
    <div class="analyse__controls analyse-controls">
      <div class="jumps">
        {jumpButton(licon.JumpFirst, 'first', !!node.parent, () => go(s.root))}
        {jumpButton(licon.LessThan, 'prev', !!node.parent, () => go(node.parent))}
        {jumpButton(licon.GreaterThan, 'next', !!node.children.length, () => go(node.children[0]))}
        {jumpButton(licon.JumpLast, 'last', !!node.children.length, () => go(lineEnd(node)))}
      </div>
      {columns === 1 && canEngine && (
        <button class={`fbt ${computing ? 'computing' : ''}`} data-act="engine-mode" data-mode="ceval">
          <div class="bar" />
          {renderCevalSwitch()}
          {bestEval && <Eval>{formatScore(bestEval)}</Eval>}
        </button>
      )}
      <button class="fbt hidden" data-act="opening-explorer" data-icon={licon.Book} tabIndex={-1} />
      <button class={`fbt ${menuOpen ? 'active' : ''}`} title="Menu" data-act="menu" data-icon={licon.Hamburger} onClick={() => setMenuOpen(o => !o)} />
    </div>
  );

  const renderActionMenu = () => (
    <div class="action-menu sub-box reduced">
      <div class="title">Analysis</div>
      <div class="inner">
        <div class="action-menu__tools">
          <button
            data-icon={licon.ChasingArrows}
            title="Hotkey: f"
            onClick={() => {
              flip();
              setMenuOpen(false);
            }}
          >
            Flip board
          </button>
          {!isOnMainline(node) && (
            <button data-icon={licon.UpTriangle} onClick={() => promoteNode(node)}>
              Promote variation
            </button>
          )}
          {node.parent && (
            <button data-icon={licon.Trash} onClick={() => removeNode(node)}>
              Delete from here
            </button>
          )}
          <button
            data-icon={licon.Reload}
            onClick={() => {
              reset();
              setMenuOpen(false);
            }}
          >
            {s.variant === 'chess960' ? 'New starting position' : 'Reset the board'}
          </button>
        </div>
      </div>
    </div>
  );

  const renderContextMenu = ({ node: n, x, y }: NonNullable<typeof contextMenu>) => (
    <div
      id="analyse-cm"
      class="visible"
      style={{ left: `${x}px`, top: `${y}px` }}
      onContextMenu={e => e.preventDefault()}
      ref={el => {
        if (!el) return;
        // Keep the menu inside the window, as lila's positionMenu does.
        const [w, h] = [el.offsetWidth + 4, el.offsetHeight + 4];
        if (window.innerWidth - x < w) el.style.left = `${window.innerWidth - w}px`;
        if (window.innerHeight + window.scrollY - y < h) el.style.top = `${window.innerHeight + window.scrollY - h}px`;
      }}
    >
      <p class="title">{nodeFullName(n)}</p>
      {!isOnMainline(n) && (
        <a data-icon={licon.UpTriangle} onClick={() => promoteNode(n)}>
          Promote variation
        </a>
      )}
      <a data-icon={licon.Trash} onClick={() => removeNode(n)}>
        Delete from here
      </a>
    </div>
  );

  const gaugeOn = canEngine && columns > 1 && (enabled || !!bestEval);
  const result = outcome && node.children.length === 0 ? (outcome.winner ? (outcome.winner === 'white' ? '1-0' : '0-1') : '½-½') : undefined;

  return (
    <main class={`analyse variant-${s.variant} ${gaugeOn ? 'gauge-on' : ''}`} {...(menuOpen ? { 'data-active-tool': 'action-menu' } : {})} ref={mainEl}>
      <div class="analyse__board main-board">{board}</div>
      {gaugeOn && renderGauge()}
      {pocket('top')}
      <div class="analyse__tools">
        {canEngine && renderCeval()}
        {enabled && !outcome && renderPvs()}
        <div class="analyse__moves areplay" ref={movesEl}>
          <div>
            <div class="tview2 tview2-column">
              {s.root.ply % 2 === 1 && s.root.children.length > 0 && [renderIndex(s.root.ply, false), emptyMove()]}
              {columnNodes()}
            </div>
            {result && <div class="result">{result}</div>}
            {result && outcome && (
              <div class="status">
                {STATUS_TEXT[outcome.status]}
                {outcome.winner && ` • ${outcome.winner === 'white' ? 'White' : 'Black'} is victorious`}
              </div>
            )}
          </div>
        </div>
        {menuOpen && renderActionMenu()}
      </div>
      {pocket('bottom')}
      {renderControls()}
      <div class="analyse__underboard">
        {canEngine && line.length > 2 && renderComputerAnalysis()}
        {renderInputs()}
      </div>
      <div class="analyse__round-training">
        {canEngine && line.length > 2 && summary && !review && (
          <div class="analyse__acpl">
            <div class="advice-summary">
              {playerTable('white', summary.white)}
              {playerTable('black', summary.black)}
            </div>
          </div>
        )}
      </div>
      {renderSide()}
      {contextMenu && renderContextMenu(contextMenu)}
    </main>
  );
}

/** The end of the line `node` is on, following first choices. */
const lineEnd = (node: TreeNode): TreeNode => {
  let n = node;
  while (n.children.length) n = n.children[0];
  return n;
};

const parseKey = (key: string): number => (key.charCodeAt(0) - 97) + (key.charCodeAt(1) - 49) * 8;

export { timeControlLabel };
