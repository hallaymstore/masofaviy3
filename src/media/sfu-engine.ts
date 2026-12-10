import { StagePolicy, voiceGate } from './stage-policy.js';
import crypto from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import type * as mediasoup from 'mediasoup';
import type { WebSocket } from 'ws';
import { config } from '../config.js';
import { query } from '../db/pool.js';
import { resourceEngine } from '../monitoring/resource-engine.js';
import { getStorageQuotaStatus } from '../storage/file-store.js';

export type MediaProfile = 'ultra_lite' | 'low' | 'standard' | 'high' | 'hd';

export const MEDIA_PROFILES: Record<MediaProfile, { label: string; maxBitrateBps: number; spatialLayer: number; temporalLayer: number; audioOnly: boolean }> = {
  ultra_lite: { label: 'Ultra Lite (Faqat audio · 20 Kbit/s)', maxBitrateBps: 32_000, spatialLayer: 0, temporalLayer: 0, audioOnly: true },
  low: { label: 'Low (144p–240p · 180 Kbit/s)', maxBitrateBps: 220_000, spatialLayer: 0, temporalLayer: 1, audioOnly: false },
  standard: { label: 'Standard (360p · 380 Kbit/s)', maxBitrateBps: 450_000, spatialLayer: 1, temporalLayer: 1, audioOnly: false },
  high: { label: 'High (480p · 650 Kbit/s)', maxBitrateBps: 800_000, spatialLayer: 1, temporalLayer: 2, audioOnly: false },
  hd: { label: 'HD (720p · 1.2 Mbit/s)', maxBitrateBps: 1_500_000, spatialLayer: 2, temporalLayer: 2, audioOnly: false }
};

const MEDIA_CODECS: mediasoup.types.RtpCodecCapability[] = [
  {
    kind: 'audio',
    mimeType: 'audio/opus',
    clockRate: 48000,
    channels: 2,
    preferredPayloadType: 111,
    parameters: { useinbandfec: 1, usedtx: 0, maxaveragebitrate: 32000, minptime: 20 }
  },
  {
    kind: 'video',
    mimeType: 'video/VP8',
    clockRate: 90000,
    preferredPayloadType: 96,
    parameters: {}
  },
  {
    kind: 'video',
    mimeType: 'video/H264',
    clockRate: 90000,
    preferredPayloadType: 102,
    parameters: { 'packetization-mode': 1, 'profile-level-id': '42e01f', 'level-asymmetry-allowed': 1 }
  }
];

interface WorkerSlot {
  index: number;
  port: number;
  worker: mediasoup.types.Worker;
  webRtcServer: mediasoup.types.WebRtcServer;
  alive: boolean;
  roomCount: number;
}

export interface PeerState {
  peerId: string;
  userId: number;
  fullName: string;
  avatarUrl: string;
  role: string;
  isHost: boolean;
  roomId: string;
  ws: WebSocket;
  profile: MediaProfile;
  micPermitted: boolean;
  cameraPermitted: boolean;
  handRaised: boolean;
  rtpCapabilities?: mediasoup.types.RtpCapabilities;
  sendTransport?: mediasoup.types.WebRtcTransport;
  recvTransport?: mediasoup.types.WebRtcTransport;
  producers: Map<string, mediasoup.types.Producer>;
  consumers: Map<string, mediasoup.types.Consumer>;
}

export interface RoomState {
  roomId: string;
  workerSlot: WorkerSlot;
  router: mediasoup.types.Router;
  activeSpeakerObserver: mediasoup.types.ActiveSpeakerObserver;
  audioLevelObserver: mediasoup.types.AudioLevelObserver;
  activeAudioProducers: Map<string, number>;
  activeAudioVolumes: Map<string, number>;
  stage: StagePolicy;
  stageTimer?: NodeJS.Timeout;
  dominantSpeakerPeerId: string;
  hostSpeakingUntil?: number;
  peers: Map<string, PeerState>;
  latestSnapshot?: { data: Buffer; mime: string; updatedAt: string; isFallback?: boolean };
  recording?: {
    recordingId: string;
    fileId: string;
    absPath: string;
    relPath: string;
    proc?: ChildProcess;
    transports: mediasoup.types.PlainTransport[];
    consumers: mediasoup.types.Consumer[];
    startedAt: number;
  };
  createdAt: number;
}

