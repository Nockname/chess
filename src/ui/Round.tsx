import type { Color, Role } from 'chessops/types';
import { opposite } from 'chessops/util';
import { useEffect, useMemo, useReducer, useRef, useState } from 'preact/hooks';
import { GameCtrl, resultText, scoreText } from '../game/ctrl';
import { speedName, timeControlLabel, type OfferKind } from '../game/types';
import { isLocalTransport } from '../net/transport';
import { makePos, variantInfo, type Pos } from '../rules/pos';
import { play as playSound } from '../sound';
import { forgetGame } from '../store';
import { Board } from './Board';

const fmtClock = (ms: number): { text: string; tenths?: string } => {
  const t = Math.max(0, ms);
  const total = Math.floor(t / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  const text = h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  return t < 10000 ? { text, tenths: '.' + Math.floor((t % 1000) / 100) } : { text };
};

const VALUE: Partial<Record<Role, number>> = { pawn: 1, knight: 3, bishop: 3, rook: 5, queen: 9 };
const GLYPH: Partial<Record<Role, string>> = { queen: '♛', rook: '♜', bishop: '♝', knight: '♞', pawn: '♟' };

/** What `color` is ahead by: surplus pieces and the point difference. */
const materialDiff = (pos: Pos, color: Color): { pieces: string; score: number } => {
  let pieces = '';
  let score = 0;
  for (const role of ['queen', 'rook', 'bishop', 'knight', 'pawn'] as const) {
    const diff = pos.board.pieces(color, role).size() - pos.board.pieces(opposite(color), role).size();
    score += diff * VALUE[role]!;
    if (diff > 0) pieces += GLYPH[role]!.repeat(diff);
  }
  return { pieces, score };
};

export function Round({ id, go }: { id: string; go: (hash: string) => void }) {
  const [, redraw] = useReducer((x: number) => x + 1, 0);
  const ctrlRef = useRef<GameCtrl | undefined>(undefined);
  const [flipped, setFlipped] = useState(false);
  const [viewPly, setViewPly] = useState<number>();
  const [confirm, setConfirm] = useState<'resign' | undefined>();
  const [copied, setCopied] = useState(false);
  const [chatText, setChatText] = useState('');
  const movesEl = useRef<HTMLDivElement>(null);
  const chatEl = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const ctrl = new GameCtrl(
      id,
      () => redraw(0),
      e => playSound(e),
      next => go(`#/g/${next}`),
    );
    ctrlRef.current = ctrl;
    const onPrefs = () => ctrl.announce();
    window.addEventListener('prefs', onPrefs);
    redraw(0);
    return () => {
      window.removeEventListener('prefs', onPrefs);
      ctrl.destroy();
      ctrlRef.current = undefined;
    };
  }, [id]);

  const ctrl = ctrlRef.current;
  const game = ctrl?.game;
  const rep = ctrl?.replay;
  const plies = game?.moves.length ?? 0;

  useEffect(() => setViewPly(undefined), [plies, id]);
  useEffect(() => {
    const el = movesEl.current;
    if (el && viewPly === undefined) el.scrollTop = el.scrollHeight;
    else el?.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
  }, [plies, viewPly]);
  useEffect(() => {
    if (chatEl.current) chatEl.current.scrollTop = chatEl.current.scrollHeight;
  }, [game?.chat.length]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const n = ctrlRef.current?.game?.moves.length ?? 0;
      const step = (d: number) => setViewPly(v => {
        const next = Math.max(0, Math.min(n, (v ?? n) + d));
        return next === n ? undefined : next;
      });
      if (e.key === 'ArrowLeft') step(-1);
      else if (e.key === 'ArrowRight') step(1);
      else if (e.key === 'ArrowUp') step(-n);
      else if (e.key === 'ArrowDown') step(n);
      else if (e.key === 'f') setFlipped(f => !f);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const shownPly = viewPly ?? plies;
  const viewPos = useMemo(() => {
    if (!game || !rep) return undefined;
    if (shownPly === plies) return rep.pos;
    return makePos(game.variant, rep.fens[shownPly]);
  }, [game?.variant, rep, shownPly, plies]);

  if (!ctrl || !game || !rep || !viewPos) {
    return (
      <main class="page-small">
        <div class="box">
          <h1>Joining game…</h1>
          <p>
            Connecting directly to your friend's browser. They need to have this page open: games live on the
            players' devices, not on a server.
          </p>
          <div class="spinner" />
          <p class="muted">{ctrl?.connectedPeers ? 'Connected, waiting for the game…' : 'Looking for your friend…'}</p>
        </div>
      </main>
    );
  }

  const me = ctrl.myColor;
  const url = `${location.origin}${location.pathname}${location.search}#/g/${id}`;
  const info = variantInfo(game.variant);

  if (game.status === 'created') {
    const mine = game.creator === ctrl.me;
    return (
      <main class="page-small">
        <div class="box challenge">
          <h1>{mine ? 'Challenge a friend' : 'Joining…'}</h1>
          <div class="challenge-meta">
            <strong>{timeControlLabel(game.clock)}</strong>
            <span>
              {info.name} • {speedName(game.clock)} • Casual
              <br />
              You play {me === 'white' ? 'the white pieces' : 'the black pieces'}
            </span>
          </div>
          {mine ? (
            <>
              <p>To invite someone to play, give this URL:</p>
              <div class="copy-row">
                <input readOnly value={url} onFocus={e => (e.target as HTMLInputElement).select()} />
                <button
                  class="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(url);
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1500);
                  }}
                >
                  {copied ? 'Copied!' : 'Copy'}
                </button>
              </div>
              <p class="muted">
                The first person to come to this URL will play with you. Keep this tab open: the game is
                peer-to-peer and lives in your two browsers.
              </p>
              <div class="spinner" />
              <button
                class="button button-red"
                onClick={() => {
                  forgetGame(id);
                  go('#/');
                }}
              >
                Cancel
              </button>
            </>
          ) : (
            <p>Waiting for the host to seat you…</p>
          )}
        </div>
      </main>
    );
  }

  const orientation: Color = (me ?? 'white') === 'white' !== flipped ? 'white' : 'black';
  const ended = game.status === 'ended';
  const live = shownPly === plies;
  const fog = game.variant === 'fogOfWar';
  const fogFor = fog && !ended && me ? me : undefined;
  const spectatorFog = fog && !ended && !me;

  const player = (color: Color) => {
    const ms = ctrl.remaining(color);
    const running = ctrl.clockRunning && ctrl.turn === color;
    const c = ms === undefined ? undefined : fmtClock(ms);
    const diff = !rep.pos.pockets && !fogFor && !spectatorFog ? materialDiff(rep.pos, color) : undefined;
    const emerg = ms !== undefined && game.clock && ms < Math.min(10000, game.clock.initial * 125);
    return (
      <div class={`rplayer ${color === orientation ? 'bottom' : 'top'}`}>
        {c && (
          <div class={`rclock ${running ? 'running' : ''} ${emerg && !ended ? 'emerg' : ''}`}>
            {c.text}
            {c.tenths && <small>{c.tenths}</small>}
          </div>
        )}
        <div class="ruser">
          <i class={`line ${ctrl.online(color) ? 'online' : ''}`} title={ctrl.online(color) ? 'Connected' : 'Disconnected'} />
          <span class="name">{ctrl.name(color)}</span>
          {color === me && <span class="you">you</span>}
          {rep.pos.checks && <span class="checks" title="Checks given">+{3 - rep.pos.checks[opposite(color)]}</span>}
          {diff && (
            <span class="material">
              {diff.pieces}
              {diff.score > 0 && ` +${diff.score}`}
            </span>
          )}
        </div>
      </div>
    );
  };

  const offerRow = (kind: OfferKind, label: string) => {
    const by = ctrl.offers[kind];
    if (!by || !me) return null;
    if (by === me) {
      return (
        <div class="offer">
          {label} sent <button onClick={() => ctrl.decline(kind)}>Cancel</button>
        </div>
      );
    }
    return (
      <div class="offer theirs">
        Your opponent {kind === 'draw' ? 'offers a draw' : kind === 'takeback' ? 'proposes a takeback' : 'wants a rematch'}
        <button class="yes" onClick={() => ctrl.accept(kind)}>✓</button>
        <button class="no" onClick={() => ctrl.decline(kind)}>✗</button>
      </div>
    );
  };

  const hidden = (i: number) => (fogFor ? (i % 2 === 0 ? 'white' : 'black') !== fogFor : spectatorFog);
  const firstPly = (rep.fens[0].split(' ')[1] === 'b' ? 1 : 0) + (parseInt(rep.fens[0].split(' ')[5] ?? '1', 10) - 1) * 2;
  const cells: preact.ComponentChildren[] = [];
  rep.sans.forEach((san, i) => {
    const ply = firstPly + i;
    if (ply % 2 === 0) cells.push(<div class="idx">{ply / 2 + 1}</div>);
    else if (i === 0) cells.push(<div class="idx">{(ply + 1) / 2}</div>, <div class="cell empty">…</div>);
    cells.push(
      <div class={`cell ${shownPly === i + 1 ? 'active' : ''}`} onClick={() => setViewPly(i + 1 === plies ? undefined : i + 1)}>
        {hidden(i) ? '?' : san}
      </div>,
    );
  });

  return (
    <main class="round">
      <aside class="round-side">
        <div class="box game-meta">
          <div class="meta-head">
            <strong>{timeControlLabel(game.clock)}</strong>
            <span>
              {speedName(game.clock)} • Casual
              <br />
              {info.name}
            </span>
          </div>
          <div class="meta-players">
            <div><i class="dot white" /> {ctrl.name('white')}</div>
            <div><i class="dot black" /> {ctrl.name('black')}</div>
          </div>
          {ended && <div class="meta-status">{resultText(game)}</div>}
          {!me && <div class="meta-status">You are spectating</div>}
          <p class="muted variant-blurb">{info.blurb}</p>
        </div>
        <div class="box chat">
          <div class="chat-head">Chat room {isLocalTransport() && <small>(local test mode)</small>}</div>
          <div class="chat-lines" ref={chatEl}>
            {game.chat.map(line => (
              <div>
                <b class={line.color ?? 'spectator'}>{line.name}</b> {line.text}
              </div>
            ))}
          </div>
          <form
            onSubmit={e => {
              e.preventDefault();
              ctrl.chat(chatText);
              setChatText('');
            }}
          >
            <input placeholder="Please be nice in the chat!" value={chatText} maxLength={300} onInput={e => setChatText((e.target as HTMLInputElement).value)} />
          </form>
        </div>
      </aside>

      <div class="round-board">
        <Board
          pos={viewPos}
          orientation={orientation}
          movable={live && !ended ? me : undefined}
          lastMove={shownPly > 0 ? game.moves[shownPly - 1] : undefined}
          fogFor={fogFor}
          premoves
          onMove={uci => ctrl.move(uci)}
        />
      </div>

      <div class="round-table">
        {player(opposite(orientation))}
        <div class="rmoves-box">
          <div class="nav-buttons">
            <button title="Flip board (F)" onClick={() => setFlipped(f => !f)}>⇅</button>
            <button onClick={() => setViewPly(0)} disabled={shownPly === 0}>⏮</button>
            <button onClick={() => setViewPly(Math.max(0, shownPly - 1))} disabled={shownPly === 0}>◀</button>
            <button onClick={() => setViewPly(shownPly + 1 >= plies ? undefined : shownPly + 1)} disabled={live}>▶</button>
            <button onClick={() => setViewPly(undefined)} disabled={live}>⏭</button>
            <button title="Analysis board" disabled={!ended && (fog || !!me)} onClick={() => go(`#/analysis/${id}`)}>🔍</button>
          </div>
          <div class="moves tview" ref={movesEl}>
            {cells}
            {ended && (
              <div class="interrupt result">
                <b>{scoreText(game)}</b>
                <span>{resultText(game)}</span>
              </div>
            )}
          </div>
          {me && !ended && (
            <div class="rcontrols">
              {offerRow('takeback', 'Takeback')}
              {offerRow('draw', 'Draw offer')}
              {confirm === 'resign' ? (
                <div class="offer theirs">
                  {ctrl.canAbort ? 'Abort the game?' : 'Resign?'}
                  <button class="yes" onClick={() => { ctrl.resign(); setConfirm(undefined); }}>✓</button>
                  <button class="no" onClick={() => setConfirm(undefined)}>✗</button>
                </div>
              ) : (
                <div class="ricons">
                  <button title="Propose a takeback" disabled={plies === 0 || !!ctrl.offers.takeback} onClick={() => ctrl.offer('takeback')}>↶</button>
                  <button title="Offer draw" disabled={plies < 2 || !!ctrl.offers.draw} onClick={() => ctrl.offer('draw')}>½</button>
                  <button title={ctrl.canAbort ? 'Abort game' : 'Resign'} onClick={() => setConfirm('resign')}>{ctrl.canAbort ? '✕' : '⚑'}</button>
                </div>
              )}
            </div>
          )}
          {ended && (
            <div class="rcontrols">
              {me && offerRow('rematch', 'Rematch offer')}
              <div class="follow-up">
                {me && !ctrl.offers.rematch && !game.rematch && (
                  <button class="button" onClick={() => ctrl.offer('rematch')}>Rematch</button>
                )}
                {game.rematch && <button class="button" onClick={() => go(`#/g/${game.rematch}`)}>Go to rematch</button>}
                <button class="button button-plain" onClick={() => go(`#/analysis/${id}`)}>Analysis board</button>
                <button class="button button-plain" onClick={() => go('#/')}>New opponent</button>
              </div>
            </div>
          )}
        </div>
        {player(orientation)}
      </div>
    </main>
  );
}
