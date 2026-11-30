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
  const box = await page.locator('.board-wrap > .cg-wrap').boundingBox();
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
const moves = page => page.locator('.rmoves-box .cell:not(.empty)').allTextContents();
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
  await a.waitForSelector('.copy-row input');
  const url = await a.locator('.copy-row input').inputValue();
  const b = await ctxB.newPage();
  watch(b, 'B');
  await b.goto(url.replace('pid=alice', 'pid=bob'));
  return [a, b];
};

const custom = (variant, { white = true, unlimited = false } = {}) => async page => {
  await page.click('text=Play with a friend');
  await page.selectOption('.modal .field select >> nth=0', variant);
  if (unlimited) await page.selectOption('.modal .field select >> nth=1', 'none');
  await page.click(white ? '.color-pick button[title=White]' : '.color-pick button[title=Black]');
};

// --- standard game with clocks, chat, draw offer, resign, rematch ---
{
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const [a, b] = await pair(ctx, ctx, 'local', custom('standard'));
  await a.waitForSelector('.round');
  await b.waitForSelector('.round');
  check('both players seated', (await a.locator('.ruser .you').count()) === 1 && (await b.locator('.ruser .you').count()) === 1);
  await move(a, 'e2', 'e4');
  await move(b, 'e7', 'e5', 'black');
  await move(a, 'g1', 'f3');
  await b.waitForTimeout(300);
  check('moves sync', (await moves(b)).join(' ') === 'e4 e5 Nf3', (await moves(b)).join(' '));
  check('clock running', (await b.locator('.rclock.running').count()) === 1);
  await a.fill('.chat input', 'hello there');
  await a.press('.chat input', 'Enter');
  await b.waitForTimeout(200);
  check('chat', (await b.locator('.chat-lines').textContent()).includes('hello there'));
  // premove: white premoves while black thinks
  await move(a, 'f1', 'c4');
  await move(b, 'b8', 'c6', 'black');
  await b.waitForTimeout(400);
  check('premove played', (await moves(b)).join(' ') === 'e4 e5 Nf3 Nc6 Bc4', (await moves(b)).join(' '));
  // takeback
  await b.click('button[title="Propose a takeback"]');
  await a.click('.offer.theirs .yes');
  await a.waitForTimeout(300);
  check('takeback', (await moves(a)).length === 3 && (await moves(b)).length === 3, (await moves(a)).join(' '));
  // reload keeps the game
  await b.reload();
  await b.waitForSelector('.round');
  await b.waitForTimeout(500);
  check('reload restores game', (await moves(b)).join(' ') === 'e4 e5 Nf3');
  check('reconnected', (await a.locator('.ruser .line.online').count()) === 2);
  await shot(a, 'round');
  await b.click('button[title="Offer draw"]');
  await a.click('.offer.theirs .no');
  await b.click('button[title="Resign"]');
  await b.click('.offer.theirs .yes');
  await a.waitForTimeout(300);
  check('resign', (await a.locator('.interrupt.result').textContent()).includes('1-0'));
  await a.click('text=Rematch');
  await b.click('.offer.theirs .yes');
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
  const [a, b] = await pair(ctx, ctx, 'local', custom('duck', { unlimited: true }));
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
  const [a, b] = await pair(ctx, ctx, 'local', custom('fogOfWar', { unlimited: true }));
  await b.waitForSelector('.round');
  await a.waitForTimeout(300);
  check('fog hides enemy', (await a.locator('.round-board piece.black').count()) === 0 && (await a.locator('square.fog').count()) === 32);
  await move(a, 'e2', 'e4');
  await b.waitForTimeout(300);
  check('fog hides move text', (await moves(b)).join(' ') === '?', (await moves(b)).join(' '));
  check('fog hides white from black', (await b.locator('.round-board piece.white').count()) === 0);
  await move(b, 'd7', 'd5', 'black');
  await a.waitForTimeout(300);
  check('fog reveals attacked pawn', (await a.locator('.round-board piece.black').count()) === 1);
  await shot(a, 'fog');
  await ctx.close();
}

// --- crazyhouse drop + promotion-free sanity for every variant ---
{
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const [a, b] = await pair(ctx, ctx, 'local', custom('crazyhouse', { unlimited: true }));
  await b.waitForSelector('.round');
  await move(a, 'e2', 'e4');
  await move(b, 'd7', 'd5', 'black');
  await move(a, 'e4', 'd5');
  await move(b, 'd8', 'd5', 'black');
  await a.waitForTimeout(300);
  const slot = a.locator('.pocket-bottom .pocket-slot:not(.empty)').first();
  check('pocket has pawn', (await slot.count()) === 1);
  const sb = await slot.boundingBox();
  const bb = await a.locator('.board-wrap > .cg-wrap').boundingBox();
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
  check('variation created', (await p.locator('.interrupt .mv').count()) === 1);
  await p.click('.ceval .switch span');
  await p.waitForFunction(() => /Depth 1\d/.test(document.querySelector('.engine-name small')?.textContent ?? ''), null, { timeout: 30000 }).catch(() => {});
  const depth = await p.locator('.engine-name small').textContent();
  check('engine reaches depth', /Depth \d+/.test(depth), depth);
  check('engine pv shown', (await p.locator('.pv-san').count()) > 2);
  check('best move arrow', (await p.locator('.cg-shapes g, .cg-shapes line, .cg-shapes path').count()) > 0);
  await p.fill('.copyable textarea[placeholder]', '1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0');
  await p.click('text=Import PGN');
  await p.click('text=Request a computer analysis');
  await p.waitForSelector('.review-summary', { timeout: 60000 }).catch(() => {});
  const summary = (await p.locator('.review-summary').textContent().catch(() => '')) ?? '';
  check('game review', /Blunders/.test(summary), summary.slice(0, 120));
  await p.keyboard.press('ArrowDown');
  await shot(p, 'analysis');
  await ctx.close();
}

// --- real WebRTC between two isolated browser profiles ---
if (process.argv.includes('--rtc')) {
  const ctxA = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const ctxB = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const [a, b] = await pair(ctxA, ctxB, 'rtc', async page => {
    await page.click('.pool button >> nth=4');
  });
  const ok = await b.waitForSelector('.round', { timeout: 60000 }).then(() => true, () => false);
  check('webrtc: peers connect and game starts', ok);
  if (ok) {
    await a.waitForSelector('.round');
    const white = (await a.locator('.rplayer.bottom .ruser').textContent()).includes('you') && (await a.locator('.cg-wrap.orientation-white').count()) > 0;
    const [w, bl] = white ? [a, b] : [b, a];
    await move(w, 'e2', 'e4');
    await move(bl, 'e7', 'e5', 'black');
    await w.waitForTimeout(1500);
    check('webrtc: moves sync', (await moves(w)).join(' ') === 'e4 e5' && (await moves(bl)).join(' ') === 'e4 e5', (await moves(w)).join(' '));
  }
  await ctxA.close();
  await ctxB.close();
}

check('no page errors', errors.length === 0, errors.slice(0, 5).join(' | '));
await browser.close();
await server.close();
process.exit(failures ? 1 : 0);
