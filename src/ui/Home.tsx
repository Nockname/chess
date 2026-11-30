import type { Color } from 'chessops/types';
import { useState } from 'preact/hooks';
import { createGame, scoreText } from '../game/ctrl';
import { speedName, timeControlLabel, type Clock } from '../game/types';
import { makePos, VARIANTS, variantInfo, type VariantKey } from '../rules/pos';
import { forgetGame, listGames, playerId } from '../store';

const PRESETS: [number, number][] = [
  [1, 0], [2, 1], [3, 0],
  [3, 2], [5, 0], [5, 3],
  [10, 0], [10, 5], [15, 10],
  [30, 0], [30, 20],
];

// The same slider steps lichess offers.
const MINUTES = [0, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 25, 30, 35, 40, 45, 60, 75, 90, 105, 120, 135, 150, 165, 180];
const INCREMENTS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 25, 30, 35, 40, 45, 60, 90, 120, 150, 180];

const fmtMinutes = (m: number) => (m === 0.25 ? '¼' : m === 0.5 ? '½' : m === 0.75 ? '¾' : String(m));

function Setup({ close, go }: { close: () => void; go: (hash: string) => void }) {
  const [variant, setVariant] = useState<VariantKey>('standard');
  const [fen, setFen] = useState(variantInfo('standard').fen);
  const [timed, setTimed] = useState(true);
  const [minIdx, setMinIdx] = useState(MINUTES.indexOf(5));
  const [incIdx, setIncIdx] = useState(INCREMENTS.indexOf(3));
  const minutes = MINUTES[minIdx];
  const increment = INCREMENTS[incIdx];
  const fenOk = variant !== 'fromPosition' || !!makePos('fromPosition', fen);
  const clockOk = !timed || minutes > 0 || increment > 0;

  const start = (color: Color | 'random') => {
    const clock: Clock | undefined = timed ? { initial: Math.round(minutes * 60), increment } : undefined;
    go(`#/g/${createGame({ variant, fen, clock, color })}`);
  };

  return (
    <div class="modal-back" onClick={close}>
      <div class="modal" onClick={e => e.stopPropagation()}>
        <button class="modal-close" onClick={close}>✕</button>
        <h2>Play with a friend</h2>
        <div class="field">
          <label>Variant</label>
          <select value={variant} onChange={e => setVariant((e.target as HTMLSelectElement).value as VariantKey)}>
            {VARIANTS.map(v => (
              <option value={v.key}>{v.name}</option>
            ))}
          </select>
        </div>
        <p class="muted blurb">{variantInfo(variant).blurb}</p>
        {variant === 'fromPosition' && (
          <div class="field">
            <label>FEN</label>
            <input class={fenOk ? '' : 'invalid'} value={fen} spellcheck={false} onInput={e => setFen((e.target as HTMLInputElement).value.trim())} />
          </div>
        )}
        <div class="field">
          <label>Time control</label>
          <select value={timed ? 'clock' : 'none'} onChange={e => setTimed((e.target as HTMLSelectElement).value === 'clock')}>
            <option value="clock">Real time</option>
            <option value="none">Unlimited</option>
          </select>
        </div>
        {timed && (
          <>
            <div class="slider">
              <span>Minutes per side: <b>{fmtMinutes(minutes)}</b></span>
              <input type="range" min={0} max={MINUTES.length - 1} value={minIdx} onInput={e => setMinIdx(+(e.target as HTMLInputElement).value)} />
            </div>
            <div class="slider">
              <span>Increment in seconds: <b>{increment}</b></span>
              <input type="range" min={0} max={INCREMENTS.length - 1} value={incIdx} onInput={e => setIncIdx(+(e.target as HTMLInputElement).value)} />
            </div>
            <p class="muted blurb">
              {clockOk ? `${fmtMinutes(minutes)}+${increment} • ${speedName({ initial: minutes * 60, increment })}` : 'Pick some time or an increment'}
            </p>
          </>
        )}
        <div class="color-pick">
          <button title="Black" disabled={!fenOk || !clockOk} onClick={() => start('black')}><i class="side-king black" /></button>
          <button title="Random side" class="random" disabled={!fenOk || !clockOk} onClick={() => start('random')}><i class="side-king random" /></button>
          <button title="White" disabled={!fenOk || !clockOk} onClick={() => start('white')}><i class="side-king white" /></button>
        </div>
      </div>
    </div>
  );
}

export function Home({ go }: { go: (hash: string) => void }) {
  const [setup, setSetup] = useState(false);
  const [, bump] = useState(0);
  const me = playerId();
  const games = listGames();

  const quick = (minutes: number, increment: number) =>
    go(`#/g/${createGame({ variant: 'standard', clock: { initial: minutes * 60, increment }, color: 'random' })}`);

  return (
    <main class="lobby">
      <div class="lobby-side">
        <div class="box intro">
          <h2>Chess with friends</h2>
          <p>
            No accounts, no server. Create a game, send the link to a friend, and your two browsers connect
            directly to each other.
          </p>
        </div>
      </div>
      <div class="lobby-app">
        <div class="lobby-tabs"><span class="active">Quick game</span></div>
        <div class="pool">
          {PRESETS.map(([m, i]) => (
            <button onClick={() => quick(m, i)}>
              <span class="clock">{m}+{i}</span>
              <span class="perf">{speedName({ initial: m * 60, increment: i })}</span>
            </button>
          ))}
          <button onClick={() => setSetup(true)}>
            <span class="perf custom">Custom</span>
          </button>
        </div>
      </div>
      <div class="lobby-buttons">
        <button class="button big" onClick={() => setSetup(true)}>Play with a friend</button>
        <button class="button big" onClick={() => go('#/analysis')}>Analysis board</button>
        <p class="muted">Variants: {VARIANTS.filter(v => v.key !== 'standard' && v.key !== 'fromPosition').map(v => v.name).join(', ')}.</p>
      </div>
      {games.length > 0 && (
        <div class="lobby-games box">
          <h3>Your games</h3>
          <table>
            <tbody>
              {games.map(g => {
                const color = g.players.white === me ? 'white' : g.players.black === me ? 'black' : undefined;
                const oppId = color === 'white' ? g.players.black : g.players.white;
                return (
                  <tr onClick={() => go(`#/g/${g.id}`)}>
                    <td><i class={`dot ${color ?? 'spectator'}`} /></td>
                    <td>{timeControlLabel(g.clock)}</td>
                    <td>{variantInfo(g.variant).name}</td>
                    <td>vs {(oppId && g.names[oppId]) || (oppId ? 'Anonymous' : '—')}</td>
                    <td>{g.status === 'created' ? 'Waiting for opponent' : g.status === 'started' ? `Playing • move ${Math.floor(g.moves.length / 2) + 1}` : scoreText(g)}</td>
                    <td class="muted">{new Date(g.createdAt).toLocaleDateString()}</td>
                    <td>
                      <button
                        title="Remove from this list"
                        onClick={e => {
                          e.stopPropagation();
                          forgetGame(g.id);
                          bump(n => n + 1);
                        }}
                      >
                        ✕
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {setup && <Setup close={() => setSetup(false)} go={go} />}
    </main>
  );
}
