// Lobby and the "challenge a friend" dialog, in lichess' markup (ui/lobby in lila).
import { Chessground } from 'chessground';
import type { Key } from 'chessground/types';
import { makeBoardFen } from 'chessops/fen';
import type { Color } from 'chessops/types';
import { useEffect, useRef, useState } from 'preact/hooks';
import { usePageCss } from '../css';
import { createGame, scoreText } from '../game/ctrl';
import { speedName, type Clock, type GameData } from '../game/types';
import { licon } from '../licon';
import { makePos, replay, VARIANTS, variantInfo, type VariantKey } from '../rules/pos';
import { forgetGame, listGames, playerId, prefs, setPrefs } from '../store';

const POOLS: [number, number][] = [
  [1, 0], [2, 1], [3, 0],
  [3, 2], [5, 0], [5, 3],
  [10, 0], [10, 5], [15, 10],
  [30, 0], [30, 20],
];

const PRESETS: [number, number][] = [
  [1, 0], [2, 1], [3, 0], [3, 2], [5, 0], [5, 3], [10, 0], [10, 5], [15, 10], [30, 0],
];

// lichess' slider steps.
const MINUTES = [0, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 25, 30, 35, 40, 45, 60, 75, 90, 105, 120, 135, 150, 165, 180];
const INCREMENTS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 25, 30, 35, 40, 45, 60, 90, 120, 150, 180];

const showTime = (m: number) => (m === 0.25 ? '¼' : m === 0.5 ? '½' : m === 0.75 ? '¾' : String(m));

export const VARIANT_ICON: Record<VariantKey, string> = {
  standard: licon.CrownElite,
  chess960: licon.DieSix,
  kingOfTheHill: licon.FlagKingHill,
  antichess: licon.Antichess,
  atomic: licon.Atom,
  threeCheck: licon.ThreeCheckStack,
  horde: licon.Keypad,
  racingKings: licon.FlagRacingKings,
  crazyhouse: licon.Crazyhouse,
  fromPosition: licon.Pencil,
  fogOfWar: licon.Eye,
  duck: licon.Feather,
};

/** Everything that can start without further input (From Position needs a FEN). */
const QUICK_VARIANTS: VariantKey[] = VARIANTS.map(v => v.key).filter(k => k !== 'fromPosition');

type TimeMode = 'realTime' | 'unlimited';
type ColorChoice = Color | 'random';
const COLOR_NAMES: Record<ColorChoice, string> = { white: 'White', random: 'Random side', black: 'Black' };

