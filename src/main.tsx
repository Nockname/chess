import 'chessground/assets/chessground.base.css';
import 'chessground/assets/chessground.cburnett.css';
import './style.css';
import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { prefs, setPrefs, type Prefs } from './store';
import { Analysis } from './ui/Analysis';
import { Home } from './ui/Home';
import { Round } from './ui/Round';

const go = (hash: string) => {
  location.hash = hash;
};

function App() {
  const [hash, setHash] = useState(location.hash);
  const [p, setP] = useState(prefs());
  useEffect(() => {
    const onHash = () => setHash(location.hash);
    const onPrefs = () => setP(prefs());
    window.addEventListener('hashchange', onHash);
    window.addEventListener('prefs', onPrefs);
    return () => {
      window.removeEventListener('hashchange', onHash);
      window.removeEventListener('prefs', onPrefs);
    };
  }, []);

  const [, route, arg] = hash.split('/');
  let page;
  if (route === 'g' && arg) page = <Round key={arg} id={arg} go={go} />;
  else if (route === 'analysis') page = <Analysis key={arg ?? 'new'} gameId={arg} />;
  else page = <Home go={go} />;

  return (
    <>
      <header class="site-header">
        <a class="site-title" href="#/">
          chess<span>.nhagedorn.com</span>
        </a>
        <nav>
          <a href="#/" class={!route ? 'active' : ''}>Play</a>
          <a href="#/analysis" class={route === 'analysis' ? 'active' : ''}>Analysis</a>
        </nav>
        <div class="site-prefs">
          <input
            class="name-input"
            placeholder="Your name"
            maxLength={20}
            value={p.name}
            onChange={e => setPrefs({ name: (e.target as HTMLInputElement).value.trim() })}
          />
          <select title="Board theme" value={p.board} onChange={e => setPrefs({ board: (e.target as HTMLSelectElement).value as Prefs['board'] })}>
            {['brown', 'blue', 'green', 'purple', 'grey'].map(b => (
              <option value={b}>{b[0].toUpperCase() + b.slice(1)}</option>
            ))}
          </select>
          <button title="Sound" onClick={() => setPrefs({ sound: !p.sound })}>{p.sound ? '🔊' : '🔇'}</button>
        </div>
      </header>
      {page}
    </>
  );
}

render(<App />, document.getElementById('app')!);
