import * as Y from 'yjs';
import type { Room, RoomError } from '@trystero-p2p/nostr';
import { isValidEnvironmentId } from '../data/environments.ts';
import type {
  AcousticMaterial,
  DioramaPatch,
  DroppedTokenSpec,
  PeerCursor,
  TapeParams,
} from '../types/phonorium.ts';

export type PatchMetaUpdate = Partial<
  Pick<DioramaPatch, 'title' | 'subtitle' | 'notes' | 'shellColor' | 'activeMaterial' | 'environment'>
>;

export interface JamRoomStatus {
  connected: boolean;
  relayState: 'idle' | 'connecting' | 'connected' | 'offline' | 'error';
  peerCount: number;
  error?: string;
  roomId: string;
  selfName: string;
  selfColor: string;
}

export interface JamRoomOptions {
  roomId?: string;
  initialPatch?: DioramaPatch;
  onPeersChange?: (peers: PeerCursor[]) => void;
  onToken?: (token: DroppedTokenSpec, fromPeerId: string) => void;
  onTape?: (tape: TapeParams, fromPeerId: string) => void;
  onMeta?: (meta: PatchMetaUpdate, fromPeerId: string) => void;
  onRemoteStream?: (stream: MediaStream, peerId: string) => void;
  onStatusChange?: (status: JamRoomStatus) => void;
}

interface CursorWirePayload {
  peerId: string;
  name: string;
  color: string;
  x: number;
  z: number;
  material: AcousticMaterial;
  active: boolean;
  updatedAt: number;
}

interface TokenWirePayload {
  peerId: string;
  id: string;
  material: AcousticMaterial;
  x: number;
  z: number;
  pitchHz: number;
  velocity: number;
  createdAt: number;
  foleyId?: string;
}

type BroadcastMessage =
  | { kind: 'cursor'; payload: CursorWirePayload }
  | { kind: 'token'; payload: TokenWirePayload }
  | { kind: 'yjs-update'; peerId: string; update: Uint8Array }
  | { kind: 'yjs-sync-req'; peerId: string }
  | { kind: 'yjs-sync-res'; peerId: string; state: Uint8Array }
  | { kind: 'hello'; peerId: string; name: string; color: string }
  | { kind: 'bye'; peerId: string };

const APP_ID = 'phonorium-workbench-v1';
const PEER_TTL_MS = 12_000;
const ROOM_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789';

const FRIENDLY_NAMES = [
  'Hinoki',
  'Celadon',
  'Porcelain',
  'Cedar',
  'Brass',
  'Slate',
  'Sumi',
  'Cobalt',
  'Ochre',
  'Plaster',
  'Moss',
  'Quartz',
];

const ARCHITECTURAL_SWATCHES = [
  '#b8924a',
  '#6f8a7a',
  '#b8563c',
  '#35557a',
  '#8c6a4a',
  '#5d7480',
  '#a47c5b',
  '#6e6259',
];

function generateRoomId(): string {
  const bytes = new Uint8Array(6);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let id = '';
  for (const b of bytes) {
    id += ROOM_CHARS[b % ROOM_CHARS.length];
  }
  return id;
}

function generatePeerId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().slice(0, 12);
  }
  return Math.random().toString(36).slice(2, 14);
}

function hashSeed(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash);
}

function friendlyIdentity(peerId: string): { name: string; color: string } {
  const h = hashSeed(peerId);
  const word = FRIENDLY_NAMES[h % FRIENDLY_NAMES.length];
  const num = (h % 90) + 10;
  const color = ARCHITECTURAL_SWATCHES[(h >> 4) % ARCHITECTURAL_SWATCHES.length];
  return { name: `${word} #${num}`, color };
}

function toUint8Array(data: unknown): Uint8Array | null {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return null;
}

