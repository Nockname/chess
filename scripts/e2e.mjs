// End-to-end smoke test: two players in one browser (BroadcastChannel transport),
// then optionally the real WebRTC transport across two isolated browser contexts.
//   node scripts/e2e.mjs            local transport only
//   node scripts/e2e.mjs --rtc      also test real peer-to-peer
import { chromium } from 'playwright';
import { preview } from 'vite';

const server = await preview({ preview: { port: 4179, strictPort: true }, logLevel: 'silent' });
const base = 'http://localhost:4179/';
const browser = await chromium.launch();
let failures = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${extra}`);
  if (!ok) failures++;
};
const shot = (page, name) => page.screenshot({ path: `${process.env.SHOTS ?? '/tmp'}/${name}.png` });

/** Clicks from one square to another on a board seen from `orientation`. */
const move = async (page, from, to, orientation = 'white') => {
  const box = await page.locator('.main-board .cg-wrap').boundingBox();
  const xy = sq => {
    let f = sq.charCodeAt(0) - 97;
    let r = +sq[1] - 1;
    if (orientation === 'black') {
      f = 7 - f;
      r = 7 - r;
    }
    return [box.x + (f + 0.5) * (box.width / 8), box.y + (7 - r + 0.5) * (box.height / 8)];
  };
  if (from) await page.mouse.click(...xy(from));
  await page.mouse.click(...xy(to));
  await page.waitForTimeout(300);
};
const moves = async page => (await page.locator('i5d Z7yx').allTextContents()).filter(t => t !== '…');
const errors = [];
const watch = (page, tag) => {
  page.on('pageerror', e => errors.push(`${tag}: ${e.message}`));
  page.on('console', m => m.type() === 'error' && errors.push(`${tag}: ${m.text()}`));
};

const pair = async (ctxA, ctxB, query, setup) => {
  const a = await ctxA.newPage();
  watch(a, 'A');
  await a.goto(`${base}?${query}&pid=alice`);
  await setup(a);
  await a.waitForSelector('input.copy-me__target');
  const url = await a.locator('input.copy-me__target').inputValue();
  const b = await ctxB.newPage();
  watch(b, 'B');
  await b.goto(url.replace('pid=alice', 'pid=bob'));
  return [a, b];
};

const custom = (variant, { white = true, unlimited = false } = {}) => async page => {
  await page.click('.lobby__start__button--friend');
  await page.click('.game-setup-dialog .mselect__label');
  await page.click(`.game-setup-dialog .mselect__item >> text="${variant}"`);
  if (unlimited) await page.click('.time-control-tabs .tabs-horiz button >> text=Unlimited');
  await page.click(white ? 'label[for=color-white]' : 'label[for=color-black]');
  await page.click('.footer .lobby__start__button');
};

// --- standard game with clocks, chat, draw offer, resign, rematch ---
{
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const [a, b] = await pair(ctx, ctx, 'local', custom('Standard'));
  await a.waitForSelector('.round');
  await b.waitForSelector('.round');
  check('both players seated', (await a.locator('.ruser.online').count()) === 2 && (await b.locator('.ruser.online').count()) === 2);
  await move(a, 'e2', 'e4');
  await move(b, 'e7', 'e5', 'black');
  await move(a, 'g1', 'f3');
  await b.waitForTimeout(300);
  check('moves sync', (await moves(b)).join(' ') === 'e4 e5 Nf3', (await moves(b)).join(' '));
  check('clock running', (await b.locator('.rclock.running').count()) === 1);
  await a.fill('input.mchat__say', 'hello there');
  await a.press('input.mchat__say', 'Enter');
  await b.waitForTimeout(200);
  check('chat', (await b.locator('.mchat__messages').textContent()).includes('hello there'));
  // premove: white premoves while black thinks
  await move(a, 'f1', 'c4');
  await move(b, 'b8', 'c6', 'black');
  await b.waitForTimeout(400);
  check('premove played', (await moves(b)).join(' ') === 'e4 e5 Nf3 Nc6 Bc4', (await moves(b)).join(' '));
  // takeback
  await b.click('button.fbt.takeback-yes');
  await a.click('.rcontrols .question a.yes');
  await a.waitForTimeout(300);
  check('takeback', (await moves(a)).length === 3 && (await moves(b)).length === 3, (await moves(a)).join(' '));
  // reload keeps the game
  await b.reload();
  await b.waitForSelector('.round');
  await b.waitForTimeout(500);
  check('reload restores game', (await moves(b)).join(' ') === 'e4 e5 Nf3');
  check('reconnected', (await a.locator('.ruser.online').count()) === 2);
  // give 15 seconds
  const clockMs = async page => {
    const [m, sec] = (await page.locator('.rclock-top .time').textContent()).split(':');
    return (+m * 60 + parseFloat(sec)) * 1000;
  };
  const before = await clockMs(a);
  await a.click('.rclock-top .moretime');
  await b.waitForTimeout(300);
  check('give 15 seconds', (await clockMs(a)) - before > 12000, `${before} -> ${await clockMs(a)}`);
  await shot(a, 'round');
  await b.click('button.fbt.draw-yes');
  await a.click('.rcontrols .question a.no');
  await b.click('button.fbt.resign');
  await b.click('.act-confirm .fbt.yes');
  await a.waitForTimeout(300);
  check('resign', (await a.locator('.result-wrap .result').textContent()).includes('1-0'));
  await a.click('button.fbt.rematch');
  await b.click('button.fbt.rematch.glowing');
  await a.waitForTimeout(600);
  check('rematch swaps colours', new URL(a.url()).hash === new URL(b.url()).hash && (await moves(a)).length === 0);
  await move(b, 'd2', 'd4');
  await a.waitForTimeout(300);
  check('rematch playable', (await moves(a)).join(' ') === 'd4', (await moves(a)).join(' '));
  await ctx.close();
}

// --- duck chess ---
{
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const [a, b] = await pair(ctx, ctx, 'local', custom('Duck Chess', { unlimited: true }));
  await b.waitForSelector('.round');
  await move(a, 'e2', 'e4');
  check('duck prompt', (await a.locator('.duck-hint').count()) === 1);
  await move(a, null, 'e5');
  await b.waitForTimeout(300);
  check('duck move syncs', (await moves(b)).join(' ') === 'e4@e5', (await moves(b)).join(' '));
  check('duck drawn', (await b.locator('piece.duck').count()) === 1);
  await move(b, 'g8', 'f6', 'black');
  await move(b, null, 'd3', 'black');
  await a.waitForTimeout(300);
  check('duck reply', (await moves(a)).join(' ') === 'e4@e5 Nf6@d3', (await moves(a)).join(' '));
  await shot(a, 'duck');
  await ctx.close();
}

// --- fog of war ---
{
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const [a, b] = await pair(ctx, ctx, 'local', custom('Fog of War', { unlimited: true }));
  await b.waitForSelector('.round');
  await a.waitForTimeout(300);
  check('fog hides enemy', (await a.locator('.main-board piece.black').count()) === 0 && (await a.locator('square.fog').count()) === 32);
  await move(a, 'e2', 'e4');
  await b.waitForTimeout(300);
  check('fog hides move text', (await moves(b)).join(' ') === '?', (await moves(b)).join(' '));
  check('fog hides white from black', (await b.locator('.main-board piece.white').count()) === 0);
  await move(b, 'd7', 'd5', 'black');
  await a.waitForTimeout(300);
  check('fog reveals attacked pawn', (await a.locator('.main-board piece.black').count()) === 1);
  await shot(a, 'fog');
  await ctx.close();
}

// --- crazyhouse drop + promotion-free sanity for every variant ---
{
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const [a, b] = await pair(ctx, ctx, 'local', custom('Crazyhouse', { unlimited: true }));
  await b.waitForSelector('.round');
  await move(a, 'e2', 'e4');
  await move(b, 'd7', 'd5', 'black');
  await move(a, 'e4', 'd5');
  await move(b, 'd8', 'd5', 'black');
  await a.waitForTimeout(300);
  const slot = a.locator('.pocket-bottom piece:not([data-nb="0"])').first();
  check('pocket has pawn', (await slot.count()) === 1);
  const sb = await slot.boundingBox();
  const bb = await a.locator('.main-board .cg-wrap').boundingBox();
  await a.mouse.move(sb.x + sb.width / 2, sb.y + sb.height / 2);
  await a.mouse.down();
  await a.mouse.move(bb.x + bb.width * (4.5 / 8), bb.y + bb.height * (2.5 / 8), { steps: 8 });
  await a.mouse.up();
  await b.waitForTimeout(400);
  check('crazyhouse drop', (await moves(b)).join(' ') === 'e4 d5 exd5 Qxd5 @e6', (await moves(b)).join(' '));
  await shot(a, 'crazyhouse');
  await ctx.close();
}

// --- analysis + engine ---
{
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const p = await ctx.newPage();
  watch(p, 'analysis');
  await p.goto(`${base}#/analysis`);
  await move(p, 'e2', 'e4');
  await move(p, 'e7', 'e5');
  await p.keyboard.press('ArrowLeft');
  await move(p, 'c7', 'c5');
  check('variation created', (await p.locator('.tview2 lines move').count()) === 1);
  await p.click('.ceval .cmn-toggle label');
  await p.waitForFunction(() => /Depth 1\d/.test(document.querySelector('.ceval .engine .info')?.textContent ?? ''), null, { timeout: 30000 }).catch(() => {});
  const depth = await p.locator('.ceval .engine .info').textContent();
  check('engine reaches depth', /Depth \d+/.test(depth), depth);
  check('engine pv shown', (await p.locator('.pv_box .pv .pv-san').count()) > 2);
  check('best move arrow', (await p.locator('.cg-shapes g, .cg-shapes line, .cg-shapes path').count()) > 0);
  await p.fill('.copyables .pgn textarea', '1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0');
  await p.press('.copyables .pgn textarea', 'Enter');
  await p.click('.future-game-analysis button');
  await p.waitForSelector('.advice-summary', { timeout: 60000 }).catch(() => {});
  const summary = (await p.locator('.advice-summary').textContent().catch(() => '')) ?? '';
  check('game review', /blunder/i.test(summary), summary.slice(0, 120));
  await p.keyboard.press('ArrowDown');
  await shot(p, 'analysis');
  await ctx.close();
}

