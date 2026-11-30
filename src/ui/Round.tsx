// The game page. Markup and class names mirror lila's round page (ui/round/src/view/*,
// app/views/round, modules/challenge ui) so that the vendored lila stylesheets apply as is.
import type { Color, Role } from 'chessops/types';
import { opposite } from 'chessops/util';
import { h } from 'preact';
import { useEffect, useMemo, useReducer, useRef, useState } from 'preact/hooks';
import { usePageCss, type SheetName } from '../css';
import { GameCtrl, resultText, type GameEvent } from '../game/ctrl';
import { speedName, timeControlLabel, type Clock, type GameData, type OfferKind } from '../game/types';
import { licon } from '../licon';
import { isLocalTransport } from '../net/transport';
import { makePos, variantInfo, type Pos, type VariantKey } from '../rules/pos';
import { play as playSound } from '../sound';
import { forgetGame } from '../store';
import { useBoard } from './Board';

type Position = 'top' | 'bottom';
type Children = preact.ComponentChildren;

// lila's custom elements (`name`, `mpiece`, `sep`, the obfuscated move list tags...) are
// not in the JSX typings, and one starts with a capital letter, so they go through h().
const el = h as unknown as (tag: string, props?: Record<string, unknown> | null, ...children: Children[]) => preact.VNode;

// Move list tags, see ui/round/css/_constants.scss: i5d, bo3, aPp, qZM, Z7yx. They are
// spelled in lower case here because preact creates elements with createElementNS, which
// keeps the case, while the stylesheet's selectors are matched against lower-cased names.
const RMOVES = 'i5d';
const RBUTTONS = 'bo3';
const MOVES = 'app';
const INDEX = 'qzm';
const MOVE = 'z7yx';
const ACTIVE = 'a1t';

/** Loads one of the compiled lila page sheets while mounted. */
function PageCss({ name }: { name: SheetName }) {
  usePageCss(name);
  return null;
}

/** lila's spinner is the Lichess logo; ours is a plain ring (styled in style.css). */
const Spinner = () => <div class="ring-spinner" aria-label="loading" />;

const SPEED_ICONS: Record<string, string> = {
  UltraBullet: licon.UltraBullet,
  Bullet: licon.Bullet,
  Blitz: licon.FlameBlitz,
  Rapid: licon.Rabbit,
  Classical: licon.Turtle,
  Unlimited: licon.PaperAirplane,
};
const VARIANT_ICONS: Partial<Record<VariantKey, string>> = {
  crazyhouse: licon.Crazyhouse,
  chess960: licon.DieSix,
  kingOfTheHill: licon.FlagKingHill,
  threeCheck: licon.ThreeCheckStack,
  antichess: licon.Antichess,
  atomic: licon.Atom,
  horde: licon.Keypad,
  racingKings: licon.FlagRacingKings,
  fromPosition: licon.Feather,
  fogOfWar: licon.Eye,
  duck: licon.Feather,
};
const perfIcon = (variant: VariantKey, clock?: Clock): string => VARIANT_ICONS[variant] ?? SPEED_ICONS[speedName(clock)];
/** What lila prints after the clock: the speed for standard chess, else the variant. */
const perfName = (variant: VariantKey, clock?: Clock): string =>
  variant === 'standard' ? speedName(clock) : variantInfo(variant).name;

const timeAgo = (then: number): string => {
  const mins = Math.floor((Date.now() - then) / 60000);
  if (mins < 1) return 'right now';
  if (mins < 60) return mins === 1 ? '1 minute ago' : `${mins} minutes ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return hours === 1 ? '1 hour ago' : `${hours} hours ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? '1 day ago' : `${days} days ago`;
};

const pad2 = (n: number): string => (n < 10 ? '0' : '') + n;