class SfuEngine {
  private mediasoupMod: typeof import('mediasoup') | null = null;
  private workers: WorkerSlot[] = [];
  private rooms = new Map<string, RoomState>();
  private roomLocks = new Map<string, Promise<RoomState>>();
  private initialized = false;
  private rebalanceTimer: NodeJS.Timeout | null = null;
  private activeFfmpegCount = 0;

  public async init(): Promise<void> {
    if (!config.sfuEnabled || this.initialized) return;
    try {
      this.mediasoupMod = await import('mediasoup');
      const count = config.sfuWorkers;
      for (let i = 0; i < count; i++) {
        this.workers.push(await this.spawnWorker(i));
      }
      this.initialized = true;
      this.rebalanceTimer = setInterval(() => {
        void this.applyAdaptiveBitrates();
      }, 600);
      this.rebalanceTimer.unref();
    } catch (err) {
      console.warn('[sfu] mediasoup unavailable in this environment, SFU disabled:', (err as Error).message);
      this.workers = [];
      this.initialized = false;
    }
  }

  public async shutdown(): Promise<void> {
    if (this.rebalanceTimer) clearInterval(this.rebalanceTimer);
    for (const roomId of [...this.rooms.keys()]) {
      await this.closeRoom(roomId, 'server_shutdown');
    }
    for (const w of this.workers) {
      try {
        w.worker.close();
      } catch {
        // ignore
      }
    }
    this.workers = [];
    this.initialized = false;
  }

  private async spawnWorker(index: number): Promise<WorkerSlot> {
    if (!this.mediasoupMod) throw new Error('mediasoup module not loaded');
    const port = config.sfuRtcMinPort + index;
    const worker = await this.mediasoupMod.createWorker({
      logLevel: 'warn',
      logTags: ['ice', 'dtls', 'rtp', 'srtp', 'rtcp']
    });
    const listenInfos: mediasoup.types.TransportListenInfo[] = [
      {
        protocol: 'udp',
        ip: config.sfuRtcListenIp,
        announcedAddress: config.sfuAnnouncedIp || undefined,
        port
      }
    ];
    if (config.sfuEnableTcp) {
      listenInfos.push({
        protocol: 'tcp',
        ip: config.sfuRtcListenIp,
        announcedAddress: config.sfuAnnouncedIp || undefined,
        port
      });
    }
    const webRtcServer = await worker.createWebRtcServer({ listenInfos });
    const slot: WorkerSlot = { index, port, worker, webRtcServer, alive: true, roomCount: 0 };

    worker.on('died', () => {
      slot.alive = false;
      console.error(`[sfu] worker ${index} died — recovering`);
      for (const [rid, room] of this.rooms.entries()) {
        if (room.workerSlot === slot) {
          void this.closeRoom(rid, 'worker_restart');
        }
      }
      setTimeout(async () => {
        try {
          const fresh = await this.spawnWorker(index);
          const pos = this.workers.indexOf(slot);
          if (pos >= 0) this.workers[pos] = fresh;
          else this.workers.push(fresh);
          console.log(`[sfu] worker ${index} recovered on port ${port}`);
        } catch (err) {
          console.error(`[sfu] worker ${index} respawn failed:`, err);
        }
      }, 1000);
    });

    return slot;
  }

  private pickWorker(): WorkerSlot {
    const alive = this.workers.filter((w) => w.alive);
    if (!alive.length) throw new Error('SFU worker mavjud emas');
    return alive.sort((a, b) => a.roomCount - b.roomCount)[0];
  }

