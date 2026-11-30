// Compiles the vendored lichess (lila) stylesheets in vendor/lila into src/lila/*.css.
// Mirrors what lila's own build does: generate the `$c-*: var(--c-*)` wrapper from the
// theme files, run sass on each page bundle, and point asset URLs at public/lila/.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import * as sass from 'sass';

const ui = 'vendor/lila/ui';
const themeDir = `${ui}/lib/css/theme`;

const vars = new Set();
for (const file of readdirSync(themeDir)) {
  if (!file.startsWith('_theme.')) continue;
  for (const line of readFileSync(`${themeDir}/${file}`, 'utf8').split('\n')) {
    if (!line.includes('--c-')) continue;
    const comment = line.indexOf('//');
    if (comment !== -1 && comment < line.indexOf(':')) continue;
    vars.add(line.split(':')[0].trim().replace('--', ''));
  }
}
mkdirSync(`${themeDir}/gen`, { recursive: true });
writeFileSync(`${themeDir}/gen/_wrap.scss`, [...vars].sort().map(v => `$${v}: var(--${v});`).join('\n') + '\n');

const bundles = {
  theme: 'lib/css/build/lib.theme.all.scss',
  site: 'site/css/build/site.scss',
  lobby: 'lobby/css/build/lobby.scss',
  setup: 'lobby/css/build/lobby.setup.scss',
  dialog: 'bits/css/build/bits.dialog.scss',
  challenge: 'challenge/css/build/challenge.page.scss',
  round: 'round/css/build/round.scss',
  roundZh: 'round/css/build/round.zh.scss',
  analyse: 'analyse/css/build/analyse.free.scss',
  analyseZh: 'analyse/css/build/analyse.zh.scss',
};

mkdirSync('src/lila', { recursive: true });
for (const [name, entry] of Object.entries(bundles)) {
  const { css } = sass.compile(`${ui}/${entry}`, {
    style: 'compressed',
    quietDeps: true,
    silenceDeprecations: ['import', 'global-builtin', 'color-functions', 'mixed-decls', 'slash-div', 'if-function'],
    logger: sass.Logger.silent,
  });
  // Stylesheets are injected into the document, so URLs resolve against the page.
  // The Lichess logo is not ours to use: drop it wherever the stylesheets embed it.
  const noLogo = css.replace(/url\("data:image\/svg\+xml[^"]*M38\.956\.5c[^"]*"\)/g, 'none');
  const out = noLogo.replace(/url\((["']?)\.\.\//g, 'url($1lila/').replace(/url\((["']?)\/assets\//g, 'url($1lila/');
  writeFileSync(`src/lila/${name}.css`, out);
  console.log(`src/lila/${name}.css ${(out.length / 1024).toFixed(0)} KB`);
}