/** Contents of lila's `.rclock .time`, see ui/lib/src/game/clock/clockView.ts. */
const clockTime = (ms: number, running: boolean): Children[] => {
  const t = Math.max(0, ms);
  const millis = Math.floor(t % 1000);
  const total = Math.floor(t / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const sep = (low: boolean) => el('sep', low ? { class: 'low' } : null, ':');
  const base = [pad2(minutes), sep(running && millis < 500), pad2(seconds)];
  if (hours > 0) return [pad2(hours), sep(false), ...base];
  if (t >= 10000) return base;
  return [
    ...base,
    el('tenths', null, el('sep', null, '.'), String(Math.floor(millis / 100)), !running && t < 1000 && el('huns', null, String(Math.floor(millis / 10) % 10))),
  ];
};

const MATERIAL_ROLES: Role[] = ['queen', 'rook', 'bishop', 'knight', 'pawn'];
const VALUE: Partial<Record<Role, number>> = { pawn: 1, knight: 3, bishop: 3, rook: 5, queen: 9 };

/** lila's `div.material`: what `color` is ahead by, plus three-check counters. */
const material = (pos: Pos | undefined, color: Color, position: Position): preact.VNode => {
  const children: Children[] = [];
  if (pos) {
    let score = 0;
    for (const role of MATERIAL_ROLES) {
      const diff = pos.board.pieces(color, role).size() - pos.board.pieces(opposite(color), role).size();
      score += diff * VALUE[role]!;
      if (diff > 0) children.push(<div>{Array.from({ length: diff }, () => el('mpiece', { class: role }))}</div>);
    }
    const given = pos.checks ? 3 - pos.checks[color] : 0;
    for (let i = 0; i < given; i++) children.push(<div>{el('mpiece', { class: 'king' })}</div>);
    if (score > 0) children.push(el('score', null, `+${score}`));
  }
  return <div class={`material material-${position}`}>{children}</div>;
};

/** lila reads the column count its stylesheets settled on rather than re-deriving breakpoints. */
const useDisplayColumns = (): number => {
  const read = () => Number(getComputedStyle(document.body).getPropertyValue('---display-columns')) || 2;
  const [cols, setCols] = useState(read);
  useEffect(() => {
    const update = () => setCols(read());
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);
  return cols;
};

/** The `div.details-wrapper` summary shared by lila's challenge pages. */
const challengeDetails = (game: GameData, color: Color | undefined) => {
  const info = variantInfo(game.variant);
  return (
    <div class="details-wrapper">
      <div class="content">
        <div class="variant" data-icon={perfIcon(game.variant, game.clock)}>
          <div>
            <a class="variant-link" title={info.blurb}>
              {info.name}
            </a>
            <br />
            <span class="clock">{game.clock ? timeControlLabel(game.clock) : 'Unlimited'}</span>
          </div>
        </div>
        <div class="mode">
          {color && (
            <>
              {color === 'white' ? 'White' : 'Black'}
              <br />
            </>
          )}
          Casual
        </div>
      </div>
    </div>
  );
};

export function Round({ id, go }: { id: string; go: (hash: string) => void }) {
  const [, redraw] = useReducer((x: number) => x + 1, 0);
  const ctrlRef = useRef<GameCtrl | undefined>(undefined);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const onEvent = (e: GameEvent) => {
      if (e !== 'end') return playSound(e);
      const g = ctrl.game;
      const mine = ctrl.myColor;
      if (!g || !mine || g.reason === 'aborted') playSound('end');
      else playSound(!g.winner ? 'draw' : g.winner === mine ? 'victory' : 'defeat');
    };
    const ctrl: GameCtrl = new GameCtrl(id, () => redraw(0), onEvent, next => go(`#/g/${next}`));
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

  if (!ctrl || !game || !ctrl.replay) {
    return (
      <main class="page-small challenge-page challenge-theirs box box-pad">
        <PageCss name="challenge" />
        <div class="box__top">
          <h1>Joining game…</h1>
        </div>
        <div class="waiting">
          <p>
            Connecting directly to your friend's browser. They need to have this page open: games live on the
            players' devices, not on a server.
          </p>
          <Spinner />
          <p>{ctrl?.connectedPeers ? 'Connected, waiting for the game…' : 'Looking for your friend…'}</p>
        </div>
      </main>
    );
  }

  if (game.status === 'created') {
    const url = `${location.origin}${location.pathname}${location.search}#/g/${id}`;
    if (game.creator !== ctrl.me) {
      return (
        <main class="page-small challenge-page challenge-theirs box box-pad">
          <PageCss name="challenge" />
          <div class="box__top">
            <h1>Joining…</h1>
          </div>
          {challengeDetails(game, ctrl.myColor)}
          <div class="waiting">
            <Spinner />
            <p>Waiting for the host to seat you…</p>
          </div>
        </main>
      );
    }
    return (
      <main class="page-small challenge-page box box-pad challenge--created">
        <PageCss name="challenge" />
        <div id="ping-challenge">
          <h1 class="box__top">Challenge to a game</h1>
          {challengeDetails(game, ctrl.myColor)}
          <div class="invite">
            <div class="invite__url">
              <h2 class="ninja-title">To invite someone to play, give this URL</h2>
              <br />
              <div class="copy-me">
                <input
                  class="copy-me__target"
                  spellcheck={false}
                  readOnly
                  value={url}
                  onFocus={e => (e.target as HTMLInputElement).select()}
                />
                <button
                  class="copy-me__button button button-metal"
                  title="Copy"
                  data-icon={copied ? licon.Checkmark : licon.Clipboard}
                  onClick={() => {
                    void navigator.clipboard?.writeText(url);
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1500);
                  }}
                />
              </div>
              <br />
              <p>The first person to come to this URL will play with you.</p>
            </div>
            <div class="invite__p2p">
              <h2 class="ninja-title">Keep this tab open</h2>
              <br />
              <p>The game is peer-to-peer and lives in your two browsers, not on a server.</p>
            </div>
          </div>
          <form
            class="cancel"
            onSubmit={e => {
              e.preventDefault();
              forgetGame(id);
              go('#/');
            }}
          >
            <button type="submit" class="button button-red text" data-icon={licon.X}>
              Cancel
            </button>
          </form>
        </div>
      </main>
    );
  }

  return <Game id={id} ctrl={ctrl} go={go} />;
}

/** A seated (or watched) game: lila's `main.round`. Re-rendered by the parent on every change. */
function Game({ id, ctrl, go }: { id: string; ctrl: GameCtrl; go: (hash: string) => void }) {
  const cols = useDisplayColumns();
  const [flipped, setFlipped] = useState(false);
  const [viewPly, setViewPly] = useState<number>();
  const [confirm, setConfirm] = useState<'resign' | undefined>();
  const [menu, setMenu] = useState(false);
  const [chatText, setChatText] = useState('');
  const movesEl = useRef<HTMLElement>(null);
  const chatEl = useRef<HTMLOListElement>(null);

  const game = ctrl.game!;
  const rep = ctrl.replay!;
  const plies = game.moves.length;
  const ended = game.status === 'ended';
  const playable = game.status === 'started';

  useEffect(() => setViewPly(undefined), [plies, id]);
  useEffect(() => {
    const moves = movesEl.current;
    if (!moves) return;
    if (viewPly === undefined) moves.scrollLeft = moves.scrollTop = 99999;
    else {
      const cur = moves.querySelector<HTMLElement>(`.${ACTIVE}`);
      if (!cur) moves.scrollLeft = moves.scrollTop = 0;
      else if (cols === 1) moves.scrollLeft = cur.offsetLeft - moves.offsetWidth / 2 + cur.offsetWidth / 2;
      else moves.scrollTop = cur.offsetTop - moves.offsetHeight / 2 + cur.offsetHeight / 2;
    }
  }, [plies, viewPly, ended, cols]);
  useEffect(() => {
    if (chatEl.current) chatEl.current.scrollTop = chatEl.current.scrollHeight;
  }, [game.chat.length]);

  // lila flags the page body while a game is in progress.
  useEffect(() => {
    document.body.classList.toggle('playing', playable);
    return () => document.body.classList.remove('playing');
  }, [playable]);

  useEffect(() => {
    if (!menu) return;
    const away = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('.board-menu, .board-menu-toggle-btn')) setMenu(false);
    };
    document.addEventListener('click', away);
    return () => document.removeEventListener('click', away);
  }, [menu]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const n = ctrl.game?.moves.length ?? 0;
      const step = (d: number) =>
        setViewPly(v => {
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
  }, [ctrl]);

  const shownPly = Math.min(viewPly ?? plies, plies);
  const viewPos = useMemo(
    () => (shownPly === plies ? rep.pos : (makePos(game.variant, rep.fens[shownPly]) ?? rep.pos)),
    [game.variant, rep, shownPly, plies],
  );

  const me = ctrl.myColor;
  const info = variantInfo(game.variant);
  const orientation: Color = (me ?? 'white') === 'white' !== flipped ? 'white' : 'black';
  const live = shownPly === plies;
  const fog = game.variant === 'fogOfWar';
  const fogFor = fog && !ended && me ? me : undefined;
  const spectatorFog = fog && !ended && !me;
  const canAnalyse = ended || (!fog && !me);
  const jump = (ply: number) => setViewPly(ply >= plies ? undefined : Math.max(0, ply));

  const { board, pocket } = useBoard({
    pos: viewPos,
    orientation,
    movable: live && !ended ? me : undefined,
    lastMove: shownPly > 0 ? game.moves[shownPly - 1] : undefined,
    fogFor,
    premoves: true,
    onMove: uci => ctrl.move(uci),
  });

  // --- players and clocks ----------------------------------------------------

  const colorAt = (position: Position): Color => (position === 'bottom' ? orientation : opposite(orientation));

  const user = (position: Position) => {
    const color = colorAt(position);
    const online = ctrl.online(color);
    return (
      <div class={`ruser-${position} ruser user-link ${online ? 'online' : 'offline'}`}>
        <icon class="line" title={online ? 'Joined the game' : 'Left the game'} />
        {el('name', null, ctrl.name(color))}
      </div>
    );
  };

  const clock = (position: Position) => {
    const color = colorAt(position);
    const ms = ctrl.remaining(color);
    if (ms === undefined || !game.clock) {
      // No clock: lila says whose turn it is in the same spot.
      if (ended) return null;
      return (
        <div class={`rclock rclock-turn rclock-${position}`}>
          {ctrl.turn === color && (
            <div class="rclock-turn__text">
              {!me ? `${color === 'white' ? 'White' : 'Black'} plays` : color === me ? 'Your turn' : 'Waiting for opponent'}
            </div>
          )}
        </div>
      );
    }
    const running = ctrl.clockRunning && ctrl.turn === color;
    const emerg = !ended && ms < Math.min(10000, game.clock.initial * 125);
    const barTime = 1000 * (Math.max(game.clock.initial, 2) + 5 * game.clock.increment);
    const classes = ['rclock', `rclock-${position}`, `rclock-${color}`];
    if (ms <= 0) classes.push('outoftime');
    if (running) classes.push('running');
    if (emerg) classes.push('emerg');
    return (
      <div class={classes.join(' ')}>
        {cols > 1 && plies >= 2 && (
          <div class="bar" style={{ transform: `scale(${Math.max(0, Math.min(1, ms / barTime))}, 1)` }} />
        )}
        <div class={`time ${ms > 3600 * 1000 ? 'hour' : ''}`}>{clockTime(ms, running)}</div>
        {me && color !== me && !ended && (
          <button class="moretime" type="button" title="Give 15 seconds" data-icon={licon.PlusButton} onClick={() => ctrl.giveTime()} />
        )}
      </div>
    );
  };

  const materialPos = viewPos.pockets || fogFor || spectatorFog ? undefined : viewPos;

  // --- move list -------------------------------------------------------------

  const hidden = (i: number) => (fogFor ? (i % 2 === 0 ? 'white' : 'black') !== fogFor : spectatorFog);
  const startFen = rep.fens[0].split(' ');
  const firstPly = (startFen[1] === 'b' ? 1 : 0) + (parseInt(startFen[5] ?? '1', 10) - 1) * 2;
  const moveEls: Children[] = [];
  rep.sans.forEach((san, i) => {
    const ply = firstPly + i;
    if (ply % 2 === 0) moveEls.push(el(INDEX, null, ply / 2 + 1));
    else if (i === 0) moveEls.push(el(INDEX, null, (ply + 1) / 2), el(MOVE, null, '…'));
    moveEls.push(el(MOVE, { class: shownPly === i + 1 ? ACTIVE : undefined, onMouseDown: () => jump(i + 1) }, hidden(i) ? '?' : san));
  });

  const aborted = game.reason === 'aborted';
  const result = ended && (
    <div class="result-wrap">
      <p class="result">{aborted ? '' : game.winner === 'white' ? '1-0' : game.winner === 'black' ? '0-1' : '½-½'}</p>
      <p class="status">{resultText(game)}</p>
    </div>
  );

  const analysisHref = `#/analysis/${id}`;
  const menuToggle = (
    <button class={`fbt board-menu-toggle-btn ${menu ? 'active' : ''}`} title="Menu" data-icon={licon.Hamburger} onClick={() => setMenu(m => !m)} />
  );

  const jumps: [string, number][] = [
    [licon.JumpFirst, 0],
    [licon.JumpPrev, shownPly - 1],
    [licon.JumpNext, shownPly + 1],
    [licon.JumpLast, plies],
  ];
  const buttons = el(
    RBUTTONS,
    null,
    canAnalyse ? <a class="fbt analysis" title="Analysis board" href={analysisHref} data-icon={licon.Microscope} /> : <div class="noop" />,
    jumps.map(([icon, ply]) => (
      <button class="fbt repeatable" disabled={ply === shownPly || ply < 0 || ply > plies} data-icon={icon} onClick={() => jump(ply)} />
    )),
    menuToggle,
  );

  const boardMenu = menu && (
    <div class="board-menu">
      <section>
        <button
          class={`button text ${flipped ? 'active' : ''}`}
          title="Hotkey: f"
          data-icon={licon.ChasingArrows}
          onClick={() => {
            setFlipped(f => !f);
            setMenu(false);
          }}
        >
          Flip board
        </button>
      </section>
    </div>
  );

  const initMessage = playable && plies === 0 && me && (
    <div class="message" data-icon={licon.InfoCircle}>
      <div>
        You play the {me} pieces
        {ctrl.turn === me && (
          <>
            <br />
            <strong>It's your turn!</strong>
          </>
        )}
      </div>
    </div>
  );

  const movesOrResult = el(MOVES, { ref: movesEl }, moveEls, result);
  const replay = el(
    RMOVES,
    null,
    buttons,
    boardMenu,
    initMessage ||
      (cols === 1 ? (
        <div class="col1-moves">
          <button class="fbt" disabled={shownPly === 0} data-icon={licon.JumpPrev} onClick={() => jump(shownPly - 1)} />
          {movesOrResult}
          <button class="fbt" disabled={live} data-icon={licon.JumpNext} onClick={() => jump(shownPly + 1)} />
        </div>
      ) : (
        movesOrResult
      )),
  );

  // --- controls --------------------------------------------------------------

  /** lila's `div.question` prompt for an outstanding draw or takeback offer. */
  const question = (kind: OfferKind, sent: string, received: string, yesIcon: string) => {
    const by = ctrl.offers[kind];
    if (!by || !me) return null;
    const mine = by === me;
    return (
      <div class="question" key={kind + by}>
        <a class="no" title={mine ? 'Cancel' : 'Decline'} data-icon={licon.X} onClick={() => ctrl.decline(kind)} />
        <p>{mine ? sent : received}</p>
        {!mine && <a class="yes" title="Accept" data-icon={yesIcon} onClick={() => ctrl.accept(kind)} />}
      </div>
    );
  };

  const fbt = (cls: string, icon: string, title: string, enabled: boolean, onClick: () => void) => (
    <button class={`fbt ${cls}`} disabled={!enabled} title={title} onClick={onClick}>
      <span data-icon={icon} />
    </button>
  );

  let controls: Children = null;
  if (me && !ended) {
    const prompts = [
      question('takeback', 'Takeback sent', 'Your opponent proposes a takeback', licon.Back),
      question('draw', 'Draw offer sent', 'Your opponent offers a draw', licon.OneHalf),
    ];
    // A prompt that needs an answer takes the place of the icons, as on lila.
    const asked = (['takeback', 'draw'] as const).some(k => ctrl.offers[k] === opposite(me));
    const abortable = ctrl.canAbort;
    const confirming = confirm === 'resign';
    const actConfirm = (icon: string, title: string) => (
      <div class="act-confirm">
        <button
          class="fbt yes"
          title={title}
          data-icon={icon}
          onClick={() => {
            ctrl.resign();
            setConfirm(undefined);
          }}
        />
        <button class="fbt no" title="Cancel" data-icon={licon.X} onClick={() => setConfirm(undefined)} />
      </div>
    );
    const icons = asked
      ? []
      : [
          abortable
            ? confirming
              ? actConfirm(licon.X, 'Abort game')
              : fbt('abort', licon.X, 'Abort game', true, () => setConfirm('resign'))
            : fbt('takeback-yes', licon.Back, 'Propose a takeback', plies > 0 && !ctrl.offers.takeback, () => ctrl.offer('takeback')),
          fbt('draw-yes', licon.OneHalf, 'Offer draw', plies >= 2 && !ctrl.offers.draw, () => ctrl.offer('draw')),
          !abortable && confirming
            ? actConfirm(licon.FlagOutline, 'Resign')
            : fbt('resign', licon.FlagOutline, 'Resign', !abortable, () => setConfirm('resign')),
          menuToggle,
        ];
    controls = (
      <div class="rcontrols">
        <div class={`ricons ${confirming && !asked ? 'confirm' : ''} ${icons.length ? '' : 'empty'}`}>{icons}</div>
        {prompts}
      </div>
    );
  } else if (ended && me) {
    const offer = ctrl.offers.rematch;
    const mine = offer === me;
    const theirs = !!offer && !mine;
    controls = (
      <div class="rcontrols">
        <div class="follow-up">
          {game.rematch ? (
            <a class="fbt text" href={`#/g/${game.rematch}`}>
              Go to rematch
            </a>
          ) : (
            <>
              {theirs && <button class="rematch-decline" data-icon={licon.X} title="Decline" onClick={() => ctrl.decline('rematch')} />}
              <button
                class={`fbt rematch white ${mine ? 'me' : ''} ${theirs ? 'glowing' : ''}`}
                title={theirs ? 'Your opponent wants to play a new game with you' : mine ? 'Rematch offer sent' : ''}
                onClick={() => (mine ? ctrl.decline('rematch') : theirs ? ctrl.accept('rematch') : ctrl.offer('rematch'))}
              >
                {mine ? <Spinner /> : <span>Rematch</span>}
              </button>
            </>
          )}
          <button class="fbt new-opponent" onClick={() => go('#/')}>
            New opponent
          </button>
          <a class="fbt" href={analysisHref}>
            Analysis board
          </a>
        </div>
      </div>
    );
  } else if (ended) {
    controls = (
      <div class="rcontrols">
        <div class="follow-up">
          {game.rematch && (
            <a class="fbt text" href={`#/g/${game.rematch}`}>
              View rematch
            </a>
          )}
          <a class="fbt" href={analysisHref}>
            Analysis board
          </a>
        </div>
      </div>
    );
  }

  // --- page ------------------------------------------------------------------

  return (
    <main class="round">
      {/* As on lila, crazyhouse swaps in the bundle that also styles the pockets. */}
      <PageCss key={game.variant} name={game.variant === 'crazyhouse' ? 'roundZh' : 'round'} />
      <aside class="round__side">
        <div class="game__meta">
          <section>
            <div class="game__meta__infos" data-icon={perfIcon(game.variant, game.clock)}>
              <div class="header">
                <div class="setup">
                  {timeControlLabel(game.clock)} • Casual •{' '}
                  <a class="variant-link" title={info.blurb}>
                    {perfName(game.variant, game.clock)}
                  </a>
                </div>
                <time class="timeago">{timeAgo(game.createdAt)}</time>
              </div>
            </div>
            <div class="game__meta__players">
              {(['white', 'black'] as const).map(color => (
                <div class={`player color-icon is ${color} text`}>
                  <span class="user-link">{ctrl.name(color)}</span>
                </div>
              ))}
            </div>
          </section>
          {ended && <section class="status">{resultText(game)}</section>}
        </div>
        <section class="mchat">
          <div class="mchat__tabs nb_1" role="tablist">
            <button class="mchat__tab discussion mchat__tab-active" role="tab">
              <span>Chat room{isLocalTransport() && ' (local test mode)'}</span>
            </button>
          </div>
          <div class="mchat__content discussion">
            {el(
              'ol',
              { class: 'mchat__messages chat-v-1', role: 'log', 'aria-live': 'polite', 'aria-atomic': 'false', ref: chatEl },
              game.chat.map(line => (
                <li class={me && line.color === me ? 'me' : undefined}>
                  <span class="user-link">{line.name}</span> {el('t', null, line.text)}
                </li>
              )),
            )}
            <input
              type="text"
              class="mchat__say"
              placeholder="Please be nice in the chat!"
              autocomplete="off"
              enterkeyhint="send"
              maxLength={300}
              aria-label="Chat input"
              value={chatText}
              onInput={e => setChatText((e.target as HTMLInputElement).value)}
              onKeyDown={e => {
                if (e.key === 'Escape') (e.target as HTMLInputElement).blur();
                if (e.key !== 'Enter') return;
                ctrl.chat(chatText);
                setChatText('');
              }}
            />
          </div>
        </section>
      </aside>

      <div class={`round__app variant-${game.variant}`}>
        <div class="round__app__board main-board">{board}</div>
        {pocket('top') || material(materialPos, colorAt('top'), 'top')}
        <div class="round__app__table" />
        {user('top')}
        {replay}
        {controls}
        {user('bottom')}
        {clock('top')}
        {clock('bottom')}
        {pocket('bottom') || material(materialPos, colorAt('bottom'), 'bottom')}
      </div>

      <div class="round__underboard" />
      <div class="round__underchat" />
    </main>
  );
}