  public getStats() {
    let transports = 0;
    let producers = 0;
    let consumers = 0;
    for (const r of this.rooms.values()) {
      for (const p of r.peers.values()) {
        if (p.sendTransport) transports++;
        if (p.recvTransport) transports++;
        producers += p.producers.size;
        consumers += p.consumers.size;
      }
    }
    return {
      workers: this.workers.filter((w) => w.alive).length,
      routers: this.rooms.size,
      transports,
      producers,
      consumers,
      avgPacketLossPct: 0,
      avgRttMs: 0,
      turnAllocationsEstimate: 0
    };
  }

  public async getOrCreateRoom(roomId: string): Promise<RoomState> {
    const existing = this.rooms.get(roomId);
    if (existing) return existing;
    const inflight = this.roomLocks.get(roomId);
    if (inflight) return inflight;

    const p = this.createRoomLocked(roomId).finally(() => {
      this.roomLocks.delete(roomId);
    });
    this.roomLocks.set(roomId, p);
    return p;
  }

  private async createRoomLocked(roomId: string): Promise<RoomState> {
    const existing = this.rooms.get(roomId);
    if (existing) return existing;

    if (!resourceEngine.getSnapshot().admissionAllowed) {
      throw new Error('Server resursi band — yangi jonli xona vaqtincha cheklangan');
    }
    if (this.rooms.size >= config.sfuMaxActiveRooms) {
      throw new Error('Maksimal parallel xonalar limitiga yetildi');
    }

    const slot = this.pickWorker();
    const router = await slot.worker.createRouter({ mediaCodecs: MEDIA_CODECS });
    const activeSpeakerObserver = await router.createActiveSpeakerObserver({ interval: 400 });
    const audioLevelObserver = await router.createAudioLevelObserver({
      maxEntries: 3,
      threshold: voiceGate.sfuThreshold,
      interval: 100
    });
    const room: RoomState = {
      roomId,
      workerSlot: slot,
      router,
      activeSpeakerObserver,
      audioLevelObserver,
      activeAudioProducers: new Map(),
      activeAudioVolumes: new Map(),
      stage: new StagePolicy(),
      dominantSpeakerPeerId: '',
      peers: new Map(),
      createdAt: Date.now()
    };

    const publishFocus = (previous: string) => {
      if (previous !== room.stage.peerId) {
        this.broadcastRoom(room, { type: 'stageFocus', peerId: room.stage.peerId });
      }
    };
    room.stageTimer = setInterval(() => {
      const previous = room.stage.peerId;
      room.stage.expire(Date.now());
      publishFocus(previous);
    }, 200).unref();

    audioLevelObserver.on('volumes', (volumes) => {
      const now = Date.now();
      for (const item of volumes) {
        const pid = item.producer.id;
        let isHostOwner = false;
        let speakerPeerId = '';
        for (const p of room.peers.values()) {
          if (p.producers.has(pid)) {
            isHostOwner = p.isHost;
            speakerPeerId = p.peerId;
            break;
          }
        }
        if (speakerPeerId && speakerPeerId === room.dominantSpeakerPeerId) {
          const previous = room.stage.peerId;
          room.stage.sample(speakerPeerId, now);
          publishFocus(previous);
        }
        if (isHostOwner) {
          room.hostSpeakingUntil = now + 850;
        }
        const wasIdle = !room.activeAudioProducers.has(pid);
        room.activeAudioProducers.set(pid, now);
        room.activeAudioVolumes.set(pid, item.volume);
        if (wasIdle) {
          const allowUnpause = isHostOwner || !room.hostSpeakingUntil || now >= room.hostSpeakingUntil || item.volume > -28;
          if (allowUnpause) {
            void this.resumeProducerAudioConsumers(room, pid);
          }
        }
      }
    });

    activeSpeakerObserver.on('dominantspeaker', (dominant) => {
      const producerId = dominant.producer.id;
      let speakerPeerId = '';
      for (const p of room.peers.values()) {
        if (p.producers.has(producerId)) {
          speakerPeerId = p.peerId;
          break;
        }
      }
      if (speakerPeerId) {
        room.dominantSpeakerPeerId = speakerPeerId;

        this.broadcastRoom(room, { type: 'activeSpeaker', peerId: speakerPeerId, producerId });
      }
    });

    slot.roomCount++;
    this.rooms.set(roomId, room);
    return room;
  }

