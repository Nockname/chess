# chess

Play chess and chess variants with a friend, peer-to-peer. There is no backend:
the site is a folder of static files, and the two browsers talk to each other
directly over WebRTC.

The interface is built from [lichess](https://github.com/lichess-org/lila)'s own open-source
stylesheets, icon font, fonts, piece set and sounds (vendored in `vendor/lila` and `public/lila`),
on top of the libraries lichess itself uses: [chessground](https://github.com/lichess-org/chessground)
for the board and [chessops](https://github.com/niklasf/chessops) for the rules, with
[Stockfish](https://github.com/nmrugg/stockfish.js) compiled to WebAssembly for analysis.
This project is not affiliated with lichess and does not use its name or logo.

## What's in it

- **Play with a friend**: create a game, send the link, the first person to open it is your opponent.
  Anyone else who opens the link spectates.
- **Variants**: Standard, Chess960, Crazyhouse, King of the Hill, Three-check, Antichess, Atomic,
  Horde, Racing Kings, From Position, plus **Fog of War** and **Duck Chess**.
- **Time controls**: the lichess sliders (¼ minute to 180 minutes, 0 to 180 s increment), quick
  presets, or unlimited.
- Clocks, premoves, draw offers, takebacks, resign/abort, rematch, chat, move history, sounds.
- **Analysis board**: move tree with variations, Stockfish evaluation with multiple lines, eval bar,
  best-move arrow, PGN/FEN import and export, and a whole-game computer analysis (inaccuracies,
  mistakes, blunders, accuracy, advantage chart).

## How the peer-to-peer part works

- Each game URL is a room. Peers find each other through public Nostr relays
  ([Trystero](https://github.com/dmotz/trystero)) and then connect directly with WebRTC.
- Both players hold the whole game and validate each other's moves. Games are saved in
  `localStorage`, so a reload or a dropped connection resumes where it left off.
- Each player runs their own clock and reports their remaining time with each move.
- Only STUN is configured. Two players who are both behind strict (symmetric) NATs will not be able
  to connect without a TURN relay; add one to `rtcConfig` in `src/net/transport.ts` if you hit that.
- This is built for friends: with no server there is no referee, so a modified client could cheat
  (most obviously, peeking through the fog in Fog of War).

## Limits

- The engine is standard Stockfish, so engine analysis works for Standard, Chess960 and From
  Position. The other variants get the analysis board without evaluation.
- No accounts, ratings, matchmaking, puzzles, or correspondence games.
- Threefold repetition and the fifty-move rule end the game automatically rather than on claim.

## Development

```sh
npm install      # also copies Stockfish into public/engine and compiles the lichess CSS into src/lila
npm run dev
npm test         # rules + PGN unit tests
npm run build    # static site in dist/
node scripts/e2e.mjs --rtc   # browser test with two players (needs `npx playwright install chromium-headless-shell`)
```

Two handy query parameters for testing on one machine: `?local` uses a `BroadcastChannel` instead of
WebRTC, and `?pid=alice` overrides the browser identity so two tabs can play each other.

## Deploying

`dist/` is fully static and uses relative paths, so any free static host works.

- **Cloudflare Pages** (current host): `npm run deploy` builds and uploads `dist/` to the `chess`
  Pages project with wrangler. The custom domain `chess.nhagedorn.com` is attached to that project
  and needs a proxied DNS `CNAME` record `chess` -> `chess-d68.pages.dev`.
- **GitHub Pages**: needs a public repo or a paid plan. Enable Pages with "GitHub Actions" as the
  source, set the repo variable `DEPLOY_PAGES=true`, and point a DNS `CNAME` record for `chess` at
  `<user>.github.io`. `public/CNAME` already names the domain.

## License

AGPL-3.0-or-later (see `LICENSE`), because the vendored lichess UI code is AGPL. The source of the
deployed site is this repository. Third-party pieces keep their own licenses: see
`vendor/lila/COPYING.md` (lila and its fonts, pieces and sounds; pinned at the commit in
`vendor/lila/UPSTREAM_COMMIT`), chessground and chessops (GPL-3.0-or-later), Stockfish (GPL-3.0),
Trystero (MIT).