function formatRoomError(err: RoomError): string {
  switch (err.code) {
    case 'relay-failed':
      return 'Nostr signaling relays unreachable. Local multi-tab sync remains active; corporate firewalls may block WebSocket relays.';
    case 'peer-connect-failed':
      return err.turnConfigured
        ? `Peer connection failed (${err.peerId.slice(0, 6)}). Symmetric NAT or firewall may be blocking WebRTC media.`
        : 'Direct WebRTC link blocked (likely corporate firewall or symmetric NAT). A TURN relay would be required for cross-network peers.';
    case 'room-full':
      return 'Jam room has reached its peer limit.';
    case 'handshake-failed':
      return 'WebRTC handshake failed. Check firewall/UDP settings.';
    default:
      return `P2P notice (${err.code}): ${err.message}`;
  }
}

export class JamRoom {
  private readonly roomId: string;
  private readonly selfId: string;
  private readonly selfName: string;
  private readonly selfColor: string;
  private readonly options: JamRoomOptions;

  private readonly doc = new Y.Doc();
  private readonly yTokens: Y.Map<DroppedTokenSpec>;
  private readonly yTape: Y.Map<number | boolean>;
  private readonly yMeta: Y.Map<string>;

  private readonly peers = new Map<string, PeerCursor>();
  private readonly seenTokenIds = new Set<string>();

  private room: Room | null = null;
  private channel: BroadcastChannel | null = null;
  private pruneTimer: ReturnType<typeof setInterval> | null = null;
  private activeAudioStream: MediaStream | null = null;

  private sendCursorRtc: ((payload: CursorWirePayload) => Promise<void>) | null = null;
  private sendTokenRtc: ((payload: TokenWirePayload) => Promise<void>) | null = null;
  private sendYjsRtc: ((payload: Uint8Array) => Promise<void>) | null = null;

  private joined = false;
  private relayState: JamRoomStatus['relayState'] = 'idle';
  private lastError: string | undefined;
  private lastCursorSentAt = 0;