  public getRoom(roomId: string): RoomState | undefined {
    return this.rooms.get(roomId);
  }

  public async closeRoom(roomId: string, reason = 'ended'): Promise<void> {
    const room = this.rooms.get(roomId);
    if (!room) return;
    clearInterval(room.stageTimer);
    if (room.recording) {
      await this.stopRecording(roomId).catch(() => {});
    }
    for (const peer of room.peers.values()) {
      this.send(peer.ws, { type: 'roomClosed', reason });
      this.cleanupPeerObjects(peer);
    }
    room.peers.clear();
    try {
      room.router.close();
    } catch {
      // ignore
    }
    room.workerSlot.roomCount = Math.max(0, room.workerSlot.roomCount - 1);
    this.rooms.delete(roomId);
  }

  public send(ws: WebSocket, payload: unknown): void {
    if (ws.readyState === 1) {
      ws.send(JSON.stringify(payload));
    }
  }

  public broadcastRoom(room: RoomState, payload: unknown, exceptPeerId?: string): void {
    const raw = JSON.stringify(payload);
    for (const p of room.peers.values()) {
      if (p.peerId === exceptPeerId) continue;
      if (p.ws.readyState === 1) p.ws.send(raw);
    }
  }

  private cleanupPeerObjects(peer: PeerState): void {
    for (const c of peer.consumers.values()) {
      try {
        c.close();
      } catch {}
    }
    for (const pr of peer.producers.values()) {
      try {
        pr.close();
      } catch {}
    }
    try {
      peer.sendTransport?.close();
    } catch {}
    try {
      peer.recvTransport?.close();
    } catch {}
    peer.consumers.clear();
    peer.producers.clear();
  }

  public removePeer(roomId: string, peerId: string): void {
    const room = this.rooms.get(roomId);
    if (!room) return;
    const peer = room.peers.get(peerId);
    if (!peer) return;

    if (room.dominantSpeakerPeerId === peerId || room.stage.peerId === peerId) {
      room.stage.sample('', Date.now());
      this.broadcastRoom(room, { type: 'stageFocus', peerId: '' });
    }
    this.cleanupPeerObjects(peer);
    room.peers.delete(peerId);
    this.broadcastRoom(room, { type: 'peerLeft', peerId, participants: this.serializeParticipants(room) });

    if (room.peers.size === 0) {
      setTimeout(() => {
        const current = this.rooms.get(roomId);
        if (current && current.peers.size === 0) {
          void this.closeRoom(roomId, 'empty');
        }
      }, 20_000).unref();
    }
  }

  public serializeParticipants(room: RoomState) {
    const now = Date.now();
    return [...room.peers.values()].map((p) => {
      const prods = [...p.producers.values()].filter((pr) => !pr.closed);
      const micProd = prods.find((pr) => pr.kind === 'audio' && pr.appData?.mediaTag === 'mic');
      const camProd = prods.find((pr) => pr.kind === 'video' && pr.appData?.mediaTag === 'camera');
      const lastSpoke = micProd ? room.activeAudioProducers.get(micProd.id) || 0 : 0;
      return {
        peerId: p.peerId,
        userId: p.userId,
        fullName: p.fullName,
        avatarUrl: p.avatarUrl,
        role: p.role,
        isHost: p.isHost,
        micPermitted: p.micPermitted,
        cameraPermitted: p.cameraPermitted,
        micOn: Boolean(micProd && !micProd.paused),
        camOn: Boolean(camProd && !camProd.paused),
        speaking: Boolean(lastSpoke && now - lastSpoke < 1800),
        handRaised: p.handRaised,
        profile: p.profile
      };
    });
  }