// --- lobby tiles start the variant picked above them ---
{
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const [a, b] = await pair(ctx, ctx, 'local', async page => {
    await page.click('.lobby-variant .mselect__label');
    await page.click('.lobby-variant .mselect__item >> text="Duck Chess"');
    await page.click('.lpool >> nth=4');
  });
  await b.waitForSelector('.round');
  const white = (await a.locator('.cg-wrap.orientation-white').count()) > 0 ? a : b;
  await move(white, 'e2', 'e4');
  check('quick tile uses chosen variant', (await white.locator('.duck-hint').count()) === 1);
  await ctx.close();
}

// --- real WebRTC between two isolated browser profiles ---
if (process.argv.includes('--rtc')) {
  const ctxA = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const ctxB = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const [a, b] = await pair(ctxA, ctxB, 'rtc', async page => {
    await page.click('.lpool >> nth=4');
  });
  const ok = await b.waitForSelector('.round', { timeout: 60000 }).then(() => true, () => false);
  check('webrtc: peers connect and game starts', ok);
  if (ok) {
    await a.waitForSelector('.round');
    const white = (await a.locator('.cg-wrap.orientation-white').count()) > 0;
    const [w, bl] = white ? [a, b] : [b, a];
    await move(w, 'e2', 'e4');
    await move(bl, 'e7', 'e5', 'black');
    await w.waitForTimeout(1500);
    check('webrtc: moves sync', (await moves(w)).join(' ') === 'e4 e5' && (await moves(bl)).join(' ') === 'e4 e5', (await moves(w)).join(' '));
    // rematch over the real connection: the accept must arrive before the acceptor leaves the room
    await w.click('button.fbt.resign');
    await w.click('.act-confirm .fbt.yes');
    await bl.waitForSelector('button.fbt.rematch');
    const oldHash = new URL(w.url()).hash;
    await bl.click('button.fbt.rematch');
    await w.click('button.fbt.rematch.glowing');
    await w.waitForFunction(old => location.hash !== old, oldHash, { timeout: 20000 }).catch(() => {});
    await bl.waitForFunction(old => location.hash !== old, oldHash, { timeout: 20000 }).catch(() => {});
    const hashes = [new URL(w.url()).hash, new URL(bl.url()).hash];
    check('webrtc: rematch moves both players', hashes[0] !== oldHash && hashes[0] === hashes[1], hashes.join(' '));
    const [w2, b2] = (await bl.locator('.cg-wrap.orientation-white').count()) > 0 ? [bl, w] : [w, bl];
    await b2.waitForFunction(() => document.querySelectorAll('.ruser.online').length === 2, null, { timeout: 60000 }).catch(() => {});
    await move(w2, 'd2', 'd4');
    await b2.waitForTimeout(2000);
    check('webrtc: rematch playable', (await moves(b2)).join(' ') === 'd4', (await moves(b2)).join(' '));
  }
  await ctxA.close();
  await ctxB.close();
}

check('no page errors', errors.length === 0, errors.slice(0, 5).join(' | '));
await browser.close();
await server.close();
process.exit(failures ? 1 : 0);
