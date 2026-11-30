// The lichess stylesheets are compiled per page (see scripts/build-css.mjs) and
// injected as <style> tags, so their asset URLs resolve against the document.
import { useLayoutEffect } from 'preact/hooks';
import analyse from './lila/analyse.css?inline';
import analyseZh from './lila/analyseZh.css?inline';
import roundZh from './lila/roundZh.css?inline';
import challenge from './lila/challenge.css?inline';
import dialog from './lila/dialog.css?inline';
import lobby from './lila/lobby.css?inline';
import round from './lila/round.css?inline';
import setup from './lila/setup.css?inline';
import site from './lila/site.css?inline';
import theme from './lila/theme.css?inline';
import extra from './style.css?inline';

const sheets = { theme, site, dialog, extra, lobby, setup, challenge, round, roundZh, analyse, analyseZh };
export type SheetName = keyof typeof sheets;

const counts = new Map<SheetName, number>();

const mount = (name: SheetName): void => {
  counts.set(name, (counts.get(name) ?? 0) + 1);
  if (document.getElementById(`css-${name}`)) return;
  const el = document.createElement('style');
  el.id = `css-${name}`;
  el.textContent = sheets[name];
  // Our own additions always come last so they can override.
  const last = document.getElementById('css-extra');
  if (last && name !== 'extra') document.head.insertBefore(el, last);
  else document.head.appendChild(el);
};

const unmount = (name: SheetName): void => {
  const n = (counts.get(name) ?? 1) - 1;
  counts.set(name, n);
  if (n <= 0) document.getElementById(`css-${name}`)?.remove();
};

export const mountBaseCss = (): void => {
  mount('theme');
  mount('site');
  mount('dialog');
  mount('extra');
};

/** Loads page-specific stylesheets for as long as the component is mounted. */
export const usePageCss = (...names: SheetName[]): void => {
  useLayoutEffect(() => {
    names.forEach(mount);
    return () => names.forEach(unmount);
  }, []);
};

/** Injects a page's own extra CSS (imported with `?inline`) while it is mounted. */
export const useCss = (id: string, css: string): void => {
  useLayoutEffect(() => {
    const el = document.createElement('style');
    el.id = `css-${id}`;
    el.textContent = css;
    document.head.appendChild(el);
    return () => el.remove();
  }, []);
};