  constructor(options: JamRoomOptions = {}) {
    this.options = options;
    this.roomId = (options.roomId?.trim() || generateRoomId()).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || generateRoomId();
    this.selfId = generatePeerId();
    const id = friendlyIdentity(this.selfId);
    this.selfName = id.name;
    this.selfColor = id.color;

    this.yTokens = this.doc.getMap<DroppedTokenSpec>('tokens');
    this.yTape = this.doc.getMap<number | boolean>('tape');
    this.yMeta = this.doc.getMap<string>('meta');

    if (options.initialPatch) {
      this.seedDocFromPatch(options.initialPatch);
    }

    this.doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === 'remote' || origin === 'seed') return;
      const copy = new Uint8Array(update);
      this.postBroadcast({ kind: 'yjs-update', peerId: this.selfId, update: copy });
      this.sendYjsRtc?.(copy).catch(() => {});
    });

    this.yTape.observe((_event, tx) => {
      if (tx.origin !== 'remote') return;
      const tape = this.readTapeFromDoc();
      if (tape) this.options.onTape?.(tape, 'remote');
    });

    this.yMeta.observe((event, tx) => {
      if (tx.origin !== 'remote') return;
      const update: PatchMetaUpdate = {};
      for (const key of event.keysChanged) {
        const val = this.yMeta.get(key);
        if (typeof val !== 'string') continue;
        if (key === 'title') update.title = val;
        else if (key === 'subtitle') update.subtitle = val;
        else if (key === 'notes') update.notes = val;
        else if (key === 'shellColor') update.shellColor = val;
        else if (key === 'activeMaterial') update.activeMaterial = val as AcousticMaterial;
        else if (key === 'environment' && isValidEnvironmentId(val)) update.environment = val;
      }
      if (Object.keys(update).length > 0) {
        this.options.onMeta?.(update, 'remote');
      }
    });

    this.yTokens.observe((event, tx) => {
      if (tx.origin !== 'remote') return;
      for (const [key, change] of event.changes.keys.entries()) {
        if (change.action !== 'add' && change.action !== 'update') continue;
        const token = this.yTokens.get(key);
        if (!token || this.seenTokenIds.has(token.id)) continue;
        this.seenTokenIds.add(token.id);
        this.options.onToken?.(token, token.peerId ?? 'remote');
      }
    });
  }

  private seedDocFromPatch(patch: DioramaPatch): void {
    this.doc.transact(() => {
      this.yMeta.set('title', patch.title);
      this.yMeta.set('subtitle', patch.subtitle);
      this.yMeta.set('notes', patch.notes);
      this.yMeta.set('shellColor', patch.shellColor);
      this.yMeta.set('activeMaterial', patch.activeMaterial);
      if (isValidEnvironmentId(patch.environment)) {
        this.yMeta.set('environment', patch.environment);
      }

      this.yTape.set('wow', patch.tape.wow);
      this.yTape.set('flutter', patch.tape.flutter);
      this.yTape.set('saturation', patch.tape.saturation);
      this.yTape.set('feedback', patch.tape.feedback);
      this.yTape.set('mix', patch.tape.mix);
      this.yTape.set('speed', patch.tape.speed);
      this.yTape.set('playing', patch.tape.playing);
      this.yTape.set('looping', patch.tape.looping);
      this.yTape.set('ambientRain', patch.tape.ambientRain);

      for (const token of patch.tokens) {
        this.seenTokenIds.add(token.id);
        this.yTokens.set(token.id, { ...token });
      }
    }, 'seed');
  }

  private readTapeFromDoc(): TapeParams | null {
    if (this.yTape.size === 0) return null;
    const wow = Number(this.yTape.get('wow') ?? 0.2);
    const flutter = Number(this.yTape.get('flutter') ?? 0.1);
    const saturation = Number(this.yTape.get('saturation') ?? 0.2);
    const feedback = Number(this.yTape.get('feedback') ?? 0.4);
    const mix = Number(this.yTape.get('mix') ?? 0.45);
    const speed = Number(this.yTape.get('speed') ?? 1.0);
    return {
      wow,
      flutter,
      saturation,
      feedback,
      mix,
      speed,
      playing: Boolean(this.yTape.get('playing') ?? true),
      looping: Boolean(this.yTape.get('looping') ?? true),
      ambientRain: Boolean(this.yTape.get('ambientRain') ?? false),
    };
  }

  private emitStatus(): void {
    this.options.onStatusChange?.(this.getStatus());
  }

  private emitPeers(): void {
    this.options.onPeersChange?.(this.getPeers());
    this.emitStatus();
  }

  private postBroadcast(msg: BroadcastMessage): void {
    try {
      this.channel?.postMessage(msg);
    } catch {
      // Channel may be closed.
    }
  }

  private upsertPeerCursor(cursor: PeerCursor): void {
    if (cursor.peerId === this.selfId) return;
    this.peers.set(cursor.peerId, cursor);
    this.emitPeers();
  }

  private handleRemoteToken(payload: TokenWirePayload, fromPeerId: string): void {
    if (!payload || typeof payload.id !== 'string' || payload.peerId === this.selfId) return;
    if (this.seenTokenIds.has(payload.id)) return;
    this.seenTokenIds.add(payload.id);

    const token: DroppedTokenSpec = {
      id: payload.id,
      material: payload.material,
      x: payload.x,
      z: payload.z,
      pitchHz: payload.pitchHz,
      velocity: payload.velocity,
      createdAt: payload.createdAt,
      peerId: payload.peerId || fromPeerId,
    };
    if (typeof payload.foleyId === 'string') {
      token.foleyId = payload.foleyId;
    }

    this.doc.transact(() => {
      this.yTokens.set(token.id, token);
    }, 'remote');
    this.options.onToken?.(token, fromPeerId);
  }

  private setupBroadcastChannel(): void {
    if (typeof BroadcastChannel !== 'function') return;
    try {
      this.channel = new BroadcastChannel(`phonorium-jam-${this.roomId}`);
      this.channel.onmessage = (ev: MessageEvent<BroadcastMessage>) => {
        const msg = ev.data;
        if (!msg || typeof msg !== 'object') return;
        switch (msg.kind) {
          case 'hello': {
            if (msg.peerId === this.selfId) return;
            this.upsertPeerCursor({
              peerId: msg.peerId,
              name: msg.name,
              color: msg.color,
              x: 0,
              z: 0,
              material: 'glass',
              active: false,
              updatedAt: Date.now(),
            });
            const state = new Uint8Array(Y.encodeStateAsUpdate(this.doc));
            this.postBroadcast({ kind: 'yjs-sync-res', peerId: this.selfId, state });
            break;
          }
          case 'bye':
            if (this.peers.delete(msg.peerId)) {
              this.emitPeers();
            }
            break;
          case 'cursor':
            this.upsertPeerCursor(msg.payload);
            break;
          case 'token':
            this.handleRemoteToken(msg.payload, msg.payload.peerId);
            break;
          case 'yjs-sync-req': {
            if (msg.peerId === this.selfId) return;
            const state = new Uint8Array(Y.encodeStateAsUpdate(this.doc));
            this.postBroadcast({ kind: 'yjs-sync-res', peerId: this.selfId, state });
            break;
          }
          case 'yjs-sync-res': {
            if (msg.peerId === this.selfId) return;
            const bytes = toUint8Array(msg.state);
            if (bytes && bytes.byteLength > 0) {
              Y.applyUpdate(this.doc, bytes, 'remote');
            }
            break;
          }
          case 'yjs-update': {
            if (msg.peerId === this.selfId) return;
            const bytes = toUint8Array(msg.update);
            if (bytes && bytes.byteLength > 0) {
              Y.applyUpdate(this.doc, bytes, 'remote');
            }
            break;
          }
        }
      };

      this.postBroadcast({
        kind: 'hello',
        peerId: this.selfId,
        name: this.selfName,
        color: this.selfColor,
      });
      this.postBroadcast({ kind: 'yjs-sync-req', peerId: this.selfId });
    } catch {
      this.channel = null;
    }
  }

  async join(): Promise<void> {
    if (this.joined) return;
    this.joined = true;
    this.lastError = undefined;
    this.relayState = 'connecting';
    this.emitStatus();

    this.setupBroadcastChannel();

    this.pruneTimer = setInterval(() => {
      const now = Date.now();
      let removed = false;
      for (const [id, peer] of this.peers.entries()) {
        if (now - peer.updatedAt > PEER_TTL_MS) {
          this.peers.delete(id);
          removed = true;
        }
      }
      if (removed) this.emitPeers();
    }, 3000);

    if (typeof window === 'undefined' || typeof RTCPeerConnection === 'undefined') {
      this.relayState = 'offline';
      this.lastError = 'WebRTC unavailable in this environment. Local tab sync active.';
      this.emitStatus();
      return;
    }

    try {
      const trystero = await import('@trystero-p2p/nostr');
      const room = trystero.joinRoom(
        {
          appId: APP_ID,
          relayConfig: { warnOnRelayFailure: false },
          use: [trystero.scale({ maxDirectPeers: 4 })],
        },
        this.roomId,
      );
      this.room = room;

      const cursorAction = room.makeAction<CursorWirePayload>('cursor');
      const tokenAction = room.makeAction<TokenWirePayload>('token');
      const yjsAction = room.makeAction<Uint8Array>('yjs');

      this.sendCursorRtc = (payload) => cursorAction.send(payload);
      this.sendTokenRtc = (payload) => tokenAction.send(payload);
      this.sendYjsRtc = (payload) => yjsAction.send(payload);

      cursorAction.onMessage((payload, context) => {
        if (!payload || typeof payload.x !== 'number') return;
        const identity = friendlyIdentity(context.peerId);
        this.upsertPeerCursor({
          peerId: context.peerId,
          name: payload.name || identity.name,
          color: payload.color || identity.color,
          x: payload.x,
          z: payload.z,
          material: payload.material,
          active: Boolean(payload.active),
          updatedAt: Date.now(),
        });
      });

      tokenAction.onMessage((payload, context) => {
        this.handleRemoteToken(payload, context.peerId);
      });

      yjsAction.onMessage((raw) => {
        const bytes = toUint8Array(raw);
        if (bytes && bytes.byteLength > 0) {
          try {
            Y.applyUpdate(this.doc, bytes, 'remote');
          } catch {
            // Ignore malformed peer CRDT update.
          }
        }
      });

      room.onPeerJoin(({ peerId }) => {
        const identity = friendlyIdentity(peerId);
        this.upsertPeerCursor({
          peerId,
          name: identity.name,
          color: identity.color,
          x: 0,
          z: 0,
          material: 'glass',
          active: false,
          updatedAt: Date.now(),
        });
        const fullState = new Uint8Array(Y.encodeStateAsUpdate(this.doc));
        yjsAction.send(fullState, { target: peerId }).catch(() => {});
        if (this.activeAudioStream) {
          room.addStream(this.activeAudioStream, { target: peerId }).catch(() => {});
        }
      });

      room.onPeerLeave(({ peerId }) => {
        if (this.peers.delete(peerId)) {
          this.emitPeers();
        }
      });

      room.onPeerStream((stream, { peerId }) => {
        this.options.onRemoteStream?.(stream, peerId);
      });

      room.onError((err) => {
        this.lastError = formatRoomError(err);
        if (err.code === 'relay-failed') {
          this.relayState = 'offline';
        } else {
          this.relayState = 'error';
        }
        this.emitStatus();
      });

      room.ready
        .then(() => {
          if (!this.joined || this.room !== room) return;
          if (this.relayState === 'connecting') {
            this.relayState = 'connected';
            this.emitStatus();
          }
        })
        .catch(() => {
          if (!this.joined || this.room !== room) return;
          this.relayState = 'offline';
          this.lastError =
            'Public Nostr signaling relays unreachable. Local tab sync (BroadcastChannel) remains active.';
          this.emitStatus();
        });
    } catch (err) {
      this.relayState = 'offline';
      this.lastError =
        err instanceof Error
          ? `Signaling unavailable (${err.message}). Local tab sync remains active.`
          : 'Signaling unavailable. Local tab sync remains active.';
      this.emitStatus();
    }
  }

  async leave(): Promise<void> {
    if (!this.joined) return;
    this.joined = false;

    if (this.pruneTimer) {
      clearInterval(this.pruneTimer);
      this.pruneTimer = null;
    }

    this.postBroadcast({ kind: 'bye', peerId: this.selfId });
    this.channel?.close();
    this.channel = null;

    this.sendCursorRtc = null;
    this.sendTokenRtc = null;
    this.sendYjsRtc = null;

    if (this.room) {
      const activeRoom = this.room;
      this.room = null;
      if (this.activeAudioStream) {
        try {
          activeRoom.removeStream(this.activeAudioStream);
        } catch {
          // Ignore cleanup errors.
        }
      }
      await activeRoom.leave().catch(() => {});
    }

    this.peers.clear();
    this.relayState = 'idle';
    this.emitPeers();
  }

  sendCursor(x: number, z: number, material: AcousticMaterial, active: boolean): void {
    if (!this.joined) return;
    const now = Date.now();
    if (now - this.lastCursorSentAt < 50 && active) return;
    this.lastCursorSentAt = now;

    const payload: CursorWirePayload = {
      peerId: this.selfId,
      name: this.selfName,
      color: this.selfColor,
      x: Math.round(x * 1000) / 1000,
      z: Math.round(z * 1000) / 1000,
      material,
      active,
      updatedAt: now,
    };

    this.postBroadcast({ kind: 'cursor', payload });
    this.sendCursorRtc?.(payload).catch(() => {});
  }

  broadcastToken(token: DroppedTokenSpec): void {
    if (!this.joined) return;
    this.seenTokenIds.add(token.id);
    const wire: TokenWirePayload = {
      peerId: this.selfId,
      id: token.id,
      material: token.material,
      x: Math.round(token.x * 1000) / 1000,
      z: Math.round(token.z * 1000) / 1000,
      pitchHz: Math.round(token.pitchHz * 100) / 100,
      velocity: Math.round(token.velocity * 1000) / 1000,
      createdAt: token.createdAt,
    };
    if (typeof token.foleyId === 'string') {
      wire.foleyId = token.foleyId;
    }

    this.doc.transact(() => {
      this.yTokens.set(token.id, { ...token, peerId: this.selfId });
    }, 'local');

    this.postBroadcast({ kind: 'token', payload: wire });
    this.sendTokenRtc?.(wire).catch(() => {});
  }

  updateTape(tape: TapeParams): void {
    if (!this.joined) return;
    this.doc.transact(() => {
      this.yTape.set('wow', tape.wow);
      this.yTape.set('flutter', tape.flutter);
      this.yTape.set('saturation', tape.saturation);
      this.yTape.set('feedback', tape.feedback);
      this.yTape.set('mix', tape.mix);
      this.yTape.set('speed', tape.speed);
      this.yTape.set('playing', tape.playing);
      this.yTape.set('looping', tape.looping);
      this.yTape.set('ambientRain', tape.ambientRain);
    }, 'local');
  }

  updateMeta(meta: PatchMetaUpdate): void {
    if (!this.joined) return;
    this.doc.transact(() => {
      if (typeof meta.title === 'string') this.yMeta.set('title', meta.title);
      if (typeof meta.subtitle === 'string') this.yMeta.set('subtitle', meta.subtitle);
      if (typeof meta.notes === 'string') this.yMeta.set('notes', meta.notes);
      if (typeof meta.shellColor === 'string') this.yMeta.set('shellColor', meta.shellColor);
      if (typeof meta.activeMaterial === 'string') this.yMeta.set('activeMaterial', meta.activeMaterial);
      if (isValidEnvironmentId(meta.environment)) this.yMeta.set('environment', meta.environment);
    }, 'local');
  }

  async shareAudioStream(stream: MediaStream | null): Promise<void> {
    if (this.room && this.activeAudioStream) {
      try {
        this.room.removeStream(this.activeAudioStream);
      } catch {
        // Ignore remove errors.
      }
    }
    this.activeAudioStream = stream;
    if (this.room && stream) {
      await this.room.addStream(stream).catch(() => {
        this.lastError = 'Unable to attach live audio stream to peer connection.';
        this.emitStatus();
      });
    }
  }

  getPeers(): PeerCursor[] {
    const now = Date.now();
    const list: PeerCursor[] = [];
    for (const [id, peer] of this.peers.entries()) {
      if (now - peer.updatedAt <= PEER_TTL_MS) {
        list.push({ ...peer });
      } else {
        this.peers.delete(id);
      }
    }
    return list;
  }

  getRoomId(): string {
    return this.roomId;
  }

  getRoomUrl(): string {
    if (typeof window === 'undefined') {
      return `/bench/?room=${encodeURIComponent(this.roomId)}`;
    }
    const url = new URL('/bench/', window.location.origin);
    url.searchParams.set('room', this.roomId);
    return url.toString();
  }

  getStatus(): JamRoomStatus {
    return {
      connected: this.joined && (this.relayState === 'connected' || this.channel !== null),
      relayState: this.relayState,
      peerCount: this.peers.size,
      error: this.lastError,
      roomId: this.roomId,
      selfName: this.selfName,
      selfColor: this.selfColor,
    };
  }

  dispose(): void {
    void this.leave();
    this.doc.destroy();
  }
}
