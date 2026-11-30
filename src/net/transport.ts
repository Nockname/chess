// Peer-to-peer messaging between everyone who has the same game URL open.
// Production uses WebRTC data channels (Trystero; signalling over public Nostr
// relays, so there is no server of our own). `?local` swaps in a
// BroadcastChannel so two tabs of one browser can play offline (dev + tests).
import { joinRoom } from 'trystero';

export interface Transport {
  /** Resolves once the message has been handed to the data channel. */
  send(msg: unknown, to?: string): Promise<void>;
  onMessage(cb: (msg: any, from: string) => void): void;
  onJoin(cb: (peer: string) => void): void;
  onLeave(cb: (peer: string) => void): void;
  close(): void;
}

const APP_ID = 'nhagedorn-chess-p2p-v1';

const rtcTransport = (room: string): Transport => {
  const r = joinRoom(
    {
      appId: APP_ID,
      rtcConfig: {
        iceServers: [
          { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
          { urls: 'stun:stun.cloudflare.com:3478' },
        ],
      },
    },
    room,
  );
  r.onError(e => console.warn('[p2p]', e.code, e.message));
  const action = r.makeAction<any>('m');
  return {
    send: (msg, to) =>
      action.send(msg, to ? { target: to } : undefined).catch(e => console.warn('[p2p] send failed', e)),
    onMessage: cb => void action.onMessage((data, ctx) => cb(data, ctx.peerId)),
    onJoin: cb => void r.onPeerJoin(ctx => cb(ctx.peerId)),
    onLeave: cb => void r.onPeerLeave(ctx => cb(ctx.peerId)),
    close: () => void r.leave(),
  };
};

const localTransport = (room: string): Transport => {
  const self = Math.random().toString(36).slice(2);
  const bc = new BroadcastChannel(`${APP_ID}:${room}`);
  const peers = new Set<string>();
  let onMsg: (msg: any, from: string) => void = () => {};
  let onJoin: (peer: string) => void = () => {};
  let onLeave: (peer: string) => void = () => {};
  bc.onmessage = ev => {
    const { k, from, to, msg } = ev.data;
    if (from === self || (to && to !== self)) return;
    if (k === 'join' || k === 'here') {
      if (k === 'join') bc.postMessage({ k: 'here', from: self, to: from });
      if (!peers.has(from)) {
        peers.add(from);
        onJoin(from);
      }
    } else if (k === 'leave') {
      if (peers.delete(from)) onLeave(from);
    } else if (k === 'msg') onMsg(msg, from);
  };
  const leave = () => bc.postMessage({ k: 'leave', from: self });
  window.addEventListener('pagehide', leave);
  setTimeout(() => bc.postMessage({ k: 'join', from: self }), 0);
  return {
    send: (msg, to) => {
      bc.postMessage({ k: 'msg', from: self, to, msg });
      return Promise.resolve();
    },
    onMessage: cb => void (onMsg = cb),
    onJoin: cb => void (onJoin = cb),
    onLeave: cb => void (onLeave = cb),
    close: () => {
      leave();
      window.removeEventListener('pagehide', leave);
      bc.close();
    },
  };
};

export const isLocalTransport = (): boolean => new URLSearchParams(location.search).has('local');

export const connect = (room: string): Transport => (isLocalTransport() ? localTransport(room) : rtcTransport(room));