function VariantPicker({ id, value, onChange, variants }: { id: string; value: VariantKey; onChange: (v: VariantKey) => void; variants: VariantKey[] }) {
  const [open, setOpen] = useState(false);
  const pick = (v: VariantKey) => {
    onChange(v);
    setOpen(false);
  };
  return (
    <div class={`mselect ${open ? 'mselect__active' : ''}`}>
      <input class="mselect__toggle" type="checkbox" id={id} checked={open} onChange={() => setOpen(o => !o)} />
      <label class="mselect__label" for={id}>
        <span class="icon" data-icon={VARIANT_ICON[value]} />
        <div class="text">
          <span class="name">{variantInfo(value).name}</span>
          <span class="desc">{variantInfo(value).blurb}</span>
        </div>
      </label>
      {open && (
        <>
          <div class="fullscreen-mask" onClick={() => setOpen(false)} />
          <div class="mselect__list">
            <table>
              <tbody>
                {variants.map(key => (
                  <tr
                    class={`mselect__item ${key === value ? 'current' : ''}`}
                    tabIndex={0}
                    onClick={() => pick(key)}
                    onKeyDown={e => e.key === 'Enter' && pick(key)}
                  >
                    <td class="icon"><span data-icon={VARIANT_ICON[key]} /></td>
                    <td class="name">{variantInfo(key).name}</td>
                    <td class="desc">{variantInfo(key).blurb}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

function Setup({ close, go, initial }: { close: () => void; go: (hash: string) => void; initial: VariantKey }) {
  usePageCss('setup');
  const dialog = useRef<HTMLDialogElement>(null);
  const [variant, setVariant] = useState<VariantKey>(initial);
  const [fen, setFen] = useState('');
  const [mode, setMode] = useState<TimeMode>('realTime');
  const [timeV, setTimeV] = useState(MINUTES.indexOf(5));
  const [incV, setIncV] = useState(INCREMENTS.indexOf(3));
  const [color, setColor] = useState<ColorChoice>('random');
  const minutes = MINUTES[timeV];
  const increment = INCREMENTS[incV];
  const fenOk = variant !== 'fromPosition' || (!!fen && !!makePos('fromPosition', fen));
  const clockOk = mode !== 'realTime' || minutes > 0 || increment > 0;
  const valid = fenOk && clockOk;

  useEffect(() => {
    const el = dialog.current;
    if (el && !el.open) el.showModal();
  }, []);

  const submit = () => {
    if (!valid) return;
    const clock: Clock | undefined = mode === 'realTime' ? { initial: Math.round(minutes * 60), increment } : undefined;
    go(`#/g/${createGame({ variant, fen, clock, color })}`);
  };

  return (
    <dialog
      ref={dialog}
      class="game-setup-dialog"
      aria-labelledby="lobby-setup-modal-title"
      aria-modal="true"
      onClose={close}
      onClick={e => e.target === dialog.current && close()}
    >
      <div class="close-button-anchor">
        <button class="close-button" data-icon={licon.X} aria-label="Close" onClick={close} />
      </div>
      <div class="scrollable">
        <div class="dialog-content game-setup">
          <h2 id="lobby-setup-modal-title">Challenge a friend</h2>
          <div class="setup-content">
            <VariantPicker id="mselect-variant" value={variant} onChange={setVariant} variants={VARIANTS.map(v => v.key)} />

            {variant === 'fromPosition' && (
              <div class="config-group">
                <div class="fen__form">
                  <input
                    id="fen-input"
                    class={fen && !fenOk ? 'failure' : ''}
                    placeholder="Paste the FEN text here"
                    value={fen}
                    spellcheck={false}
                    onInput={e => setFen((e.target as HTMLInputElement).value.replace(/_/g, ' ').trim())}
                  />
                </div>
                {fen && fenOk && (
                  <a class="fen__board">
                    <MiniBoard fen={fen} orientation={color === 'black' ? 'black' : 'white'} tag="div" extraClass="position" />
                  </a>
                )}
              </div>
            )}

            <div class="config-group time-control-tabs">
              <div class="tabs-horiz" role="tablist">
                {(['unlimited', 'realTime'] as const).map(m => (
                  <button role="tab" tabIndex={mode === m ? 0 : -1} aria-selected={mode === m} class={mode === m ? 'active' : ''} onClick={() => setMode(m)}>
                    {m === 'realTime' ? 'Real time' : 'Unlimited'}
                  </button>
                ))}
              </div>
              {mode === 'realTime' ? (
                <div class="time-panel" role="tabpanel">
                  <div class="sliders-grid">
                    <div class="slider-container">
                      <div class="label-row">
                        <label for="gameTime">
                          Minutes per side
                          <span class="val-box">{showTime(minutes)}</span>
                        </label>
                      </div>
                      <input class={`range ${clockOk ? '' : 'failure'}`} type="range" min={0} max={38} value={timeV} id="gameTime" onInput={e => setTimeV(+(e.target as HTMLInputElement).value)} />
                    </div>
                    <div class="slider-separator">+</div>
                    <div class="slider-container">
                      <div class="label-row">
                        <label for="increment">
                          <span class="val-box">{increment}</span>
                          Increment in seconds
                        </label>
                      </div>
                      <input class={`range ${clockOk ? '' : 'failure'}`} type="range" min={0} max={30} value={incV} id="increment" onInput={e => setIncV(+(e.target as HTMLInputElement).value)} />
                    </div>
                  </div>
                  <div class="presets">
                    {PRESETS.map(([lim, inc]) => (
                      <button
                        class={`preset-btn ${minutes === lim && increment === inc ? 'active' : ''}`}
                        onClick={() => {
                          setTimeV(MINUTES.indexOf(lim));
                          setIncV(INCREMENTS.indexOf(inc));
                        }}
                      >
                        {showTime(lim)}+{inc}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div class="time-panel" role="tabpanel">
                  No clock: both players can take as long as they like on every move.
                </div>
              )}
            </div>

            <div class="config-group">
              <div class="label">Side</div>
              <group class="radio color-picker color-cards">
                {(['white', 'random', 'black'] as const).map(c => (
                  <div>
                    <input id={`color-${c}`} name="color" type="radio" value={c} checked={color === c} onChange={() => setColor(c)} />
                    <label for={`color-${c}`}>
                      <div class={`color-picker__button ${c}`}>
                        <icon />
                      </div>
                      <span class="text">{COLOR_NAMES[c]}</span>
                    </label>
                  </div>
                ))}
              </group>
            </div>
          </div>
          <div class="footer">
            <button
              class={`button button-metal lobby__start__button lobby__start__button--friend ${valid ? '' : 'disabled'}`}
              disabled={!valid}
              onClick={submit}
            >
              Challenge a friend
            </button>
          </div>
        </div>
      </div>
    </dialog>
  );
}

function MiniBoard({ fen, orientation, lastMove, tag = 'span', extraClass = '' }: { fen: string; orientation: Color; lastMove?: string; tag?: 'span' | 'div'; extraClass?: string }) {
  const el = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!el.current) return;
    const piece = lastMove?.split(',')[0];
    const cg = Chessground(el.current, {
      fen: fen.split(' ')[0].replace('*', '1'),
      orientation,
      viewOnly: true,
      coordinates: false,
      drawable: { enabled: false, visible: false },
      lastMove: piece && piece[1] !== '@' ? [piece.slice(0, 2) as Key, piece.slice(2, 4) as Key] : undefined,
    });
    return () => cg.destroy();
  }, [fen, orientation, lastMove]);
  const Tag = tag as 'span';
  return <Tag class={`mini-board cg-wrap is2d ${extraClass}`} ref={el as preact.RefObject<HTMLSpanElement>} />;
}

/** What the lobby may show of a game: in a live fog-of-war game, only your own army. */
const previewFen = (g: GameData, me: Color | undefined): string => {
  const r = replay(g.variant, g.fen, g.moves);
  if (!r) return g.fen;
  if (g.variant === 'fogOfWar' && g.status !== 'ended' && r.pos.visible) {
    const board = r.pos.board.clone();
    const visible = me ? r.pos.visible(me) : new Set<string>();
    for (let sq = 0; sq < 64; sq++) {
      const name = 'abcdefgh'[sq % 8] + (Math.floor(sq / 8) + 1);
      if (!visible.has(name)) board.take(sq);
    }
    return makeBoardFen(board);
  }
  return r.pos.fen();
};

export function Home({ go, setup }: { go: (hash: string) => void; setup?: boolean }) {
  usePageCss('lobby', 'setup');
  const me = playerId();
  const [variant, setVariantState] = useState<VariantKey>(() => {
    const saved = prefs().quickVariant as VariantKey;
    return QUICK_VARIANTS.includes(saved) ? saved : 'standard';
  });
  const setVariant = (v: VariantKey) => {
    setVariantState(v);
    setPrefs({ quickVariant: v });
  };
  const [, bump] = useState(0);
  const games = listGames();
  const live = games.filter(g => g.status !== 'ended');
  const [tab, setTab] = useState<'pools' | 'now_playing'>('pools');

  const quick = (minutes: number, increment: number) =>
    go(`#/g/${createGame({ variant, clock: { initial: minutes * 60, increment }, color: 'random' })}`);
  const openSetup = () => go('#/friend');

  const gameLink = (g: GameData) => {
    const color: Color | undefined = g.players.white === me ? 'white' : g.players.black === me ? 'black' : undefined;
    const oppId = color === 'white' ? g.players.black : g.players.white;
    const r = replay(g.variant, g.fen, g.moves);
    const myTurn = g.status === 'started' && !!color && r?.pos.turn === color;
    const fog = g.variant === 'fogOfWar' && g.status !== 'ended';
    return (
      <a class={g.variant} href={`#/g/${g.id}`} key={g.id + g.moves.length}>
        <MiniBoard fen={previewFen(g, color)} orientation={color ?? 'white'} lastMove={fog ? undefined : g.moves[g.moves.length - 1]} />
        <span class="meta">
          {(oppId && g.names[oppId]) || (oppId ? 'Anonymous' : 'Waiting for opponent')}
          <span class="indicator">
            {g.status === 'ended' ? scoreText(g) : myTurn ? 'Your turn' : ' '}
          </span>
        </span>
      </a>
    );
  };

  return (
    <main class="lobby">
      <div class="lobby__table">
        <div class="lobby__start">
          <button class="button button-metal lobby__start__button lobby__start__button--friend" type="button" onClick={openSetup}>
            Challenge a friend
          </button>
          <button class="button button-metal lobby__start__button lobby__start__button--ai" type="button" onClick={() => go('#/analysis')}>
            Analysis board
          </button>
        </div>
        <div class="lobby__counters">
          <a>
            <strong>{live.length}</strong> {live.length === 1 ? 'game' : 'games'} in play
          </a>
          <a>
            <strong>{VARIANTS.length}</strong> variants
          </a>
        </div>
      </div>
      <div class="lobby__side">
        <div class="about-side">
          Chess with friends, peer-to-peer: no accounts and no server. Create a game, send the link, and your
          two browsers connect directly to each other. <a href="#/analysis">Analysis board...</a>
        </div>
      </div>
      <div class={`lobby__app lobby__app-${tab} lck-${tab}`}>
        <div class="tabs-horiz" role="tablist">
          <button role="tab" class={tab === 'pools' ? 'active' : ''} onClick={() => setTab('pools')}>
            Quick pairing
          </button>
          {(games.length > 0 || tab === 'now_playing') && (
            <button role="tab" class={tab === 'now_playing' ? 'active' : ''} onClick={() => setTab('now_playing')}>
              {games.length} {games.length === 1 ? 'game' : 'games'}
            </button>
          )}
        </div>
        {tab === 'pools' && (
          <div class="game-setup lobby-variant">
            <VariantPicker id="mselect-quick-variant" value={variant} onChange={setVariant} variants={QUICK_VARIANTS} />
          </div>
        )}
        {tab === 'pools' ? (
          <div class="lobby__app__content lpools">
            {POOLS.map(([lim, inc]) => (
              <div
                class="lpool"
                role="button"
                tabIndex={0}
                data-id={`${lim}+${inc}`}
                onClick={() => quick(lim, inc)}
                onKeyDown={e => (e.key === 'Enter' || e.key === ' ') && quick(lim, inc)}
              >
                <div class="clock">{lim}+{inc}</div>
                <div class="perf">{speedName({ initial: lim * 60, increment: inc })}</div>
              </div>
            ))}
            <div class="lpool" role="button" tabIndex={0} data-id="custom" onClick={openSetup} onKeyDown={e => e.key === 'Enter' && openSetup()}>
              Custom
            </div>
          </div>
        ) : (
          <div class="lobby__app__content lnow_playing">
            <div class="now-playing">{games.map(gameLink)}</div>
          </div>
        )}
      </div>
      <div class="lobby__about">
        <a href="#/friend">Challenge a friend</a>
        <a href="#/analysis">Analysis board</a>
        <a href="https://github.com/Nockname/chess" target="_blank" rel="noopener">Source code</a>
        {games.length > 0 && (
          <a
            onClick={() => {
              if (!confirm('Remove all finished games from this browser?')) return;
              games.filter(g => g.status === 'ended').forEach(g => forgetGame(g.id));
              bump(n => n + 1);
            }}
          >
            Clear finished games
          </a>
        )}
      </div>
      {setup && <Setup close={() => go('#/')} go={go} initial={variant} />}
    </main>
  );
}