  public listRoomProducers(room: RoomState, excludePeerId?: string) {
    const list: Array<{ producerId: string; peerId: string; userId: number; ownerIsHost: boolean; fullName: string; kind: string; mediaTag: string }> = [];
    for (const p of room.peers.values()) {
      if (p.peerId === excludePeerId) continue;
      for (const prod of p.producers.values()) {
        if (prod.closed) continue;
        list.push({
          producerId: prod.id,
          ownerIsHost: p.isHost,
          peerId: p.peerId,
          userId: p.userId,
          fullName: p.fullName,
          kind: prod.kind,
          mediaTag: String(prod.appData?.mediaTag || prod.kind)
        });
      }
    }
    return list;
  }

  public async createWebRtcTransport(room: RoomState, peer: PeerState, direction: 'send' | 'recv') {
    if (direction === 'send' && !peer.isHost && !peer.micPermitted && !peer.cameraPermitted) {
      throw new Error('Talaba ruxsatsiz send transport ocha olmaydi');
    }

    const snap = resourceEngine.getSnapshot();
    const effectiveProfile = snap.pressure === 'critical' ? 'ultra_lite' : peer.profile;
    const profCfg = MEDIA_PROFILES[effectiveProfile];

    const transport = await room.router.createWebRtcTransport({
      webRtcServer: room.workerSlot.webRtcServer,
      enableUdp: true,
      enableTcp: config.sfuEnableTcp,
      preferUdp: true,
      initialAvailableOutgoingBitrate: profCfg.maxBitrateBps,
      appData: { peerId: peer.peerId, direction }
    });

    await transport.setMaxIncomingBitrate(peer.isHost ? 2_500_000 : 800_000);
    if (direction === 'recv') {
      await transport.setMaxOutgoingBitrate(profCfg.maxBitrateBps);
      peer.recvTransport = transport;
    } else {
      peer.sendTransport = transport;
    }

    return {
      id: transport.id,
      iceParameters: transport.iceParameters,
      iceCandidates: transport.iceCandidates,
      dtlsParameters: transport.dtlsParameters
    };
  }

