import type { DrawShape } from 'chessground/draw';
import type { Key } from 'chessground/types';
import type { Color } from 'chessops/types';
import { useEffect, useMemo, useReducer, useRef, useState } from 'preact/hooks';
import { Engine, ENGINE_NAME, formatScore, winningChances, type EngineInfo, type Score } from '../engine';
import { scoreText } from '../game/ctrl';
import { timeControlLabel } from '../game/types';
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
  pathTo,
  promote,
  toPgn,
  type PgnMeta,
  type TreeNode,
} from '../tree';
import { Board } from './Board';

const LIVE_DEPTH = 24;
const REVIEW_DEPTH = 14;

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
const pvSans = (pos: Pos, moves: string[], max = 12): { san: string; uci: string }[] => {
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

export function Analysis({ gameId }: { gameId?: string }) {
  const state = useRef<State | undefined>(undefined);
  state.current ??= initialState(gameId);
  const s = state.current;
  const [, redraw] = useReducer((x: number) => x + 1, 0);
  const [orientation, setOrientation] = useState<Color>('white');
  const [engineOn, setEngineOn] = useState(false);
  const [info, setInfo] = useState<EngineInfo>();
  const [review, setReview] = useState<{ done: number; total: number }>();
  const [error, setError] = useState('');
  const [pgnText, setPgnText] = useState('');
  const [multiPv, setMultiPv] = useState(prefs().multiPv);
  const engine = useRef<Engine | undefined>(undefined);
  const reviewing = useRef(false);
  const movesEl = useRef<HTMLDivElement>(null);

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
    redraw(0);
  };

  const onMove = (uci: string) => {
    const from = state.current!.node;
    const before = from.pos.board.occupied.size();
    const next = addMove(from, uci);
    if (!next) return;
    playSound(next.pos.board.occupied.size() < before ? 'capture' : 'move');
    go(next);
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
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const cur = state.current!;
      if (e.key === 'ArrowLeft') go(cur.node.parent);
      else if (e.key === 'ArrowRight') go(cur.node.children[0]);
      else if (e.key === 'ArrowUp') go(cur.root);
      else if (e.key === 'ArrowDown') go(mainline(cur.root).pop());
      else if (e.key === 'f') setOrientation(o => (o === 'white' ? 'black' : 'white'));
      else if (e.key === 'l') setEngineOn(on => !on);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    movesEl.current?.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
  }, [node]);

  const line = mainline(s.root);
  const summary = useMemo(() => (review ? undefined : summarise(line)), [review, s.root, line.length, line[line.length - 1]?.eval]);

  const liveBest = info && info.fen === node.fen ? info.lines[0] : undefined;
  const shown: Score | undefined = liveBest ?? node.eval ?? terminalScore(node.pos);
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

  const moveEl = (n: TreeNode, withNumber: boolean) => (
    <span class={`mv ${n === node ? 'active' : ''} ${n.glyph ? 'g' + n.glyph.length + (n.glyph === '?!' ? 'i' : '') : ''}`} onClick={() => go(n)}>
      {withNumber && <i>{Math.floor((n.ply + 1) / 2) + (n.ply % 2 === 1 ? '.' : '...')}</i>}
      {n.san}
      {n.glyph}
    </span>
  );

  const inlineLine = (first: TreeNode): preact.ComponentChildren => {
    const out: preact.ComponentChildren[] = [moveEl(first, true)];
    let cur = first;
    let afterVar = false;
    while (cur.children.length) {
      const [main, ...alts] = cur.children;
      out.push(moveEl(main, afterVar || main.ply % 2 === 1));
      for (const alt of alts) out.push(<span class="paren">({inlineLine(alt)})</span>);
      afterVar = alts.length > 0;
      cur = main;
    }
    return out;
  };

  const column = (): preact.ComponentChildren => {
    const cells: preact.ComponentChildren[] = [];
    let cur = s.root;
    let needIndex = true;
    while (cur.children.length) {
      const [main, ...alts] = cur.children;
      const white = main.ply % 2 === 1;
      if (white) {
        cells.push(<div class="idx">{(main.ply + 1) / 2}</div>);
      } else if (needIndex) {
        cells.push(<div class="idx">{main.ply / 2}</div>, <div class="cell empty">…</div>);
      }
      needIndex = false;
      cells.push(
        <div class={`cell ${main === node ? 'active' : ''}`} onClick={() => go(main)}>
          <span>
            {main.san}
            {main.glyph && <b class={`glyph g${main.glyph === '?!' ? 'i' : main.glyph.length}`}>{main.glyph}</b>}
          </span>
          {main.eval && <em>{formatScore(main.eval)}</em>}
        </div>,
      );
      if (alts.length) {
        if (white) cells.push(<div class="cell empty">…</div>);
        cells.push(<div class="interrupt">{alts.map(a => <div class="var-line">{inlineLine(a)}</div>)}</div>);
        needIndex = white;
      }
      cur = main;
    }
    return cells;
  };

  const chart = () => {
    if (line.length < 3 || !line.some(n => n.eval)) return null;
    const w = 100 / (line.length - 1);
    const pts = line.map((n, i) => `${(i * w).toFixed(2)},${(50 - 50 * (n.eval ? winningChances(n.eval) : 0)).toFixed(2)}`);
    const at = line.indexOf(isOnMainline(node) ? node : line[0]);
    return (
      <svg
        class="eval-chart"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        onClick={e => {
          const r = (e.currentTarget as SVGElement).getBoundingClientRect();
          go(line[Math.round(((e.clientX - r.left) / r.width) * (line.length - 1))]);
        }}
      >
        <polygon class="area" points={`0,100 ${pts.join(' ')} 100,100`} />
        <line class="zero" x1="0" y1="50" x2="100" y2="50" />
        {at >= 0 && <line class="cursor" x1={at * w} y1="0" x2={at * w} y2="100" />}
      </svg>
    );
  };

  const importPgn = () => {
    const text = pgnText.trim();
    if (!text) return;
    // A bare FEN is accepted too.
    if (/^[\w*~/[\]]+ [wb] /.test(text)) {
      const variant = s.variant === 'standard' ? 'fromPosition' : s.variant;
      return load(variant, makeRoot(variant, text));
    }
    const imported = fromPgn(text);
    if (!imported) return setError('Could not read that PGN');
    load(imported.variant, imported.root, {
      white: imported.headers.get('White')?.replace(/^\?$/, ''),
      black: imported.headers.get('Black')?.replace(/^\?$/, ''),
      result: imported.headers.get('Result'),
    });
    setPgnText('');
  };

  const gauge = shown ? (1 + winningChances(shown)) / 2 : 0.5;
  const outcome = node.pos.outcome();

  return (
    <main class="analyse">
      <div class="analyse-board">
        {canEngine && (
          <div class={`eval-gauge ${orientation === 'black' ? 'reverse' : ''}`}>
            <div class="white-part" style={{ height: `${gauge * 100}%` }} />
            <div class="tick" />
          </div>
        )}
        <Board pos={node.pos} orientation={orientation} movable="both" lastMove={node.uci} shapes={shapes} onMove={onMove} />
      </div>

      <aside class="analyse-tools">
        <div class="ceval">
          <label class="switch" title="Toggle local evaluation (L)">
            <input type="checkbox" checked={engineOn && canEngine} disabled={!canEngine} onChange={e => setEngineOn((e.target as HTMLInputElement).checked)} />
            <span />
          </label>
          {canEngine ? (
            <>
              <strong class="score">{shown && (engineOn || node.eval) ? formatScore(shown) : '-'}</strong>
              <div class="engine-name">
                {ENGINE_NAME}
                <small>
                  {outcome
                    ? 'Game over'
                    : !engineOn
                      ? 'in your browser'
                      : info
                        ? `Depth ${info.depth}/${LIVE_DEPTH} • ${Math.round(info.nps / 1000)} kn/s`
                        : 'Loading engine…'}
                </small>
              </div>
              <select
                title="Number of lines"
                value={multiPv}
                onChange={e => {
                  const n = +(e.target as HTMLSelectElement).value;
                  setMultiPv(n);
                  setPrefs({ multiPv: n });
                }}
              >
                {[1, 2, 3, 4, 5].map(n => (
                  <option value={n}>{n} line{n > 1 ? 's' : ''}</option>
                ))}
              </select>
            </>
          ) : (
            <div class="engine-name">
              No engine for {variantInfo(s.variant).name}
              <small>Stockfish only knows standard rules</small>
            </div>
          )}
        </div>
        {engineOn && canEngine && !outcome && (
          <div class="pv-box">
            {Array.from({ length: multiPv }, (_, i) => {
              const pv = info?.fen === node.fen ? info.lines[i] : undefined;
              if (!pv) return <div class="pv">&nbsp;</div>;
              const sans = pvSans(node.pos, pv.moves);
              return (
                <div class="pv">
                  <strong>{formatScore(pv)}</strong>
                  {sans.map((m, j) => (
                    <span
                      class="pv-san"
                      onClick={() => {
                        let n: TreeNode | undefined = node;
                        for (const step of sans.slice(0, j + 1)) n = n && addMove(n, step.uci);
                        go(n);
                      }}
                    >
                      {(node.ply + j) % 2 === 0 ? `${Math.floor((node.ply + j) / 2) + 1}. ` : j === 0 ? `${Math.floor((node.ply + j) / 2) + 1}... ` : ''}
                      {m.san}
                    </span>
                  ))}
                </div>
              );
            })}
          </div>
        )}

        <div class="moves tview" ref={movesEl}>
          {column()}
          {outcome && node.children.length === 0 && (
            <div class="interrupt result">
              {outcome.winner ? (outcome.winner === 'white' ? '1-0' : '0-1') : '½-½'}
            </div>
          )}
        </div>

        <div class="nav-buttons">
          <button title="Flip board (F)" onClick={() => setOrientation(o => (o === 'white' ? 'black' : 'white'))}>⇅</button>
          <button onClick={() => go(s.root)} disabled={!node.parent}>⏮</button>
          <button onClick={() => go(node.parent)} disabled={!node.parent}>◀</button>
          <button onClick={() => go(node.children[0])} disabled={!node.children.length}>▶</button>
          <button onClick={() => go(pathTo(node).pop() && mainlineEnd(node))} disabled={!node.children.length}>⏭</button>
          <button
            title="Delete from here"
            disabled={!node.parent}
            onClick={() => {
              const parent = deleteNode(node);
              if (parent) go(parent);
            }}
          >
            ✕
          </button>
          <button
            title="Promote variation"
            disabled={isOnMainline(node)}
            onClick={() => {
              promote(node);
              redraw(0);
            }}
          >
            ⤴
          </button>
        </div>
      </aside>

      <section class="analyse-under">
        {canEngine && line.length > 2 && (
          <div class="review">
            {review ? (
              <div class="review-progress">
                <div class="bar"><div style={{ width: `${(review.done / review.total) * 100}%` }} /></div>
                Analysing move {review.done} of {review.total - 1}… <button onClick={stopReview}>Cancel</button>
              </div>
            ) : summary ? (
              <div class="review-summary">
                {(['white', 'black'] as const).map(c => (
                  <table>
                    <thead>
                      <tr><th colSpan={2}><i class={`dot ${c}`} /> {(c === 'white' ? s.meta.white : s.meta.black) || (c === 'white' ? 'White' : 'Black')}</th></tr>
                    </thead>
                    <tbody>
                      <tr><td>{summary[c].inaccuracy}</td><td class="gi">Inaccuracies</td></tr>
                      <tr><td>{summary[c].mistake}</td><td class="g1">Mistakes</td></tr>
                      <tr><td>{summary[c].blunder}</td><td class="g2">Blunders</td></tr>
                      <tr><td>{summary[c].acpl}</td><td>Average centipawn loss</td></tr>
                      <tr><td>{summary[c].accuracy}%</td><td>Accuracy</td></tr>
                    </tbody>
                  </table>
                ))}
              </div>
            ) : (
              <button class="button" onClick={startReview}>Request a computer analysis</button>
            )}
            {chart()}
          </div>
        )}

        <div class="setup-row">
          <label>
            Variant
            <select
              value={s.variant}
              onChange={e => {
                const v = (e.target as HTMLSelectElement).value as VariantKey;
                load(v, makeRoot(v, v === 'chess960' ? chess960Fen() : undefined));
              }}
            >
              {VARIANTS.map(v => (
                <option value={v.key}>{v.name}</option>
              ))}
            </select>
          </label>
          <button onClick={() => load(s.variant, makeRoot(s.variant, s.variant === 'chess960' ? chess960Fen() : undefined))}>Reset</button>
        </div>
        <label class="copyable">
          FEN
          <input
            value={node.fen}
            spellcheck={false}
            onFocus={e => (e.target as HTMLInputElement).select()}
            onChange={e => {
              const fen = (e.target as HTMLInputElement).value.trim();
              const variant = s.variant === 'standard' && fen !== variantInfo('standard').fen ? 'fromPosition' : s.variant;
              load(variant, makeRoot(variant, fen));
            }}
          />
        </label>
        <label class="copyable">
          PGN
          <textarea readOnly rows={4} value={toPgn(s.root, s.variant, s.meta)} onFocus={e => (e.target as HTMLTextAreaElement).select()} />
        </label>
        <label class="copyable">
          Import
          <textarea rows={3} placeholder="Paste a PGN or FEN here" value={pgnText} onInput={e => setPgnText((e.target as HTMLTextAreaElement).value)} />
        </label>
        <div class="setup-row">
          <button class="button" onClick={importPgn} disabled={!pgnText.trim()}>Import PGN</button>
          {error && <span class="error">{error}</span>}
          {s.meta.timeControl && <span class="muted">{s.meta.white} vs {s.meta.black} • {s.meta.result}</span>}
        </div>
      </section>
    </main>
  );
}

const mainlineEnd = (node: TreeNode): TreeNode => {
  let n = node;
  while (n.children.length) n = n.children[0];
  return n;
};

const parseKey = (key: string): number => (key.charCodeAt(0) - 97) + (key.charCodeAt(1) - 49) * 8;

export { timeControlLabel };
