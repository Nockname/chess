// A single game, synchronised between peers. There is no server: both players
// hold the full game, validate each other's moves, and resync by revision
// number whenever a connection (re)opens.
import type { Color } from 'chessops/types';
import { opposite } from 'chessops/util';
import { connect, type Transport } from '../net/transport';
import { chess960Fen, initialFen, replay, type Replay } from '../rules/pos';
import { loadGame, playerId, prefs, randomId, saveGame } from '../store';
import type { Clock, GameData, Msg, OfferKind, Reason } from './types';
import type { VariantKey } from '../rules/pos';

export interface NewGameOpts {
  variant: VariantKey;
  fen?: string;
  clock?: Clock;
  color: Color | 'random';
}

export const createGame = (opts: NewGameOpts): string => {
  const me = playerId();
  const color = opts.color === 'random' ? (Math.random() < 0.5 ? 'white' : 'black') : opts.color;
  const game: GameData = {
    id: randomId(8),
    variant: opts.variant,
    fen: opts.variant === 'fromPosition' && opts.fen ? opts.fen : initialFen(opts.variant),
    clock: opts.clock,
    players: { [color]: me },
    names: { [me]: prefs().name },
    creator: me,
    moves: [],
    times: opts.clock && { white: opts.clock.initial * 1000, black: opts.clock.initial * 1000 },
    status: 'created',
    rev: 0,
    createdAt: Date.now(),
    chat: [],
  };
  saveGame({ game, turnStart: Date.now() });
  return game.id;
};

export type GameEvent = 'move' | 'capture' | 'check' | 'start' | 'end' | 'chat' | 'lowTime';

/** Grace before claiming a win on the opponent's clock, to absorb network lag. */
const FLAG_GRACE = 1500;
const MORE_TIME = 15000;

export class GameCtrl {
  game: GameData | undefined;
  replay: Replay | undefined;
  readonly me = playerId();
  /** Outstanding offers, by the colour that made them. */
  offers: Partial<Record<OfferKind, Color>> = {};
  /** peer id -> player id */
  private peers = new Map<string, string>();
  private transport: Transport;
  private turnStart = Date.now();
  private timer: number;
  private lowTimeWarned = false;
  private destroyed = false;

  constructor(
    readonly id: string,
    private onChange: () => void,
    private onEvent: (e: GameEvent) => void,
    private onRematch: (id: string) => void,
  ) {
    const stored = loadGame(id);
    if (stored) {
      this.game = stored.game;
      this.turnStart = stored.turnStart;
      this.refresh();
    }
    this.transport = connect(id);
    this.transport.onJoin(peer => this.send({ t: 'hello', pid: this.me, name: prefs().name }, peer));
    this.transport.onLeave(peer => {
      this.peers.delete(peer);
      this.onChange();
    });
    this.transport.onMessage((msg, from) => {
      try {
        this.receive(msg as Msg, from);
      } catch (e) {
        console.warn('[game] bad message', e);
      }
    });
    this.timer = window.setInterval(() => this.tick(), 100);
  }

  destroy(): void {
    this.destroyed = true;
    clearInterval(this.timer);
    this.transport.close();
  }

  // --- derived state -------------------------------------------------------

  get myColor(): Color | undefined {
    const p = this.game?.players;
    return p?.white === this.me ? 'white' : p?.black === this.me ? 'black' : undefined;
  }

  get turn(): Color {
    return this.replay?.pos.turn ?? 'white';
  }

  get playing(): boolean {
    return this.game?.status === 'started' && !!this.myColor;
  }

  get clockRunning(): boolean {
    return !!this.game?.clock && this.game.status === 'started' && this.game.moves.length >= 2;
  }

  online(color: Color): boolean {
    const pid = this.game?.players[color];
    if (!pid) return false;
    if (pid === this.me) return true;
    for (const p of this.peers.values()) if (p === pid) return true;
    return false;
  }

  get connectedPeers(): number {
    return this.peers.size;
  }

  name(color: Color): string {
    const pid = this.game?.players[color];
    return (pid && this.game?.names[pid]) || 'Anonymous';
  }

  /** Milliseconds left on `color`'s clock right now. */
  remaining(color: Color): number | undefined {
    const g = this.game;
    if (!g?.times) return undefined;
    let ms = g.times[color];
    if (this.clockRunning && this.turn === color) ms -= Date.now() - this.turnStart;
    return ms;
  }

  // --- actions -------------------------------------------------------------