  public async consumeProducer(
    room: RoomState,
    consumerPeer: PeerState,
    producerId: string
  ): Promise<Record<string, unknown> | null> {
    if (!consumerPeer.recvTransport || !consumerPeer.rtpCapabilities) return null;

    let ownerPeer: PeerState | undefined;
    let targetProducer: mediasoup.types.Producer | undefined;
    for (const p of room.peers.values()) {
      const pr = p.producers.get(producerId);
      if (pr) {
        ownerPeer = p;
        targetProducer = pr;
        break;
      }
    }
    if (!targetProducer || !ownerPeer) return null;

    // Never subscribe a peer to their own audio OR video (prevents duplicate self-camera/echo across tabs/reconnects)
    if (ownerPeer.peerId === consumerPeer.peerId || ownerPeer.userId === consumerPeer.userId) {
      return null;
    }

    // Reserve separate slots for the teacher and screen. Camera subscriptions
    // follow the visible roster, with a smaller budget for large groups.
    const mediaTag = String(targetProducer.appData?.mediaTag || targetProducer.kind);
    const snap = resourceEngine.getSnapshot();
    if (targetProducer.kind === 'video') {
      if (consumerPeer.profile === 'ultra_lite') return null;
      if (!ownerPeer.isHost && mediaTag !== 'screen') {
        const count = [...consumerPeer.consumers.values()].filter(c =>
          !c.closed && c.kind === 'video' && !c.appData.ownerIsHost && c.appData.mediaTag !== 'screen').length;
        if (snap.pauseNonEssentialConsumers || count >= (room.peers.size >= 15 ? 3 : 8)) return null;
      }
    }

    if (!room.router.canConsume({ producerId, rtpCapabilities: consumerPeer.rtpCapabilities })) {
      return null;
    }

    const consumer = await consumerPeer.recvTransport.consume({
      producerId,
      rtpCapabilities: consumerPeer.rtpCapabilities,
      paused: true,
      appData: { mediaTag, ownerPeerId: ownerPeer.peerId, ownerIsHost: ownerPeer.isHost }
    });

    const prof = MEDIA_PROFILES[consumerPeer.profile];
    if (consumer.kind === 'video' && consumer.type === 'simulcast') {
      await consumer.setPreferredLayers({
        spatialLayer: prof.spatialLayer,
        temporalLayer: prof.temporalLayer
      }).catch(() => {});
    }

    consumerPeer.consumers.set(consumer.id, consumer);
    consumer.on('transportclose', () => {
      consumerPeer.consumers.delete(consumer.id);
    });
    consumer.on('producerclose', () => {
      consumerPeer.consumers.delete(consumer.id);
      this.send(consumerPeer.ws, { type: 'consumerClosed', consumerId: consumer.id, producerId });
    });

    return {
      consumerId: consumer.id,
      producerId,
      peerId: ownerPeer.peerId,
      userId: ownerPeer.userId,
      ownerIsHost: ownerPeer.isHost,
      fullName: ownerPeer.fullName,
      kind: consumer.kind,
      mediaTag,
      rtpParameters: consumer.rtpParameters
    };
  }

  private async resumeProducerAudioConsumers(room: RoomState, producerId: string): Promise<void> {
    for (const p of room.peers.values()) {
      for (const c of p.consumers.values()) {
        if (c.producerId === producerId && c.kind === 'audio' && !c.closed && c.paused) {
          await c.resume().catch(() => {});
        }
      }
    }
  }

  private async applyAdaptiveBitrates(): Promise<void> {
    const snap = resourceEngine.getSnapshot();
    const maxAllowedProfile: MediaProfile = snap.recommendedVideoProfile;
    const maxCap = MEDIA_PROFILES[maxAllowedProfile].maxBitrateBps;
    const now = Date.now();

    for (const room of this.rooms.values()) {
      // Top-N smart audio gating for open-mic & same-desk classrooms:
      // Keep Host always clear; while Host speaks, suppress non-host echo bounce unless loud barge-in (> -28 dBov).
      const gateIdleAudio = room.peers.size >= 2;
      const hostActiveNow = Boolean(room.hostSpeakingUntil && now < room.hostSpeakingUntil);
      for (const [pid, ts] of room.activeAudioProducers.entries()) {
        if (now - ts > 950) {
          room.activeAudioProducers.delete(pid);
          room.activeAudioVolumes.delete(pid);
        }
      }
      const allowedNonHostAudio = new Set(
        [...room.activeAudioProducers.entries()]
          .filter(([pid]) => !hostActiveNow || (room.activeAudioVolumes.get(pid) ?? -99) > -28)
          .sort((a, b) => (room.activeAudioVolumes.get(b[0]) ?? -99) - (room.activeAudioVolumes.get(a[0]) ?? -99))
          .slice(0, 2)
          .map(([pid]) => pid)
      );

      for (const peer of room.peers.values()) {
        const userCap = MEDIA_PROFILES[peer.profile].maxBitrateBps;
        const effectiveCap = Math.min(userCap, maxCap);
        if (peer.recvTransport && !peer.recvTransport.closed) {
          await peer.recvTransport.setMaxOutgoingBitrate(effectiveCap).catch(() => {});
        }
        for (const c of peer.consumers.values()) {
          if (c.closed) continue;
          if (c.kind === 'audio' && gateIdleAudio && !c.appData?.ownerIsHost) {
            const shouldActive = allowedNonHostAudio.has(c.producerId);
            if (!shouldActive && !c.paused) {
              await c.pause().catch(() => {});
            } else if (shouldActive && c.paused) {
              await c.resume().catch(() => {});
            }
          } else if (c.kind === 'video') {
            if (peer.profile === 'ultra_lite' || snap.pressure === 'critical') {
              if (!c.paused) await c.pause().catch(() => {});
            } else if (c.type === 'simulcast') {
              const targetProfile =
                snap.pressure === 'congested' || (room.peers.size >= 25 && !c.appData?.ownerIsHost)
                  ? 'low'
                  : peer.profile;
              const target = MEDIA_PROFILES[targetProfile];
              await c.setPreferredLayers({ spatialLayer: target.spatialLayer, temporalLayer: target.temporalLayer }).catch(() => {});
            }
          }
        }
      }
    }
  }

