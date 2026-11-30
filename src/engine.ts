// Stockfish (WASM, single-threaded so it runs on any static host) behind a
// small "analyse this position" interface.
export interface Score {
  /** Centipawns from White's point of view. */
  cp?: number;
  /** Mate in N, positive when White mates. */
  mate?: number;
}

export interface PvLine extends Score {
  depth: number;
  moves: string[];
}

export interface EngineInfo {
  fen: string;
  depth: number;
  nps: number;
  lines: PvLine[];
  done: boolean;
}

interface Work {
  fen: string;
  multiPv: number;
  depth: number;
  movetime?: number;
  onInfo: (info: EngineInfo) => void;
}

const ENGINE_URL = `${import.meta.env.BASE_URL}engine/stockfish-19-lite-single.js`;
export const ENGINE_NAME = 'Stockfish 19 lite';

export class Engine {
  private worker: Worker | undefined;
  private ready = false;
  private current: Work | undefined;
  private next: Work | undefined;
  private info: EngineInfo | undefined;
  private stopping = false;
  failed = false;

  private boot(): void {
    if (this.worker) return;
    try {
      this.worker = new Worker(ENGINE_URL);
    } catch {
      this.failed = true;
      return;
    }
    this.worker.onerror = () => {
      this.failed = true;
    };
    this.worker.onmessage = ev => this.line(String(ev.data));
    this.post('uci');
  }

  private post(cmd: string): void {
    this.worker?.postMessage(cmd);
  }

  /** Starts analysing; any search in flight is stopped first. */
  analyse(work: Work): void {
    this.boot();
    this.next = work;
    this.pump();
  }

  stop(): void {
    this.next = undefined;
    if (this.current && !this.stopping) {
      this.stopping = true;
      this.post('stop');
    }
  }

  destroy(): void {
    this.worker?.terminate();
    this.worker = undefined;
    this.current = this.next = undefined;
  }

  private pump(): void {
    if (!this.ready || !this.next) return;
    if (this.current) {
      if (!this.stopping) {
        this.stopping = true;
        this.post('stop');
      }
      return;
    }
    const work = (this.current = this.next);
    this.next = undefined;
    this.info = { fen: work.fen, depth: 0, nps: 0, lines: [], done: false };
    this.post(`setoption name MultiPV value ${work.multiPv}`);
    this.post(`position fen ${work.fen}`);
    this.post(work.movetime ? `go depth ${work.depth} movetime ${work.movetime}` : `go depth ${work.depth}`);
  }

  private line(text: string): void {
    if (text === 'uciok') {
      this.post('setoption name UCI_Chess960 value true');
      this.post('setoption name Hash value 64');
      this.post('isready');
    } else if (text === 'readyok') {
      this.ready = true;
      this.pump();
    } else if (text.startsWith('bestmove')) {
      const work = this.current;
      const info = this.info;
      const stopped = this.stopping;
      this.current = undefined;
      this.stopping = false;
      if (work && info && !stopped) work.onInfo({ ...info, done: true });
      this.pump();
    } else if (text.startsWith('info ') && this.current && this.info && !this.stopping) {
      const work = this.current;
      const t = text.split(' ');
      const num = (key: string) => {
        const i = t.indexOf(key);
        return i < 0 ? undefined : parseInt(t[i + 1], 10);
      };
      const pvAt = t.indexOf('pv');
      const scoreAt = t.indexOf('score');
      const depth = num('depth');
      if (pvAt < 0 || scoreAt < 0 || depth === undefined) return;
      if (t.includes('lowerbound') || t.includes('upperbound')) return;
      const sign = work.fen.split(' ')[1] === 'b' ? -1 : 1;
      const value = sign * parseInt(t[scoreAt + 2], 10);
      const line: PvLine = { depth, moves: t.slice(pvAt + 1) };
      if (t[scoreAt + 1] === 'mate') line.mate = value;
      else line.cp = value;
      const idx = (num('multipv') ?? 1) - 1;
      this.info.lines[idx] = line;
      this.info.depth = this.info.lines[0]?.depth ?? depth;
      this.info.nps = num('nps') ?? this.info.nps;
      if (idx === 0 || this.info.lines.length >= work.multiPv) {
        work.onInfo({ ...this.info, lines: this.info.lines.filter(Boolean) });
      }
    }
  }
}

/** lichess' winning-chances curve: -1 (Black wins) .. +1 (White wins). */
export const winningChances = (s: Score): number => {
  if (s.mate !== undefined) return s.mate > 0 ? 1 : -1;
  const cp = Math.max(-1000, Math.min(1000, s.cp ?? 0));
  return 2 / (1 + Math.exp(-0.00368208 * cp)) - 1;
};

export const formatScore = (s: Score): string => {
  if (s.mate !== undefined) return '#' + s.mate;
  const pawns = (s.cp ?? 0) / 100;
  return (pawns > 0 ? '+' : '') + pawns.toFixed(1);
};