  move(uci: string): boolean {
    const g = this.game;
    const color = this.myColor;
    if (!g || !this.replay || g.status !== 'started' || !color || this.turn !== color) return false;
    let time: number | undefined;
    if (g.times && g.clock) {
      time = this.clockRunning ? Math.max(0, this.remaining(color)!) + g.clock.increment * 1000 : g.times[color];
    }
    if (!this.applyMove(uci, color, time)) return false;
    this.send({ t: 'move', ply: g.moves.length, uci, time });
    return true;
  }

  resign(): void {
    const color = this.myColor;
    if (!this.playing || !color) return;
    if (this.canAbort) return this.abort();
    this.finish(opposite(color), 'resign', true);
  }

  get canAbort(): boolean {
    return this.playing && this.game!.moves.length < 2;
  }

  abort(): void {
    if (this.canAbort) this.finish(undefined, 'aborted', true);
  }

  offer(kind: OfferKind): void {
    const color = this.myColor;
    const g = this.game;
    if (!g || !color) return;
    if (kind === 'rematch' ? g.status !== 'ended' : g.status !== 'started') return;
    if (kind === 'takeback' && g.moves.length === 0) return;
    if (this.offers[kind] === opposite(color)) return this.accept(kind);
    this.offers[kind] = color;
    this.send({ t: 'offer', kind, action: 'offer' });
    this.onChange();
  }

  accept(kind: OfferKind): void {
    const color = this.myColor;
    const g = this.game;
    if (!g || !color || this.offers[kind] !== opposite(color)) return;
    if (kind === 'rematch') {
      // Leaving this page closes the connection, so only move on once the
      // acceptance (which carries the new game) has actually gone out.
      const next = this.makeRematch();
      const sent = this.send({ t: 'offer', kind, action: 'accept', game: next }).then(
        () => new Promise<void>(resolve => setTimeout(resolve, 300)),
      );
      const patience = new Promise<void>(resolve => setTimeout(resolve, 2000));
      void Promise.race([sent, patience]).then(() => this.goRematch(next));
      delete this.offers[kind];
      this.onChange();
      return;
    }
    this.send({ t: 'offer', kind, action: 'accept' });
    this.applyAccepted(kind, opposite(color));
  }

  decline(kind: OfferKind): void {
    if (!this.offers[kind]) return;
    delete this.offers[kind];
    this.send({ t: 'offer', kind, action: 'decline' });
    this.onChange();
  }

  /** lichess' "give 15 seconds": adds time to the opponent's clock. */
  giveTime(): void {
    const color = this.myColor;
    if (!this.playing || !color || !this.game?.times) return;
    this.addTime(opposite(color));
    this.send({ t: 'moretime' });
  }

  private addTime(color: Color): void {
    const g = this.game;
    if (!g?.times || g.status !== 'started') return;
    g.times[color] += MORE_TIME;
    g.rev++;
    this.persist();
    this.onChange();
  }

  chat(text: string): void {
    text = text.trim().slice(0, 300);
    if (!text || !this.game) return;
    this.game.chat.push({ name: prefs().name || 'Anonymous', text, color: this.myColor });
    this.send({ t: 'chat', text });
    this.persist();
    this.onChange();
  }

  /** Call after the user changes their display name. */
  announce(): void {
    if (this.game) this.game.names[this.me] = prefs().name;
    this.send({ t: 'hello', pid: this.me, name: prefs().name });
    this.persist();
    this.onChange();
  }

  // --- internals -----------------------------------------------------------

  private send(msg: Msg, to?: string): Promise<void> {
    return this.destroyed ? Promise.resolve() : this.transport.send(msg, to);
  }

  private sendState(to?: string): void {
    if (this.game) this.send({ t: 'state', game: this.game, elapsed: Date.now() - this.turnStart }, to);
  }

  private persist(): void {
    if (this.game) saveGame({ game: this.game, turnStart: this.turnStart });
  }

  private refresh(): void {
    const g = this.game;
    this.replay = g && replay(g.variant, g.fen, g.moves);
  }

  private colorOfPeer(peer: string): Color | undefined {
    const pid = this.peers.get(peer);
    const p = this.game?.players;
    if (!pid || !p) return undefined;
    return p.white === pid ? 'white' : p.black === pid ? 'black' : undefined;
  }

  private applyMove(uci: string, color: Color, time: number | undefined): boolean {
    const g = this.game!;
    const before = this.replay!.pos;
    if (before.turn !== color) return false;
    const next = before.clone();
    if (next.play(uci) === undefined) return false;
    const pieces = before.board.occupied.size();
    g.moves.push(uci);
    if (g.times && time !== undefined) g.times[color] = time;
    g.rev++;
    this.turnStart = Date.now();
    this.offers = {};
    this.lowTimeWarned = false;
    this.refresh();
    const pos = this.replay!.pos;
    this.onEvent(pos.board.occupied.size() < pieces ? 'capture' : 'move');
    if (pos.isCheck()) this.onEvent('check');
    this.checkBoardEnd();
    this.persist();
    this.onChange();
    return true;
  }