  public async startRecording(roomId: string, teacherUserId: number, title: string): Promise<{ recordingId: string; status: string }> {
    const room = this.rooms.get(roomId);
    if (!room) throw new Error('Jonli xona faol emas');
    if (room.recording) return { recordingId: room.recording.recordingId, status: 'recording' };

    const quota = await getStorageQuotaStatus();
    if (quota.critical) {
      throw new Error('Disk kritik darajada band — yozib olish to‘xtatildi');
    }
    if (this.activeFfmpegCount >= config.ffmpegMaxConcurrent) {
      throw new Error('FFmpeg yozuv navbati band — bir ozdan keyin urining');
    }

    try {
      await fs.access(config.ffmpegPath);
    } catch {
      throw new Error('Serverda FFmpeg o‘rnatilmagan');
    }

    // Find host audio and video producers
    let audioProducer: mediasoup.types.Producer | undefined;
    let videoProducer: mediasoup.types.Producer | undefined;
    for (const p of room.peers.values()) {
      if (!p.isHost) continue;
      for (const pr of p.producers.values()) {
        if (pr.kind === 'audio' && !audioProducer) audioProducer = pr;
        if (pr.kind === 'video' && (!videoProducer || pr.appData?.mediaTag === 'screen')) videoProducer = pr;
      }
    }
    if (!audioProducer && !videoProducer) {
      throw new Error('Yozib olish uchun o‘qituvchi audio yoki video oqimi yoqilgan bo‘lishi kerak');
    }

    const ym = new Date().toISOString().slice(0, 7);
    const relDir = path.join('recordings', ym);
    const absDir = path.join(config.storageRoot, relDir);
    await fs.mkdir(absDir, { recursive: true });

    const fileId = crypto.randomUUID();
    const recordingId = crypto.randomUUID();
    const storedName = `${fileId}.webm`;
    const relPath = path.join(relDir, storedName);
    const absPath = path.join(config.storageRoot, relPath);

    // Record teacher's main media via PlainTransport -> RTP -> FFmpeg disk stream
    const transports: mediasoup.types.PlainTransport[] = [];
    const consumers: mediasoup.types.Consumer[] = [];
    const baseRtpPort = 45000 + Math.floor(Math.random() * 1000) * 2;
    let sdp = 'v=0\no=- 0 0 IN IP4 127.0.0.1\ns=Masofaviy3\nc=IN IP4 127.0.0.1\nt=0 0\n';

    if (audioProducer) {
      const t = await room.router.createPlainTransport({ listenIp: '127.0.0.1', rtcpMux: true, comedia: false });
      await t.connect({ ip: '127.0.0.1', port: baseRtpPort });
      const c = await t.consume({ producerId: audioProducer.id, rtpCapabilities: room.router.rtpCapabilities, paused: true });
      transports.push(t);
      consumers.push(c);
      const pt = c.rtpParameters.codecs[0].payloadType;
      sdp += `m=audio ${baseRtpPort} RTP/AVP ${pt}\na=rtpmap:${pt} opus/48000/2\n`;
    }
    if (videoProducer) {
      const vPort = baseRtpPort + 2;
      const t = await room.router.createPlainTransport({ listenIp: '127.0.0.1', rtcpMux: true, comedia: false });
      await t.connect({ ip: '127.0.0.1', port: vPort });
      const c = await t.consume({ producerId: videoProducer.id, rtpCapabilities: room.router.rtpCapabilities, paused: true });
      transports.push(t);
      consumers.push(c);
      const codec = c.rtpParameters.codecs[0];
      const pt = codec.payloadType;
      const cname = codec.mimeType.split('/')[1] || 'VP8';
      sdp += `m=video ${vPort} RTP/AVP ${pt}\na=rtpmap:${pt} ${cname}/90000\n`;
    }

    const sdpPath = `${absPath}.sdp`;
    await fs.writeFile(sdpPath, sdp, 'utf8');

    this.activeFfmpegCount++;
    const proc = spawn(
      config.ffmpegPath,
      [
        '-loglevel', 'warning',
        '-protocol_whitelist', 'file,udp,rtp',
        '-i', sdpPath,
        '-c:a', 'copy',
        '-c:v', 'copy',
        '-f', 'webm',
        '-y', absPath
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] }
    );

