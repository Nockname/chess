// Move tree with variations, for the analysis board.
import { parsePgn, type ChildNode, type Node as PgnNode, type PgnNodeData } from 'chessops/pgn';
import type { Score } from './engine';
import { makePos, VARIANTS, variantInfo, type Pos, type VariantKey } from './rules/pos';

export interface TreeNode {
  id: number;
  ply: number;
  uci?: string;
  san?: string;
  pos: Pos;
  fen: string;
  parent?: TreeNode;
  children: TreeNode[];
  eval?: Score & { depth: number };
  glyph?: '?!' | '?' | '??';
}

let nextId = 1;

export const makeRoot = (variant: VariantKey, fen?: string): TreeNode | undefined => {
  const pos = makePos(variant, fen);
  if (!pos) return undefined;
  const ply = (pos.fullmoves - 1) * 2 + (pos.turn === 'black' ? 1 : 0);
  return { id: nextId++, ply, pos, fen: pos.fen(), children: [] };
};

/** Plays `uci` from `node`, reusing an existing child when there is one. */
export const addMove = (node: TreeNode, uci: string): TreeNode | undefined => {
  const pos = node.pos.clone();
  const san = pos.play(uci);
  if (san === undefined) return undefined;
  const fen = pos.fen();
  const existing = node.children.find(c => c.fen === fen && c.san === san);
  if (existing) return existing;
  const child: TreeNode = { id: nextId++, ply: node.ply + 1, uci, san, pos, fen, parent: node, children: [] };
  node.children.push(child);
  return child;
};

export const fromMoves = (variant: VariantKey, fen: string | undefined, moves: string[]): TreeNode | undefined => {
  const root = makeRoot(variant, fen);
  let node = root;
  for (const uci of moves) {
    const next = node && addMove(node, uci);
    if (!next) break;
    node = next;
  }
  return root;
};

export const mainline = (root: TreeNode): TreeNode[] => {
  const out = [root];
  for (let n = root; n.children.length; ) out.push((n = n.children[0]));
  return out;
};

export const pathTo = (node: TreeNode): TreeNode[] => {
  const out: TreeNode[] = [];
  for (let n: TreeNode | undefined = node; n; n = n.parent) out.unshift(n);
  return out;
};

export const isOnMainline = (node: TreeNode): boolean => {
  for (let n = node; n.parent; n = n.parent) if (n.parent.children[0] !== n) return false;
  return true;
};

export const deleteNode = (node: TreeNode): TreeNode | undefined => {
  const parent = node.parent;
  if (parent) parent.children = parent.children.filter(c => c !== node);
  return parent;
};

export const promote = (node: TreeNode): void => {
  for (let n = node; n.parent; n = n.parent) {
    const siblings = n.parent.children;
    if (siblings[0] !== n) {
      siblings.splice(siblings.indexOf(n), 1);
      siblings.unshift(n);
      return;
    }
  }
};

const PGN_VARIANT: Record<VariantKey, string> = {
  standard: 'Standard',
  chess960: 'Chess960',
  crazyhouse: 'Crazyhouse',
  kingOfTheHill: 'King of the Hill',
  threeCheck: 'Three-check',
  antichess: 'Antichess',
  atomic: 'Atomic',
  horde: 'Horde',
  racingKings: 'Racing Kings',
  fromPosition: 'From Position',
  fogOfWar: 'Fog of War',
  duck: 'Duck Chess',
};

const moveNumber = (node: TreeNode, force: boolean): string => {
  const n = Math.floor((node.ply + 1) / 2);
  if (node.ply % 2 === 1) return `${n}. `;
  return force ? `${n}... ` : '';
};

const pgnLine = (first: TreeNode): string => {
  let out = moveNumber(first, true) + first.san + (first.glyph ?? '');
  let cur = first;
  let afterVariation = false;
  while (cur.children.length) {
    const [main, ...alts] = cur.children;
    // After a variation the next black move needs its number again.
    out += ' ' + moveNumber(main, afterVariation) + main.san + (main.glyph ?? '');
    for (const alt of alts) out += ` (${pgnLine(alt)})`;
    afterVariation = alts.length > 0;
    cur = main;
  }
  return out;
};

export interface PgnMeta {
  white?: string;
  black?: string;
  result?: string;
  timeControl?: string;
  date?: Date;
  site?: string;
}

export const toPgn = (root: TreeNode, variant: VariantKey, meta: PgnMeta = {}): string => {
  const d = meta.date ?? new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const headers: [string, string][] = [
    ['Event', 'Casual game'],
    ['Site', meta.site ?? location.origin],
    ['Date', `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())}`],
    ['White', meta.white || '?'],
    ['Black', meta.black || '?'],
    ['Result', meta.result ?? '*'],
  ];
  if (meta.timeControl) headers.push(['TimeControl', meta.timeControl]);
  if (variant !== 'standard') headers.push(['Variant', PGN_VARIANT[variant]]);
  if (root.fen !== variantInfo(variant).fen || variant === 'chess960') {
    headers.push(['FEN', root.fen], ['SetUp', '1']);
  }
  let body = '';
  if (root.children.length) {
    const [main, ...alts] = root.children;
    body = pgnLine(main);
    if (alts.length) {
      // Variations on the very first move.
      const firstMove = moveNumber(main, true) + main.san + (main.glyph ?? '');
      body = firstMove + alts.map(a => ` (${pgnLine(a)})`).join('') + body.slice(firstMove.length);
    }
  }
  const tags = headers.map(([k, v]) => `[${k} "${v.replace(/"/g, "'")}"]`).join('\n');
  return `${tags}\n\n${(body + ' ' + (meta.result ?? '*')).trim()}\n`;
};

export interface Imported {
  variant: VariantKey;
  root: TreeNode;
  headers: Map<string, string>;
}

export const fromPgn = (pgn: string): Imported | undefined => {
  const game = parsePgn(pgn)[0];
  if (!game) return undefined;
  const name = (game.headers.get('Variant') ?? 'Standard').toLowerCase().replace(/[^a-z0-9]/g, '');
  const variant =
    (Object.keys(PGN_VARIANT) as VariantKey[]).find(k => PGN_VARIANT[k].toLowerCase().replace(/[^a-z0-9]/g, '') === name) ??
    (name === 'chess' || name === '' ? 'standard' : VARIANTS.find(v => v.key.toLowerCase() === name)?.key);
  if (!variant) return undefined;
  const fen = game.headers.get('FEN');
  const root = makeRoot(fen && variant === 'standard' ? 'fromPosition' : variant, fen);
  if (!root) return undefined;
  const walk = (from: TreeNode, pgnNode: PgnNode<PgnNodeData>) => {
    for (let child of pgnNode.children as ChildNode<PgnNodeData>[]) {
      let san = child.data.san;
      // PGN tokenisers split a duck move "Nf3@e4" into "Nf3" and a drop-like "@e4".
      const duck = child.children[0] as ChildNode<PgnNodeData> | undefined;
      if (variant === 'duck' && duck?.data.san.startsWith('@')) {
        san += duck.data.san;
        child = duck;
      }
      const uci = from.pos.sanToUci(san);
      const next = uci === undefined ? undefined : addMove(from, uci);
      if (next) walk(next, child);
    }
  };
  walk(root, game.moves);
  return { variant: root.pos.variant, root, headers: game.headers };
};