  private checkBoardEnd(): void {
    const r = this.replay!;
    const out = r.pos.outcome();
    if (out) {
      const reason: Reason =
        out.status === 'mate' ? 'mate'
        : out.status === 'stalemate' ? 'stalemate'
        : out.status === 'insufficient' ? 'insufficient'
        : out.status === 'kingCaptured' ? 'kingCaptured'
        : 'variantEnd';
      this.finish(out.winner, reason, false);
    } else if (r.repetitions >= 3) this.finish(undefined, 'repetition', false);
    else if (r.pos.halfmoves >= 100) this.finish(undefined, 'fiftyMoves', false);
  }

  private finish(winner: Color | undefined, reason: Reason, broadcast: boolean): void {
    const g = this.game;
    if (!g || g.status === 'ended') return;
    // Freeze the clocks at their final values.
    if (g.times && this.clockRunning) g.times[this.turn] = Math.max(0, this.remaining(this.turn)!);
    g.status = 'ended';
    g.winner = winner;
    g.reason = reason;
    g.rev++;
    this.offers = {};
    if (broadcast) this.send({ t: 'end', winner, reason });
    this.onEvent('end');
    this.persist();
    this.onChange();
  }

  private applyAccepted(kind: OfferKind, proposer: Color): void {
    const g = this.game!;
    delete this.offers[kind];
    if (kind === 'draw') return this.finish(undefined, 'draw', false);
    if (kind === 'takeback') {
      // Undo back to the proposer's last move, so they get to move again.
      const n = Math.min(g.moves.length, this.turn === proposer ? 2 : 1);
      g.moves.splice(g.moves.length - n, n);
      g.rev++;
      this.turnStart = Date.now();
      this.offers = {};
      this.refresh();
      this.persist();
      this.onChange();
    }
  }

  private makeRematch(): GameData {
    const g = this.game!;
    const variant = g.variant;
    return {
      ...g,
      id: randomId(8),
      fen: variant === 'chess960' ? chess960Fen() : g.fen,
      players: { white: g.players.black, black: g.players.white },
      moves: [],
      times: g.clock && { white: g.clock.initial * 1000, black: g.clock.initial * 1000 },
      status: 'started',
      winner: undefined,
      reason: undefined,
      rev: 1,
      createdAt: Date.now(),
      chat: [],
      rematch: undefined,
    };
  }

  private goRematch(next: GameData): void {
    if (!loadGame(next.id)) saveGame({ game: next, turnStart: Date.now() });
    if (this.game) {
      this.game.rematch = next.id;
      this.persist();
    }
    this.onRematch(next.id);
  }

  private adopt(game: GameData, elapsed: number): void {
    const wasStarted = this.game?.status === 'started';
    const wasEnded = this.game?.status === 'ended';
    this.game = game;
    this.turnStart = Date.now() - Math.max(0, elapsed);
    this.offers = {};
    this.refresh();
    if (!wasStarted && game.status === 'started') this.onEvent('start');
    if (!wasEnded && game.status === 'ended') this.onEvent('end');
    this.persist();
    this.onChange();
  }