    proc.on('close', () => {
      this.activeFfmpegCount = Math.max(0, this.activeFfmpegCount - 1);
      void fs.unlink(sdpPath).catch(() => {});
    });

    for (const c of consumers) {
      await c.resume().catch(() => {});
      await c.requestKeyFrame().catch(() => {});
    }

    const roomMeta = await query<{ subject_id: number | null; group_id: number | null; lesson_id: number | null }>(
      'SELECT subject_id, group_id, lesson_id FROM live_rooms WHERE id = $1',
      [roomId]
    );
    const rm = roomMeta.rows[0];
    await query(
      `INSERT INTO files (id, uploader_user_id, category, original_name, stored_name, storage_path, mime_type, size_bytes, sha256, access_scope)
       VALUES ($1, $2, 'recording', $3, $4, $5, 'video/webm', 0, 'pending', 'authenticated')`,
      [fileId, teacherUserId, `${title.slice(0, 120)}.webm`, storedName, relPath]
    );
    await query(
      `INSERT INTO recordings (id, room_id, lesson_id, subject_id, group_id, teacher_user_id, file_id, title, status, retention_until)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'recording', NOW() + ($9 || ' days')::interval)`,
      [recordingId, roomId, rm?.lesson_id ?? null, rm?.subject_id ?? null, rm?.group_id ?? null, teacherUserId, fileId, title, config.recordingRetentionDays]
    );

    room.recording = { recordingId, fileId, absPath, relPath, proc, transports, consumers, startedAt: Date.now() };
    return { recordingId, status: 'recording' };
  }

  public async stopRecording(roomId: string): Promise<void> {
    const room = this.rooms.get(roomId);
    const rec = room?.recording;
    if (!rec) return;
    room.recording = undefined;

    for (const c of rec.consumers) try { c.close(); } catch {}
    for (const t of rec.transports) try { t.close(); } catch {}
    if (rec.proc && !rec.proc.killed) {
      rec.proc.kill('SIGTERM');
    }

    const durationSec = Math.max(1, Math.round((Date.now() - rec.startedAt) / 1000));
    const stat = await fs.stat(rec.absPath).catch(() => null);
    const size = stat?.size || 0;
    await query('UPDATE files SET size_bytes = $1 WHERE id = $2', [size, rec.fileId]).catch(() => {});
    await query(
      `UPDATE recordings SET status = $1, duration_seconds = $2 WHERE id = $3`,
      [size > 0 ? 'ready' : 'failed', durationSec, rec.recordingId]
    ).catch(() => {});
  }
}

export const sfuEngine = new SfuEngine();
