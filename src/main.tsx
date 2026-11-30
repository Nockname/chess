import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { mountBaseCss } from './css';
import { licon } from './licon';
import { prefs, setPrefs, type Prefs } from './store';
import { Analysis } from './ui/Analysis';
import { Home } from './ui/Home';
import { Round } from './ui/Round';

mountBaseCss();

const go = (hash: string) => {
  location.hash = hash;
};

const BOARDS: Prefs['board'][] = ['brown', 'blue', 'green', 'purple', 'grey'];

// lila sets these inline on <body>; its board sizing depends on ---zoom.
document.body.style.cssText += ';---board-opacity:100;---board-brightness:100;---board-contrast:100;---board-hue:0;---zoom:80;';

const applyPrefs = (p: Prefs) => {
  document.body.dataset.board = p.board;
  document.body.classList.toggle('coords-in', p.coords);
  document.body.classList.toggle('coords-no', !p.coords);
};

function Dasher({ p }: { p: Prefs }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('.dasher')) setOpen(false);
    };
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, [open]);
  return (
    <div class={`dasher ${open ? 'shown' : ''}`}>
      <button class="toggle anon link" title="Preferences" aria-label="Preferences" data-icon={licon.Gear} onClick={() => setOpen(o => !o)} />
      <div id="dasher_app" class="dropdown">
        <div class="links">
          <label class="dasher-field">
            Name
            <input
              placeholder="Anonymous"
              maxLength={20}
              value={p.name}
              onChange={e => setPrefs({ name: (e.target as HTMLInputElement).value.trim() })}
            />
          </label>
        </div>
        <div class="subs">
          <button class="sub" data-icon={p.sound ? licon.BellOutline : licon.Mute} onClick={() => setPrefs({ sound: !p.sound })}>
            Sound: {p.sound ? 'on' : 'off'}
          </button>
          <button class="sub" onClick={() => setPrefs({ coords: !p.coords })}>
            Board coordinates: {p.coords ? 'on' : 'off'}
          </button>
          <div class="sub board-themes">
            {BOARDS.map(b => (
              <button class={`board-swatch ${b} ${p.board === b ? 'active' : ''}`} title={b} onClick={() => setPrefs({ board: b })} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function App() {
  const [hash, setHash] = useState(location.hash);
  const [p, setP] = useState(prefs());
  useEffect(() => {
    const onHash = () => {
      setHash(location.hash);
      const toggle = document.getElementById('tn-tg') as HTMLInputElement | null;
      if (toggle) toggle.checked = false;
    };
    const onPrefs = () => setP(prefs());
    window.addEventListener('hashchange', onHash);
    window.addEventListener('prefs', onPrefs);
    return () => {
      window.removeEventListener('hashchange', onHash);
      window.removeEventListener('prefs', onPrefs);
    };
  }, []);
  useEffect(() => applyPrefs(p), [p]);

  const [, route, arg] = hash.split('/');
  let page;
  if (route === 'g' && arg) page = <Round key={arg} id={arg} go={go} />;
  else if (route === 'analysis') page = <Analysis key={arg ?? 'new'} gameId={arg} />;
  else page = <Home go={go} setup={route === 'friend'} />;

  return (
    <>
      <header id="top">
        <div class="site-title-nav">
          <input type="checkbox" id="tn-tg" class="topnav-toggle fullscreen-toggle" autocomplete="off" aria-label="Navigation" />
          <label for="tn-tg" class="fullscreen-mask" />
          <label for="tn-tg" class="hbg">
            <span class="hbg__in" />
          </label>
          <a class="site-title" href="#/">
            <div class="site-name">
              chess<span>.nhagedorn.com</span>
            </div>
          </a>
          <nav id="topnav" class="hover">
            <section>
              <a href="#/">
                <span class="play">Play</span>
                <span class="home">chess.nhagedorn.com</span>
              </a>
              <div role="group">
                <a href="#/friend">Challenge a friend</a>
              </div>
            </section>
            <section>
              <a href="#/analysis">Tools</a>
              <div role="group">
                <a href="#/analysis">Analysis board</a>
              </div>
            </section>
          </nav>
        </div>
        <div class="site-buttons">
          <Dasher p={p} />
        </div>
      </header>
      <div id="main-wrap" class="is2d">
        {page}
      </div>
    </>
  );
}

document.documentElement.classList.add('dark');
applyPrefs(prefs());
render(<App />, document.getElementById('app')!);