  private receive(msg: Msg, from: string): void {
    const g = this.game;
    switch (msg.t) {
      case 'hello': {
        const known = this.peers.has(from);
        this.peers.set(from, msg.pid);
        if (g) {
          if (msg.name && g.names[msg.pid] !== msg.name) g.names[msg.pid] = String(msg.name).slice(0, 30);
          // The creator hands the free seat to the first friend who shows up.
          const seated = g.players.white === msg.pid || g.players.black === msg.pid;
          if (g.creator === this.me && g.status === 'created' && !seated && msg.pid !== this.me) {
            const seat: Color = g.players.white ? 'black' : 'white';
            g.players[seat] = msg.pid;
            g.status = 'started';
            g.rev++;
            this.turnStart = Date.now();
            this.onEvent('start');
          }
          this.persist();
          this.sendState(from);
        }
        if (!known) this.send({ t: 'hello', pid: this.me, name: prefs().name }, from);
        this.onChange();
        return;
      }
      case 'state': {
        const theirs = msg.game;
        if (!theirs || theirs.id !== this.id) return;
        const pid = this.peers.get(from);
        if (!g) {
          // Nothing local yet: only the creator can tell us what the game is.
          if (pid === theirs.creator || pid === undefined) this.adopt(theirs, msg.elapsed);
          return;
        }
        const fromPlayer = pid !== undefined && (g.players.white === pid || g.players.black === pid || g.creator === pid);
        if (!fromPlayer) return;
        if (theirs.rev > g.rev || (theirs.rev === g.rev && pid === g.creator && this.me !== g.creator)) {
          const chat = g.chat.length > theirs.chat.length ? g.chat : theirs.chat;
          this.adopt({ ...theirs, chat }, msg.elapsed);
        } else if (theirs.rev < g.rev) this.sendState(from);
        return;
      }
      case 'move': {
        if (!g || !this.replay || g.status !== 'started') return;
        const color = this.colorOfPeer(from);
        if (!color || color === this.myColor) return;
        if (msg.ply === g.moves.length && g.moves[msg.ply - 1] === msg.uci) return; // duplicate
        if (msg.ply !== g.moves.length + 1 || !this.applyMove(msg.uci, color, msg.time)) this.sendState(from);
        return;
      }
      case 'end': {
        if (!g || g.status !== 'started') return;
        const color = this.colorOfPeer(from);
        if (!color) return;
        if (msg.reason === 'resign' && msg.winner === opposite(color)) this.finish(msg.winner, 'resign', false);
        else if (msg.reason === 'aborted' && g.moves.length < 2) this.finish(undefined, 'aborted', false);
        else if (msg.reason === 'outoftime' && g.clock) this.finish(msg.winner, 'outoftime', false);
        return;
      }
      case 'offer': {
        const color = this.colorOfPeer(from);
        if (!g || !color || color === this.myColor || !this.myColor) return;
        if (msg.action === 'offer') {
          if (this.offers[msg.kind] === this.myColor) return this.accept(msg.kind);
          this.offers[msg.kind] = color;
        } else if (msg.action === 'decline') {
          delete this.offers[msg.kind];
        } else if (this.offers[msg.kind] === this.myColor) {
          if (msg.kind === 'rematch') {
            if (msg.game && msg.game.id !== this.id) return this.goRematch(msg.game);
          } else this.applyAccepted(msg.kind, this.myColor);
        }
        this.onChange();
        return;
      }
      case 'moretime': {
        // Time can only be given away, never taken: it lands on the receiver's side.
        const color = this.colorOfPeer(from);
        if (color && color !== this.myColor) this.addTime(opposite(color));
        return;
      }
      case 'chat': {
        if (!g) return;
        const pid = this.peers.get(from);
        g.chat.push({
          name: (pid && g.names[pid]) || 'Anonymous',
          text: String(msg.text).slice(0, 300),
          color: this.colorOfPeer(from),
        });
        if (g.chat.length > 200) g.chat.shift();
        this.onEvent('chat');
        this.persist();
        this.onChange();
        return;
      }
    }
  }

  private tick(): void {
    const g = this.game;
    if (!g || !this.clockRunning || !this.replay) return;
    const turn = this.turn;
    const left = this.remaining(turn)!;
    const mine = turn === this.myColor;
    if (mine && !this.lowTimeWarned && g.clock && left < Math.min(10000, g.clock.initial * 125)) {
      this.lowTimeWarned = true;
      this.onEvent('lowTime');
    }
    // Each player flags themselves; the opponent only claims after a grace period.
    if (this.myColor && left <= (mine ? 0 : -FLAG_GRACE)) {
      const winner = this.replay.pos.canWin(opposite(turn)) ? opposite(turn) : undefined;
      this.finish(winner, 'outoftime', true);
    } else this.onChange();
  }
}

export const resultText = (g: GameData): string => {
  if (g.status !== 'ended') return '';
  if (g.reason === 'aborted') return 'Game aborted';
  const win = g.winner === 'white' ? 'White is victorious' : g.winner === 'black' ? 'Black is victorious' : 'Draw';
  const loser = g.winner ? (g.winner === 'white' ? 'Black' : 'White') : '';
  const why: Record<Reason, string> = {
    mate: 'Checkmate',
    resign: `${loser} resigned`,
    stalemate: 'Stalemate',
    outoftime: g.winner ? `${loser} ran out of time` : 'Time out, insufficient material',
    draw: 'Draw by mutual agreement',
    repetition: 'Threefold repetition',
    fiftyMoves: 'Fifty-move rule',
    insufficient: 'Insufficient material',
    variantEnd: 'Variant ending',
    kingCaptured: 'King captured',
    aborted: 'Game aborted',
  };
  return `${why[g.reason ?? 'draw']} • ${win}`;
};

export const scoreText = (g: GameData): string =>
  g.status !== 'ended' || g.reason === 'aborted' ? '*' : g.winner === 'white' ? '1-0' : g.winner === 'black' ? '0-1' : '½-½';
