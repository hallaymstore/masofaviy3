import { syncLiveControl } from './live-control-state.js';
import { captureTeachingRegion, scopedBrowserRequired, scopedCaptureSupported } from './live-lab-capture.js';
import { playbackLevel, voiceGate } from '../media/stage-policy.js';
import { Device } from 'mediasoup-client';
import type { RtpCapabilities, Transport } from 'mediasoup-client/types';

declare global {
  interface Window {
    MasofaviyWebRTC?: unknown;
  }
}

interface RoomConfig {
  roomId: string;
  wsUrl: string;
  basePath: string;
  csrfToken: string;
  isHost: boolean;
  userId: number;
  userName: string;
}

function readConfig(): RoomConfig | null {
  const el = document.getElementById('webrtcRoomRoot');
  if (!el) return null;
  return {
    roomId: el.dataset.roomId || '',
    wsUrl: el.dataset.wsUrl || '',
    basePath: el.dataset.basePath || '',
    csrfToken: el.dataset.csrf || '',
    isHost: el.dataset.isHost === '1',
    userId: Number(el.dataset.userId || 0),
    userName: el.dataset.userName || ''
  };
}

class LiveRoomClient {
  private cfg: RoomConfig;
  private ws: WebSocket | null = null;
  private device = new Device();
  private reqSeq = 1;
  private pending = new Map<number, { resolve: (d: any) => void; reject: (e: Error) => void }>();
  private sendTransport: Transport | null = null;
  private recvTransport: Transport | null = null;
  private producers = new Map<string, any>();
  private consumers = new Map<string, any>();
  private rawStreams = new Map<string, MediaStream>();
  private remoteAudioStreams = new Map<string, MediaStream>();
  private remoteSources = new Map<string, MediaStreamAudioSourceNode>();
  private remoteAnalyser: AnalyserNode | null = null;
  private audioCtx: AudioContext | null = null;
  private duckFactor = 1;
  private acousticTimer: number | null = null;
  private peerId = '';
  private micPermitted = true;
  private cameraPermitted = false;
  private speakerMuted = false;
  private audioOnly = false;
  private hbTimer: number | null = null;
  private reconnectDelay = 1500;
  private iceServers: RTCIceServer[] = [];
  private groupRoster: any[] = [];
  private lastParticipants: any[] = [];
  private activeSpeakerPeerId = '';
  private activeSpeakerTimer: number | null = null;
  private stagePeerId = '';
  private cameras = new Map<string, {userId: number; peerId: string; ownerIsHost: boolean; mediaTag: string}>();
  private refreshing = false;
  private refreshNeeded = false;
  private pinnedUserId = '';
  private screenPending = false;
  private scopedScreen = false;
  private screenEpoch = 0;
  private roomClosed = false;

  constructor(cfg: RoomConfig) {
    this.cfg = cfg;
    this.micPermitted = true;
    this.cameraPermitted = cfg.isHost;
    try {
      this.pinnedUserId = window.localStorage.getItem('hallaym:room-pin:' + cfg.userId + ':' + cfg.roomId) || '';
    } catch {}
    const grid = document.getElementById('stageRosterGrid');
    let delay = 0;
    grid?.addEventListener('scroll', () => {
      clearTimeout(delay);
      delay = window.setTimeout(() => this.refreshCameras(), 150);
    }, { passive: true });
  }

  private setStatus(text: string) {
    const el = document.getElementById('rtcStatusBadge');
    if (el) el.textContent = text;
  }

  private appendChat(sender: string, body: string, channel = 'room_chat') {
    for (const targetId of ['roomChatLog', 'overlayChatLog']) {
      const log = document.getElementById(targetId);
      if (!log) continue;
      const div = document.createElement('div');
      div.style.marginBottom = '5px';
      const b = document.createElement('b');
      b.textContent = (channel === 'room_qa' ? '[Savol] ' : '') + sender + ': ';
      const span = document.createElement('span');
      span.textContent = body;
      div.appendChild(b);
      div.appendChild(span);
      log.appendChild(div);
      log.scrollTop = log.scrollHeight;
    }
  }

  private initialsAvatar(name: string): string {
    const words = String(name || 'T').trim().split(/\s+/).filter(Boolean);
    const initials = (words.length >= 2 ? words[0][0] + words[1][0] : (words[0]?.slice(0, 2) || 'TL')).toUpperCase();
    let hash = 0;
    for (let i = 0; i < name.length; i++) hash = ((hash << 5) - hash + name.charCodeAt(i)) | 0;
    const hue = Math.abs(hash) % 360;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="hsl(${hue},55%,36%)"/><stop offset="100%" stop-color="hsl(${(hue + 38) % 360},58%,22%)"/></linearGradient></defs><rect width="128" height="128" rx="16" fill="url(#g)"/><text x="64" y="75" text-anchor="middle" fill="#f8fafc" font-family="system-ui,-apple-system,sans-serif" font-size="44" font-weight="700">${initials}</text></svg>`;
    return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
  }

  private syncStageLayout() {
    const stageBox = document.getElementById('stageBox');
    const stage = document.getElementById('stageVideos');
    if (!stage) return;
    const slideBox = document.getElementById('stageSlideBox');
    const boardBar = document.getElementById('slideBoardBar');
    const hasScreen = Boolean(stage.querySelector('video[data-media-tag="screen"]'));
    const hasBoard = Boolean(
      (slideBox && !slideBox.classList.contains('hidden')) ||
      (boardBar && !boardBar.classList.contains('hidden'))
    );
    const cams = stage.querySelectorAll('video[data-media-tag="camera"]');
    const hasCamera = cams.length > 0;
    stage.classList.toggle('has-screen', hasScreen);
    stage.classList.toggle('single-video', !hasScreen && !hasBoard && cams.length === 1);
    this.updateStageFocus();
    if (stageBox) {
      stageBox.classList.toggle('has-screen', hasScreen);
      stageBox.classList.toggle('has-board', hasBoard);
      stageBox.classList.toggle('has-videos', hasCamera || hasScreen);
    }
  }

  private rebalanceRemoteVolumes() {
    const audios = Array.from(document.querySelectorAll<HTMLAudioElement>('#stageVideos audio'));
    const studentCount = Math.max(1, audios.filter((a) => a.dataset.ownerRole !== 'host').length);

    for (const a of audios) {
      const isHostVoice = a.dataset.ownerRole === 'host';
      const vol = playbackLevel(isHostVoice, studentCount, this.duckFactor);
      a.muted = this.speakerMuted || vol <= 0.001;
      a.volume = Math.max(0, Math.min(1, vol));
    }
  }

  private attachRemoteAudioMonitor(producerId: string, stream: MediaStream) {
    this.remoteAudioStreams.set(producerId, stream);
    if (!this.audioCtx || !this.remoteAnalyser) return;
    this.detachRemoteAudioMonitor(producerId, true);
    try {
      const src = this.audioCtx.createMediaStreamSource(stream);
      src.connect(this.remoteAnalyser);
      this.remoteSources.set(producerId, src);
    } catch {}
  }

  private detachRemoteAudioMonitor(producerId: string, keepStream = false) {
    const src = this.remoteSources.get(producerId);
    if (src) {
      try { src.disconnect(); } catch {}
      this.remoteSources.delete(producerId);
    }
    if (!keepStream) {
      this.remoteAudioStreams.delete(producerId);
    }
  }

  /**
   * Studio voice DSP + Half-Duplex Remote-Audio Echo Lock:
   * - Removes DynamicsCompressor makeup-gain amplification (which boosts quiet speaker echo)
   * - Filters <120Hz boom & >5.8kHz high-pitched squeal (chiyillash)
   * - Monitors remote playback level (read-only tap, keeps native <audio> AEC3 reference intact)
   *   and smoothly closes local mic (0.0) while nearby speakers are playing loud remote audio
   * - Kills any tonal howl spike within 1 frame (<30ms) with true 0% speaker cut
   */
  private async startAcousticGuard(rawStream: MediaStream, rawTrack: MediaStreamTrack): Promise<{ cleanTrack: MediaStreamTrack; cleanup: () => void }> {
    if (this.acousticTimer) {
      clearInterval(this.acousticTimer);
      this.acousticTimer = null;
    }
    try {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return { cleanTrack: rawTrack, cleanup: () => rawTrack.stop() };
      const ctx = new Ctx();
      this.audioCtx = ctx;
      if (ctx.state === 'suspended') {
        await ctx.resume().catch(() => {});
      }

      const src = ctx.createMediaStreamSource(rawStream);
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 120;
      hp.Q.value = 0.7;

      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 5800;
      lp.Q.value = 0.7;

      const gateGain = ctx.createGain();
      gateGain.gain.value = 0;

      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.3;

      const remoteAnalyser = ctx.createAnalyser();
      remoteAnalyser.fftSize = 512;
      remoteAnalyser.smoothingTimeConstant = 0.25;
      this.remoteAnalyser = remoteAnalyser;
      for (const [pid, st] of this.remoteAudioStreams.entries()) {
        this.attachRemoteAudioMonitor(pid, st);
      }

      const dest = ctx.createMediaStreamDestination();
      try {
        dest.channelCount = 1;
        dest.channelCountMode = 'explicit';
      } catch {}

      src.connect(hp);
      hp.connect(lp);
      lp.connect(analyser);
      lp.connect(gateGain);
      gateGain.connect(dest);

      const cleanTrack = dest.stream.getAudioTracks()[0] || rawTrack;
      try {
        (cleanTrack as MediaStreamTrack & { contentHint?: string }).contentHint = 'speech';
      } catch {}

      const bins = new Uint8Array(analyser.frequencyBinCount);
      const remBins = new Uint8Array(remoteAnalyser.frequencyBinCount);
      const binHz = ctx.sampleRate / analyser.fftSize;
      const voiceStartBin = Math.max(2, Math.floor(180 / binHz));
      const voiceEndBin = Math.max(voiceStartBin + 3, Math.floor(3400 / binHz));
      const howlStartBin = Math.max(2, Math.floor(600 / binHz));
      const howlEndBin = Math.min(bins.length - 1, Math.ceil(5800 / binHz));
      const remEndBin = Math.min(remBins.length - 1, Math.ceil(4000 / binHz));

      let suppressUntil = 0;
      let lastVoiceTs = 0;
      let lastRemoteAudioTs = 0;

      this.acousticTimer = window.setInterval(() => {
        if (rawTrack.readyState === 'ended') return;
        analyser.getByteFrequencyData(bins);

        let voiceSum = 0;
        let voiceCount = 0;
        for (let i = voiceStartBin; i <= voiceEndBin; i++) {
          voiceSum += bins[i];
          voiceCount++;
        }
        const voiceAvg = voiceCount > 0 ? voiceSum / voiceCount : 0;

        let highSum = 0;
        let highMax = 0;
        for (let i = howlStartBin; i <= howlEndBin; i++) {
          const v = bins[i];
          highSum += v;
          if (v > highMax) highMax = v;
        }
        const highAvg = howlEndBin >= howlStartBin ? highSum / (howlEndBin - howlStartBin + 1) : 0;

        const remoteActive = !this.speakerMuted && this.remoteSources.size > 0;
        let remoteLevel = 0;
        if (remoteActive) {
          remoteAnalyser.getByteFrequencyData(remBins);
          let remSum = 0;
          let remCnt = 0;
          for (let i = voiceStartBin; i <= remEndBin; i++) {
            remSum += remBins[i];
            remCnt++;
          }
          remoteLevel = remCnt > 0 ? remSum / remCnt : 0;
        }

        const now = Date.now();
        if (remoteLevel > 7) {
          lastRemoteAudioTs = now;
        }

        // Single-frame (<30ms) high-Q tonal howl killer + instant speaker cut
        const isResonance = remoteActive && highMax > 128 && highMax - highAvg > 38;
        if (isResonance && now > suppressUntil) {
          suppressUntil = now + 1100;
          this.duckFactor = 0;
          this.rebalanceRemoteVolumes();
          gateGain.gain.setTargetAtTime(0, ctx.currentTime, 0.005);
          window.setTimeout(() => {
            this.duckFactor = 0.7;
            this.rebalanceRemoteVolumes();
          }, 950);
          return;
        }

        if (now < suppressUntil) return;

        // Half-duplex echo lock when remote speaker plays loudly (prevents touching-device 100% feedback)
        const remoteRecentlyPlaying = remoteActive && now - lastRemoteAudioTs < 280;
        const bargeInSpeech = voiceAvg >= Math.max(46, remoteLevel * 1.45 + 16);
        if (remoteRecentlyPlaying && !bargeInSpeech) {
          gateGain.gain.setTargetAtTime(0, ctx.currentTime, 0.008);
          if (Math.abs(this.duckFactor - 1.0) > 0.05) {
            this.duckFactor = 1.0;
            this.rebalanceRemoteVolumes();
          }
          return;
        }

        // Clean zero-floor noise-gate when idle; snap open in 8ms on real voice
        if (voiceAvg >= voiceGate.open) {
          lastVoiceTs = now;
          gateGain.gain.setTargetAtTime(1.0, ctx.currentTime, 0.008);
        } else if (now - lastVoiceTs > voiceGate.holdMs) {
          gateGain.gain.setTargetAtTime(0, ctx.currentTime, 0.015);
        }

        const targetDuck = bargeInSpeech && remoteActive ? 0.04 : 1.0;
        if (Math.abs(targetDuck - this.duckFactor) > 0.04) {
          this.duckFactor = targetDuck;
          this.rebalanceRemoteVolumes();
        }
      }, 30);

      return {
        cleanTrack,
        cleanup: () => {
          if (this.acousticTimer) {
            clearInterval(this.acousticTimer);
            this.acousticTimer = null;
          }
          for (const pid of [...this.remoteSources.keys()]) {
            this.detachRemoteAudioMonitor(pid, true);
          }
          this.remoteAnalyser = null;
          this.audioCtx = null;
          this.duckFactor = 1;
          this.rebalanceRemoteVolumes();
          try { cleanTrack.stop(); } catch {}
          try { rawTrack.stop(); } catch {}
          void ctx.close().catch(() => {});
        }
      };
    } catch {
      return { cleanTrack: rawTrack, cleanup: () => rawTrack.stop() };
    }
  }

  private rpc(action: string, payload: Record<string, unknown> = {}): Promise<any> {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        return reject(new Error('WebSocket ulanmagan'));
      }
      const reqId = this.reqSeq++;
      this.pending.set(reqId, { resolve, reject });
      this.ws.send(JSON.stringify({ reqId, action, ...payload }));
      window.setTimeout(() => {
        if (this.pending.has(reqId)) {
          this.pending.delete(reqId);
          reject(new Error(`RPC timeout: ${action}`));
        }
      }, 15000);
    });
  }

  public async connect(): Promise<void> {
    this.setStatus('Ulanmoqda...');
    this.ws = new WebSocket(this.cfg.wsUrl);

    this.ws.onopen = async () => {
      this.reconnectDelay = 1500;
      try {
        const profileSelect = document.getElementById('mediaProfileSelect') as HTMLSelectElement | null;
        const profile = profileSelect?.value || 'standard';
        const joinRes = await this.rpc('joinRoom', { roomId: this.cfg.roomId, profile });
        this.peerId = joinRes.peerId;
        if (joinRes.selfUserId) this.cfg.userId = Number(joinRes.selfUserId);
        this.groupRoster = Array.isArray(joinRes.groupRoster) ? joinRes.groupRoster : [];
        this.iceServers = joinRes.iceServers?.urls?.length
          ? [{ urls: joinRes.iceServers.urls, username: joinRes.iceServers.username || undefined, credential: joinRes.iceServers.credential || undefined }]
          : [];

        this.consumers.clear();
        this.cameras.clear();
        this.stagePeerId = joinRes.stagePeerId || '';
        this.audioOnly = profile === 'ultra_lite';
        this.syncAudioModeButton();
        const self = document.querySelector<HTMLVideoElement>('[data-producer-id="local-cam"]');
        if (self) self.dataset.ownerPeerId = this.peerId;
        for (const pid of [...this.remoteAudioStreams.keys()]) {
          this.detachRemoteAudioMonitor(pid);
        }
        try { this.recvTransport?.close(); } catch {}
        this.recvTransport = null;
        try { this.sendTransport?.close(); } catch {}
        this.sendTransport = null;
        document.querySelectorAll('#stageVideos video:not([data-producer-id^="local-"]), #stageVideos audio').forEach((el) => el.remove());

        if (!this.device.loaded) {
          await this.device.load({ routerRtpCapabilities: joinRes.routerRtpCapabilities as RtpCapabilities });
        }
        await this.rpc('setRtpCapabilities', { rtpCapabilities: this.device.rtpCapabilities });
        await this.setupRecvTransport();
        if (this.cfg.isHost) {
          await this.setupSendTransport();
        }
        // Re-publish any still-live local tracks across WS reconnects
        for (const [key, entry] of Array.from(this.producers.entries())) {
          const track = entry?.prod?.track as MediaStreamTrack | undefined;
          if (track && track.readyState === 'live') {
            await this.setupSendTransport();
            const rep = await this.sendTransport!.produce({
              track,
              appData: { mediaTag: key === 'mic' ? 'mic' : key === 'screen' ? 'screen' : 'camera' }
            }).catch(() => null);
            if (rep) {
              try { entry.prod.close(); } catch {}
              entry.prod = rep;
            }
          } else {
            this.producers.delete(key);
          }
        }
        for (const pr of joinRes.existingProducers || []) {
          if (pr.kind === 'video') this.cameras.set(pr.producerId, pr);
          else await this.consume(pr.producerId);
        }
        this.renderParticipants(joinRes.participants || []);
        if (joinRes.hasSlide) {
          this.showRemoteSlide();
        }
        this.syncStageLayout();
        this.setStatus('Ulangan (WebRTC)');
        void this.refreshLiveAttendance();

        if (this.hbTimer) clearInterval(this.hbTimer);
        this.hbTimer = window.setInterval(() => {
          this.rpc('heartbeat', { activityAck: document.visibilityState === 'visible' }).catch(() => {});
        }, 25000);
      } catch (err) {
        this.setStatus('Xato: ' + (err instanceof Error ? err.message : 'ulanish'));
      }
    };

    this.ws.onmessage = async (ev) => {
      let msg: any;
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (msg.reqId && this.pending.has(msg.reqId)) {
        const p = this.pending.get(msg.reqId)!;
        this.pending.delete(msg.reqId);
        if (msg.ok) p.resolve(msg.data);
        else p.reject(new Error(msg.error || 'RPC xato'));
        return;
      }

      if (msg.type === 'newProducer') {
        if (msg.kind === 'video') {
          this.cameras.set(msg.producerId, msg);
          this.refreshCameras();
        } else await this.consume(msg.producerId);
      } else if (msg.type === 'consumerClosed' || msg.type === 'producerClosed') {
        this.cameras.delete(msg.producerId);
        this.removeMediaElement(msg.producerId);
        if (msg.consumerId) this.consumers.delete(msg.consumerId);
      } else if (msg.type === 'peerJoined' || msg.type === 'peerLeft' || msg.type === 'participantsUpdated') {
        if (msg.type === 'peerLeft') {
          for (const [id, cam] of this.cameras) if (cam.peerId === msg.peerId) this.cameras.delete(id);
        }
        this.renderParticipants(msg.participants || []);
      } else if (msg.type === 'stageFocus') {
        this.stagePeerId = String(msg.peerId || '');
        this.updateStageFocus();
        this.refreshCameras();
      } else if (msg.type === 'activeSpeaker') {
        const nextSpeakerPeerId = String(msg.peerId || '');
        this.activeSpeakerPeerId = nextSpeakerPeerId;
        if (this.activeSpeakerTimer) clearTimeout(this.activeSpeakerTimer);
        this.activeSpeakerTimer = window.setTimeout(() => {
          this.activeSpeakerPeerId = '';
          this.updateSpeakingHighlight();
        }, 1400);
        this.updateSpeakingHighlight();
      } else if (msg.type === 'chatMessage') {
        this.appendChat(msg.senderName, msg.body, msg.channel);
      } else if (msg.type === 'permissionChanged') {
        this.micPermitted = Boolean(msg.micPermitted);
        this.cameraPermitted = Boolean(msg.cameraPermitted);
        if (this.micPermitted || this.cameraPermitted) {
          await this.setupSendTransport().catch(() => {});
        }
        this.syncMediaButtons();
      } else if (msg.type === 'slideUpdated') {
        this.showRemoteSlide();
      } else if (msg.type === 'legacySnapshotUpdated') {
        if (this.audioOnly) this.showRemoteSlide();
      } else if (msg.type === 'slideCleared') {
        this.hideRemoteSlide();
      } else if (msg.type === 'roomClosed') {
        this.setStatus('Dars yakunlandi');
        this.roomClosed = true;
        this.cleanup();
      }
    };

    this.ws.onclose = () => {
      if (this.roomClosed) return;
      if (this.scopedScreen || this.screenPending) { void this.stopScreen(); this.setRoomToolsStatus('Aloqa uzildi. Qayta ulangach sahnani yana ulashingiz mumkin.'); }
      this.setStatus('Aloqa uzildi — qayta ulanilmoqda...');
      if (this.hbTimer) clearInterval(this.hbTimer);
      window.setTimeout(() => {
        this.reconnectDelay = Math.min(10000, this.reconnectDelay * 1.5);
        void this.connect();
      }, this.reconnectDelay);
    };
  }

  private async setupRecvTransport() {
    if (this.recvTransport) return;
    const params = await this.rpc('createTransport', { direction: 'recv' });
    this.recvTransport = this.device.createRecvTransport({ ...params, iceServers: this.iceServers });
    this.recvTransport.on('connect', ({ dtlsParameters }, cb, eb) => {
      this.rpc('connectTransport', { direction: 'recv', dtlsParameters }).then(() => cb()).catch(eb);
    });
    this.recvTransport.on('connectionstatechange', (state) => {
      if (state === 'failed') {
        this.rpc('restartIce', { direction: 'recv' }).then((r) => {
          this.recvTransport?.restartIce({ iceParameters: r.iceParameters });
        }).catch(() => {});
      }
    });
  }

  private async setupSendTransport() {
    if (this.sendTransport) return;
    const params = await this.rpc('createTransport', { direction: 'send' });
    this.sendTransport = this.device.createSendTransport({ ...params, iceServers: this.iceServers });
    this.sendTransport.on('connect', ({ dtlsParameters }, cb, eb) => {
      this.rpc('connectTransport', { direction: 'send', dtlsParameters }).then(() => cb()).catch(eb);
    });
    this.sendTransport.on('produce', ({ kind, rtpParameters, appData }, cb, eb) => {
      this.rpc('produce', { kind, rtpParameters, mediaTag: appData?.mediaTag || kind })
        .then((r) => cb({ id: r.producerId }))
        .catch(eb);
    });
    this.sendTransport.on('connectionstatechange', (state) => {
      if (state === 'failed') {
        this.rpc('restartIce', { direction: 'send' }).then((r) => {
          this.sendTransport?.restartIce({ iceParameters: r.iceParameters });
        }).catch(() => {});
      }
    });
  }

  private async consume(producerId: string) {
    if (!this.recvTransport) return;
    const data = await this.rpc('consume', { producerId }).catch(() => null);
    if (!data || data.peerId === this.peerId) return;
    if (this.cfg.userId && Number(data.userId) === this.cfg.userId) return;

    const stage = document.getElementById('stageVideos');
    if (!stage) return;
    const mediaTag = String(data.mediaTag || (data.kind === 'video' ? 'camera' : 'mic'));
    const ownerKey = String(data.userId || data.peerId || producerId);
    const consumer = await this.recvTransport.consume({
      id: data.consumerId,
      producerId: data.producerId,
      kind: data.kind,
      rtpParameters: data.rtpParameters
    });
    this.consumers.set(consumer.id, consumer);
    await this.rpc('resumeConsumer', { consumerId: consumer.id });

    const stream = new MediaStream([consumer.track]);
    if (consumer.kind === 'audio') {
      stage.querySelectorAll(`audio[data-producer-id="${producerId}"]`).forEach((el) => el.remove());
      const audio = document.createElement('audio');
      audio.autoplay = true;
      (audio as any).playsInline = true;
      audio.muted = this.speakerMuted;
      audio.dataset.producerId = producerId;
      audio.dataset.ownerUserId = ownerKey;
      audio.dataset.ownerRole = data.ownerIsHost ? 'host' : 'student';
      audio.srcObject = stream;
      stage.appendChild(audio);
      this.attachRemoteAudioMonitor(producerId, stream);
      this.rebalanceRemoteVolumes();
      audio.play().catch(() => {
        const unlock = () => {
          audio.play().catch(() => {});
          document.removeEventListener('click', unlock);
        };
        document.addEventListener('click', unlock, { once: true });
      });
    } else {
      stage.querySelectorAll(`video[data-producer-id="${producerId}"], video[data-owner-user-id="${ownerKey}"][data-media-tag="${mediaTag}"]`).forEach((el) => el.remove());
      const video = document.createElement('video');
      video.autoplay = true;
      video.muted = true;
      video.playsInline = true;
      video.dataset.producerId = producerId;
      video.dataset.mediaTag = mediaTag;
      video.dataset.ownerUserId = ownerKey;
      video.dataset.ownerPeerId = String(data.peerId || '');
      video.dataset.ownerRole = data.ownerIsHost ? 'host' : 'student';
      video.srcObject = stream;
      stage.appendChild(video);
      video.play().catch(() => {});
      this.syncStageLayout();
    }
  }

  private removeMediaElement(producerId: string) {
    this.detachRemoteAudioMonitor(producerId);
    document.querySelectorAll(`[data-producer-id="${producerId}"]`).forEach((el) => el.remove());
    this.rebalanceRemoteVolumes();
    this.syncStageLayout();
  }

  public async toggleMic() {
    const existing = this.producers.get('mic');
    if (existing) {
      await this.rpc('closeProducer', { producerId: existing.prod.id }).catch(() => {});
      existing.cleanup();
      existing.prod.close();
      this.producers.delete('mic');
      this.syncMediaButtons();
      this.renderParticipants(this.lastParticipants);
      return;
    }
    if (!this.micPermitted) {
      alert('Mikrofon yoqish uchun o‘qituvchi ruxsati kerak. "Qo‘l ko‘tarish" tugmasini bosing.');
      return;
    }
    await this.setupSendTransport();
    const rawStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: { ideal: true },
        noiseSuppression: { ideal: true },
        autoGainControl: { ideal: false },
        channelCount: 1,
        ...({
          googEchoCancellation: true,
          googExperimentalEchoCancellation: true,
          googAutoGainControl: false,
          googNoiseSuppression: true,
          googExperimentalNoiseSuppression: true,
          googHighpassFilter: true,
          googTypingNoiseDetection: true,
          googAudioMirroring: false
        } as unknown as MediaTrackConstraints)
      }
    }).catch(() => navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false }
    }));

    const rawTrack = rawStream.getAudioTracks()[0];
    const { cleanTrack, cleanup } = await this.startAcousticGuard(rawStream, rawTrack);
    const prod = await this.sendTransport!.produce({
      track: cleanTrack,
      codecOptions: {
        opusStereo: false,
        opusFec: true,
        opusDtx: false,
        opusMaxAverageBitrate: 32000,
        opusPtime: 20
      },
      appData: { mediaTag: 'mic' }
    });
    this.producers.set('mic', { prod, cleanup });
    this.syncMediaButtons();
    this.renderParticipants(this.lastParticipants);
  }

  public async toggleCamera() {
    const existing = this.producers.get('camera');
    if (existing) {
      await this.rpc('closeProducer', { producerId: existing.prod.id }).catch(() => {});
      existing.cleanup();
      existing.prod.close();
      this.producers.delete('camera');
      this.removeMediaElement('local-cam');
      this.syncMediaButtons();
      this.renderParticipants(this.lastParticipants);
      return;
    }
    if (!this.cameraPermitted) {
      alert('Kamera yoqish uchun o‘qituvchi ruxsati kerak.');
      return;
    }
    await this.setupSendTransport();
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 854 }, height: { ideal: 480 }, frameRate: { ideal: 24, max: 30 } }
    });
    const track = stream.getVideoTracks()[0];
    const prod = await this.sendTransport!.produce({
      track,
      encodings: [
        { maxBitrate: 250_000, scaleResolutionDownBy: 2 },
        { maxBitrate: 900_000, scaleResolutionDownBy: 1 }
      ],
      appData: { mediaTag: 'camera' }
    });
    this.producers.set('camera', { prod, cleanup: () => track.stop() });

    const stage = document.getElementById('stageVideos');
    if (stage) {
      const ownerKey = String(this.cfg.userId || this.peerId || 'self');
      stage.querySelectorAll(`[data-producer-id="local-cam"], video[data-media-tag="camera"][data-owner-user-id="${ownerKey}"]`).forEach((el) => el.remove());
      const v = document.createElement('video');
      v.autoplay = true;
      v.muted = true;
      v.playsInline = true;
      v.dataset.producerId = 'local-cam';
      v.dataset.mediaTag = 'camera';
      v.dataset.ownerUserId = ownerKey;
      v.dataset.ownerPeerId = this.peerId;
      v.dataset.ownerRole = this.cfg.isHost ? 'host' : 'student';
      v.srcObject = stream;
      stage.appendChild(v);
      v.play().catch(() => {});
      this.syncStageLayout();
    }
    this.syncMediaButtons();
    this.renderParticipants(this.lastParticipants);
  }

  private setRoomToolsStatus(message: string): void {
    const el = document.getElementById('roomLabStatus');
    if (el) el.textContent = message;
  }

  private async stopScreen(): Promise<void> {
    this.screenEpoch++;
    const entry = this.producers.get('screen');
    this.scopedScreen = false;
    // Stop capturing immediately, even when the signaling server is slow.
    if (entry) {
      this.producers.delete('screen');
      const producerId = entry.prod.id;
      entry.cleanup();
      entry.prod.close();
      this.removeMediaElement('local-screen');
      this.syncMediaButtons();
      await this.rpc('closeProducer', {producerId}).catch(() => {});
    }
    this.syncMediaButtons();
  }

  private async startScreen(target?: HTMLElement): Promise<void> {
    if (!this.cfg.isHost || this.screenPending || this.producers.has('screen') || this.roomClosed) return;
    if (!this.device.loaded || this.ws?.readyState !== WebSocket.OPEN) {
      const text = 'Jonli darsga ulanishni kuting, keyin yana bosing.';
      if (target) this.setRoomToolsStatus(text); else alert(text);
      return;
    }
    const epoch = ++this.screenEpoch;
    const current = () => this.screenEpoch === epoch && !this.roomClosed;
    let stream: MediaStream | undefined;
    let pendingProducer: any;
    this.screenPending = true;
    this.syncMediaButtons();
    try {
      if (target) {
        this.setRoomToolsStatus('Brauzer so‘raganda «Shu varaq»ni tanlab, ruxsat bering.');
        stream = await captureTeachingRegion(target, current);
      } else {
        if (!navigator.mediaDevices?.getDisplayMedia) throw new Error('Bu qurilmada ekran ulashish mavjud emas.');
        stream = await navigator.mediaDevices.getDisplayMedia({video:{frameRate:{ideal:15,max:24}},audio:false});
      }
      const vTrack = stream.getVideoTracks()[0];
      if (!vTrack || !current() || vTrack.readyState !== 'live') return;
      await this.setupSendTransport();
      if (!current() || vTrack.readyState !== 'live') return;
      // Only now send the track to the SFU: permission and clipping have both completed.
      pendingProducer = await this.sendTransport!.produce({track:vTrack, appData:{mediaTag:'screen'}});
      if (!current() || vTrack.readyState !== 'live') return;

      const capturedStream = stream;
      this.producers.set('screen', {prod:pendingProducer, cleanup:() => capturedStream.getTracks().forEach(t => t.stop())});
      this.scopedScreen = Boolean(target);
      pendingProducer=undefined;
      stream=undefined; // ownership is now in producers
      const stage = document.getElementById('stageVideos');
      if (stage) {
        this.removeMediaElement('local-screen');
        const preview = document.createElement('video');
        preview.autoplay = true; preview.muted = true; preview.playsInline = true;
        preview.dataset.producerId = 'local-screen';
        preview.dataset.mediaTag = 'screen';
        preview.dataset.ownerUserId = String(this.cfg.userId || this.peerId || 'host');
        preview.dataset.ownerRole = 'host';
        preview.srcObject = capturedStream;
        stage.appendChild(preview);
        this.syncStageLayout();
        preview.play().catch(() => {});
      }
      vTrack.addEventListener('ended', () => {
        if (this.producers.get('screen')?.prod?.track !== vTrack) return;
        void this.stopScreen();
        if (target) this.setRoomToolsStatus('Brauzer ekran uzatishni to‘xtatdi.');
      }, {once:true});
      if (target) this.setRoomToolsStatus('Jonli uzatilmoqda: talabalar faqat sahnani ko‘ryapti. LAB va doskani almashtira olasiz.');
    } catch (error) {
      if (!current()) return;
      const unsupported = error instanceof Error && error.message === scopedBrowserRequired;
      const reason = error instanceof DOMException
        ? 'Brauzer ruxsat bermadi yoki tanlash bekor qilindi.'
        : error instanceof Error && (unsupported || /uzatilmadi|ulashish mavjud emas/.test(error.message))
          ? error.message : 'Ekran uzatilmadi. Qayta urinib ko‘ring.';
      if (target) this.setRoomToolsStatus(reason); else alert(reason);
    } finally {
      if (pendingProducer) {
        const producerId = pendingProducer.id;
        pendingProducer.close();
        void this.rpc('closeProducer', {producerId}).catch(() => {});
      }
      stream?.getTracks().forEach(t => t.stop());
      this.screenPending = false;
      this.syncMediaButtons();
    }
  }

  public async toggleScreen(): Promise<void> {
    if (!this.cfg.isHost) return;
    if (this.producers.has('screen')) {
      await this.stopScreen();
      this.setRoomToolsStatus('Uzatish to‘xtatildi.');
    } else await this.startScreen();
  }

  private bindRoomTools(): void {
    const dialog = document.getElementById('roomLabTools') as HTMLDialogElement | null;
    const capture = document.getElementById('roomLabCapture');
    const lab = document.getElementById('roomLabFrame') as HTMLIFrameElement | null;
    const board = document.getElementById('roomBoardFrame') as HTMLIFrameElement | null;
    const chooser = document.getElementById('roomLabSelect') as HTMLSelectElement | null;
    const subject = document.getElementById('roomLabSubject') as HTMLSelectElement | null;
    const query = document.getElementById('roomLabSearch') as HTMLInputElement | null;
    const fallback = document.getElementById('roomLabExternal') as HTMLAnchorElement | null;
    const labBtn = document.getElementById('roomLabMode');
    const boardBtn = document.getElementById('roomBoardMode');
    if (!this.cfg.isHost || !dialog || !capture || !lab || !board || !chooser || !subject || !query || !fallback) return;
    const options = Array.from(chooser.options);
    const safeSetFrame = (frame: HTMLIFrameElement, src: string) => {
      if (!src) return;
      const url = new URL(src, location.origin);
      if (url.origin !== location.origin || frame.getAttribute('src') === src) return;
      frame.src = src;
    };
    const showMode = (kind: 'lab' | 'board') => {
      lab.hidden = kind !== 'lab'; board.hidden = kind !== 'board';
      const filter = document.getElementById('roomLabFilters');
      if (filter) filter.hidden = kind !== 'lab';
      labBtn?.setAttribute('aria-pressed', String(kind === 'lab'));
      boardBtn?.setAttribute('aria-pressed', String(kind === 'board'));
      const src = kind === 'lab' ? chooser.value : board.dataset.src || '';
      safeSetFrame(kind === 'lab' ? lab : board, src);
      fallback.href = src;
      fallback.hidden = !src || scopedCaptureSupported();
    };
    const updateOptions = () => {
      const words = query.value.toLowerCase().replace(/['`‘’ʻʼ]/g,'').replace(/[^a-zа-яёқғҳў0-9]+/g,' ').trim().split(' ');
      const old = chooser.value;
      for (const option of options) {
        const text = option.dataset.search || '';
        option.hidden = !((subject.value === 'all' || subject.value === option.dataset.subject) && words.every(w => text.includes(w)));
        option.disabled = option.hidden;
      }
      const next = options.find(o => o.value === old && !o.hidden) || options.find(o => !o.hidden);
      // Filtering alone must not seize or reload the teacher's current experiment.
      chooser.value = next?.value ?? '';
    };
    const share = () => {
      if (this.scopedScreen) return;
      if (this.producers.has('screen')) {
        this.setRoomToolsStatus('Oddiy ekran ulashilmoqda. Avval uni to‘xtating, keyin faqat LAB yoki doskani uzating.');
        return;
      }
      if (!scopedCaptureSupported()) {
        this.setRoomToolsStatus(scopedBrowserRequired);
        fallback.hidden = false;
        return;
      }
      void this.startScreen(capture);
    };
    const open = (kind: 'lab'|'board') => {
      if (this.roomClosed) return;
      if (!dialog.open) dialog.showModal();
      showMode(kind);
      share();
    };
    document.getElementById('btnRoomLab')?.addEventListener('click', () => open('lab'));
    document.getElementById('btnRoomBoard')?.addEventListener('click', () => open('board'));
    document.getElementById('roomLabStart')?.addEventListener('click', share);
    document.getElementById('roomLabStop')?.addEventListener('click', () => {
      void this.stopScreen(); this.setRoomToolsStatus('Uzatish to‘xtatildi. Sahna sizda ochiq qoladi.');
    });
    document.getElementById('roomLabClose')?.addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => {
      if (this.scopedScreen || this.screenPending) void this.stopScreen();
    });
    labBtn?.addEventListener('click', () => showMode('lab'));
    boardBtn?.addEventListener('click', () => showMode('board'));
    chooser.addEventListener('change', () => showMode('lab'));
    subject.addEventListener('change', updateOptions);
    query.addEventListener('input', updateOptions);
    query.addEventListener('keydown', e => {
      if (e.key === 'Enter' && chooser.value) { e.preventDefault(); showMode('lab'); }
    });
    window.addEventListener('pagehide', () => {
      if (this.scopedScreen || this.screenPending) void this.stopScreen();
    });
    this.syncMediaButtons();
  }

  private showRemoteSlide() {
    const box = document.getElementById('stageSlideBox');
    const img = document.getElementById('stageSlideImg') as HTMLImageElement | null;
    if (box && img) {
      img.src = `${this.cfg.basePath}/api/rooms/${this.cfg.roomId}/snapshot.jpg?t=${Date.now()}`;
      box.classList.remove('hidden');
      this.syncStageLayout();
    }
  }

  private hideRemoteSlide() {
    document.getElementById('stageSlideBox')?.classList.add('hidden');
    this.syncStageLayout();
  }

  public async toggleAudioOnly() {
    this.audioOnly = !this.audioOnly;
    const nextProfile = this.audioOnly ? 'ultra_lite' : 'standard';
    const sel = document.getElementById('mediaProfileSelect') as HTMLSelectElement | null;
    if (sel) sel.value = nextProfile;
    document.getElementById('stageBox')?.classList.toggle('audio-only-mode', this.audioOnly);
    this.syncAudioModeButton();
    await this.rpc('setProfile', { profile: nextProfile }).catch(() => {});
    this.refreshCameras();
  }

  private syncAudioModeButton() {
    const btn = document.getElementById('btnAudioOnly');
    if (btn) {
      btn.classList.toggle('is-on', this.audioOnly);
      syncLiveControl(btn, this.audioOnly, this.audioOnly ? '🎧 Audio rejim: Yoniq' : '🎧 Audio rejim');
    }
  }

  private async refreshLiveAttendance() {
    const box = document.getElementById('roomAttendanceBox');
    if (!box) return;
    const r = await fetch(`${this.cfg.basePath}/api/rooms/${this.cfg.roomId}/attendance-summary`)
      .then((x) => x.json())
      .catch(() => null);
    if (!r?.ok || !Array.isArray(r.attendees)) return;
    if (!r.attendees.length) {
      box.innerHTML = '<small style="color:var(--muted)">Hali talabalar qayd etilmagan.</small>';
      return;
    }
    box.innerHTML = r.attendees
      .slice(0, 30)
      .map(
        (a: any) =>
          `<div style="display:flex;justify-content:space-between;padding:4px 0;border-bottom:1px solid var(--border);font-size:12.5px"><span>${a.full_name}</span><b>${Math.round((Number(a.total_seconds) || 0) / 60)} daq</b></div>`
      )
      .join('');
  }

  public toggleSpeakerMute() {
    this.speakerMuted = !this.speakerMuted;
    this.rebalanceRemoteVolumes();
    const btn = document.getElementById('btnMuteSpeaker');
    if (btn) {
      btn.classList.toggle('is-danger', this.speakerMuted);
      syncLiveControl(btn, this.speakerMuted, this.speakerMuted ? '🔇 Ovoz o‘chiq' : '🔊 Ovoz');
    }
  }

  public async sendSnapshotFallback() {
    if (!this.cfg.isHost) return;
    if (!this.producers.has('screen') && !this.producers.has('camera')) return;
    const vid = (document.querySelector('#stageVideos video[data-media-tag="screen"]') ||
      document.querySelector('#stageVideos video.is-stage-main')) as HTMLVideoElement | null;
    if (!vid || vid.videoWidth === 0) return;
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = Math.round((vid.videoHeight / vid.videoWidth) * 640);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(vid, 0, 0, canvas.width, canvas.height);
    const b64 = canvas.toDataURL('image/jpeg', 0.65);
    await fetch(`${this.cfg.basePath}/api/rooms/${this.cfg.roomId}/snapshot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': this.cfg.csrfToken },
      body: JSON.stringify({ imageBase64: b64, legacyFallback: true })
    }).catch(() => {});
  }

  private updateSpeakingHighlight() {
    document.querySelectorAll<HTMLElement>('.roster-tile[data-roster-peer]').forEach((tile) => {
      const pid = tile.dataset.rosterPeer || '';
      const active = Boolean(pid) && (pid === this.activeSpeakerPeerId || tile.dataset.serverSpeaking === '1');
      tile.classList.toggle('is-speaking', active);
    });
  }

  private togglePin(peerId: string) {
    this.pinnedUserId = this.pinnedUserId === peerId ? '' : peerId;
    try {
      if (this.pinnedUserId) window.localStorage.setItem('hallaym:room-pin:' + this.cfg.userId + ':' + this.cfg.roomId, this.pinnedUserId);
      else window.localStorage.removeItem('hallaym:room-pin:' + this.cfg.userId + ':' + this.cfg.roomId);
    } catch {}
    this.updateStageFocus();
    this.renderParticipants(this.lastParticipants);
  }

  // Serialize subscription changes so a fast swipe cannot leak SFU consumers.
  private async refreshCameras() {
    if (!this.recvTransport || this.recvTransport.closed) return;
    if (this.refreshing) { this.refreshNeeded = true; return; }
    this.refreshing = true;
    try {
      const grid = document.getElementById('stageRosterGrid');
      const visible = new Set<string>();
      if (grid) {
        const bounds = grid.getBoundingClientRect();
        for (const el of grid.querySelectorAll<HTMLElement>('[data-user-id]')) {
          const r = el.getBoundingClientRect();
          if (r.right > bounds.left && r.left < bounds.right) visible.add(el.dataset.userId!);
        }
      }
      const wanted = new Set<string>();
      const candidates: [string, number][] = [];
      for (const [id, cam] of this.cameras) {
        if (this.audioOnly || Number(cam.userId) === this.cfg.userId) continue;
        if (cam.ownerIsHost || cam.mediaTag === 'screen') wanted.add(id);
        else candidates.push([id, String(cam.userId) === this.pinnedUserId ? 0 :
          cam.peerId === this.stagePeerId ? 1 : visible.has(String(cam.userId)) ? 2 : 3]);
      }
      const budget = this.lastParticipants.length >= 15 ? 3 : window.innerWidth < 700 ? 4 : 8;
      candidates.sort((a,b) => a[1] - b[1]).slice(0, budget).forEach(([id]) => wanted.add(id));
      for (const [id,c] of this.consumers) {
        if (c.kind !== 'video') continue;
        if (wanted.delete(c.producerId)) continue;
        this.consumers.delete(id);
        c.close();
        this.removeMediaElement(c.producerId);
        await this.rpc('releaseVideo', { consumerId: id }).catch(() => {});
      }
      for (const id of wanted) {
        if (this.refreshNeeded) break;
        if (this.cameras.has(id)) await this.consume(id).catch(() => {});
      }
    } finally {
      this.refreshing = false;
      if (this.refreshNeeded) {
        this.refreshNeeded = false;
        void this.refreshCameras();
      }
    }
  }

  private updateStageFocus() {
    const stage = document.getElementById('stageVideos');
    if (!stage) return;
    const videos = Array.from(stage.querySelectorAll<HTMLVideoElement>('video[data-media-tag="camera"]'));
    const host = videos.find(v => v.dataset.ownerRole === 'host');
    const sharing = stage.querySelector('[data-media-tag="screen"]') ||
      document.querySelector('#stageSlideBox:not(.hidden)');
    const pinned = videos.find(v => v.dataset.ownerUserId === this.pinnedUserId);
    const speaker = this.stagePeerId && videos.find(v => v.dataset.ownerPeerId === this.stagePeerId);
    const main = sharing ? host : pinned || speaker || host;
    for (const v of videos) v.classList.toggle('is-stage-main', v === main);
    stage.classList.toggle('waiting-host', !sharing && !main);
    const streams = new Map(videos.map(v => [v.dataset.ownerUserId, v.srcObject]));
    document.querySelectorAll<HTMLElement>('#stageRosterGrid [data-user-id]').forEach(tile => {
      const stream = streams.get(tile.dataset.userId);
      const wrap = tile.querySelector('.roster-avatar-wrap');
      let preview = wrap?.querySelector('video');
      if (!wrap || !stream) { preview?.remove(); return; }
      if (!preview) {
        preview = document.createElement('video');
        preview.muted = true;
        preview.playsInline = preview.autoplay = true;
        wrap.appendChild(preview);
      }
      if (preview.srcObject !== stream) {
        preview.srcObject = stream;
        preview.play().catch(() => {});
      }
    });
  }

  private makeIndPill(kind: 'mic' | 'cam', on: boolean): HTMLElement {
    const pill = document.createElement('span');
    pill.className = `ind-pill ${on ? 'is-on' : 'is-off'}`;
    pill.title = kind === 'mic'
      ? (on ? 'Mikrofon yoniq' : 'Mikrofon o‘chiq')
      : (on ? 'Kamera yoniq' : 'Kamera o‘chiq');
    if (kind === 'mic') {
      pill.innerHTML = on
        ? '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/></svg>'
        : '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="2" x2="22" y1="2" y2="22"/><path d="M18.89 13.23A7.12 7.12 0 0 0 19 12v-2"/><path d="M5 10v2a7 7 0 0 0 12 5"/><path d="M15 9.34V5a3 3 0 0 0-5.68-1.33"/><path d="M9 9v3a3 3 0 0 0 5.12 2.12"/><line x1="12" x2="12" y1="19" y2="22"/></svg>';
    } else {
      pill.innerHTML = on
        ? '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m22 8-6 4 6 4V8Z"/><rect width="14" height="12" x="2" y="6" rx="2" ry="2"/></svg>'
        : '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.66 6H14a2 2 0 0 1 2 2v2.34l1 1L22 8v8"/><path d="M16 16a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h2l10 10Z"/><line x1="2" x2="22" y1="2" y2="22"/></svg>';
    }
    return pill;
  }

  private renderParticipants(list: any[]) {
    this.lastParticipants = Array.isArray(list) ? list : [];
    const liveByUser = new Map<number, any>();
    for (const p of this.lastParticipants) {
      const uid = Number(p.userId || 0);
      if (uid > 0) liveByUser.set(uid, p);
    }

    const merged: any[] = [];
    for (const r of this.groupRoster) {
      const uid = Number(r.userId || 0);
      const live = liveByUser.get(uid);
      if (live) {
        liveByUser.delete(uid);
        merged.push({
          ...r,
          ...live,
          online: true,
          avatarUrl: live.avatarUrl || r.avatarUrl || ''
        });
      } else {
        merged.push({
          ...r,
          peerId: '',
          online: false,
          micOn: false,
          camOn: false,
          speaking: false,
          handRaised: false
        });
      }
    }
    for (const live of liveByUser.values()) {
      merged.push({ ...live, online: true });
    }
    // Guarantee instant local mic/cam indicator reflects own active producers
    const localMicOn = this.producers.has('mic');
    const localCamOn = this.producers.has('camera');
    for (const m of merged) {
      if (this.cfg.userId && Number(m.userId) === this.cfg.userId) {
        m.micOn = localMicOn || Boolean(m.micOn);
        m.camOn = localCamOn || Boolean(m.camOn);
      }
    }

    merged.sort((a, b) => {
      if (Boolean(b.isHost) !== Boolean(a.isHost)) return Number(Boolean(b.isHost)) - Number(Boolean(a.isHost));
      if (Boolean(b.handRaised) !== Boolean(a.handRaised)) return Number(Boolean(b.handRaised)) - Number(Boolean(a.handRaised));
      if (Boolean(b.online) !== Boolean(a.online)) return Number(Boolean(b.online)) - Number(Boolean(a.online));
      return String(a.fullName || '').localeCompare(String(b.fullName || ''));
    });

    const onlineCount = merged.filter((p) => p.online).length;
    const raisedCount = merged.filter((p) => p.handRaised).length;
    const badgeEl = document.getElementById('participantsRaisedBadge');
    if (badgeEl) {
      badgeEl.textContent = raisedCount > 0 ? `✋ ${raisedCount} · ${onlineCount}/${merged.length}` : `${onlineCount}/${merged.length}`;
    }

    // 1. Render Stage Visual Roster Grid (Online crisp + Offline dark shadow veil + HEMIS avatars + mic/cam indicators)
    const grid = document.getElementById('stageRosterGrid');
    if (grid) {
      const previousScroll = grid.scrollLeft;
      grid.innerHTML = '';
      for (const p of merged) {
        const tile = document.createElement('div');
        const speaking = Boolean(p.speaking) || (Boolean(p.peerId) && p.peerId === this.activeSpeakerPeerId);
        tile.className = `roster-tile ${p.online ? 'is-online' : 'is-offline'}${speaking ? ' is-speaking' : ''}${p.isHost ? ' is-host' : ''}`;
        if (p.peerId) tile.dataset.rosterPeer = p.peerId;
        tile.dataset.userId = String(p.userId);
        tile.dataset.serverSpeaking = p.speaking ? '1' : '0';

        const avWrap = document.createElement('div');
        avWrap.className = 'roster-avatar-wrap';
        const img = document.createElement('img');
        img.className = 'roster-avatar';
        img.alt = p.fullName || 'Ishtirokchi';
        img.loading = 'lazy';
        img.src = p.avatarUrl || this.initialsAvatar(p.fullName || 'T');
        img.onerror = () => {
          img.onerror = null;
          img.src = this.initialsAvatar(p.fullName || 'T');
        };
        avWrap.appendChild(img);

        if (!p.online) {
          const veil = document.createElement('div');
          veil.className = 'roster-shadow-veil';
          const lbl = document.createElement('span');
          lbl.textContent = 'Kirmagan';
          veil.appendChild(lbl);
          avWrap.appendChild(veil);
        } else if (p.handRaised) {
          const hand = document.createElement('span');
          hand.className = 'roster-hand-badge';
          hand.textContent = '✋';
          avWrap.appendChild(hand);
        }

        const indRow = document.createElement('div');
        indRow.className = 'roster-ind-row';
        indRow.appendChild(this.makeIndPill('mic', Boolean(p.micOn)));
        indRow.appendChild(this.makeIndPill('cam', Boolean(p.camOn)));
        avWrap.appendChild(indRow);
        tile.appendChild(avWrap);

        const info = document.createElement('div');
        info.className = 'roster-info';

        const nm = document.createElement('div');
        nm.className = 'roster-name';
        nm.textContent = p.fullName || 'Talaba';
        nm.title = p.fullName || '';
        info.appendChild(nm);

        const meta = document.createElement('div');
        meta.className = 'roster-meta';
        meta.textContent = p.isHost ? 'O‘qituvchi · Jonli' : p.online ? (p.handRaised ? '✋ Qo‘l ko‘tardi' : 'Jonli darsda') : 'Offlayn · Kirmagan';
        info.appendChild(meta);

        tile.appendChild(info);

        if ((p.online && p.camOn && p.peerId) || this.pinnedUserId === String(p.userId)) {
          const pin = document.createElement('button');
          pin.type = 'button';
          pin.className = 'roster-pin-btn';
          pin.textContent = this.pinnedUserId === String(p.userId) ? 'Yechish' : 'Qadash';
          pin.title = pin.textContent + ' · ' + p.fullName;
          pin.setAttribute('aria-pressed', this.pinnedUserId === String(p.userId) ? 'true' : 'false');
          pin.addEventListener('click', (event) => {
            event.stopPropagation();
            this.togglePin(String(p.userId));
          });
          tile.appendChild(pin);
        }

        grid.appendChild(tile);
      }
      grid.scrollLeft = previousScroll;
    }
    this.updateStageFocus();
    void this.refreshCameras();

    // 2. Render Right Sidebar Participants Panel
    const box = document.getElementById('participantsList');
    if (!box) return;
    box.innerHTML = '';
    for (const p of merged) {
      const row = document.createElement('div');
      row.className = `part-row ${p.online ? 'is-online' : 'is-offline'}${p.handRaised ? ' is-raised' : ''}`;

      const left = document.createElement('div');
      left.className = 'part-left';
      const miniAv = document.createElement('img');
      miniAv.className = 'part-avatar';
      miniAv.alt = p.fullName || '';
      miniAv.src = p.avatarUrl || this.initialsAvatar(p.fullName || 'T');
      miniAv.onerror = () => {
        miniAv.onerror = null;
        miniAv.src = this.initialsAvatar(p.fullName || 'T');
      };
      left.appendChild(miniAv);

      const txt = document.createElement('div');
      txt.className = 'part-text';
      const nameEl = document.createElement('div');
      nameEl.className = 'part-name';
      nameEl.textContent = `${p.fullName || 'Foydalanuvchi'}${p.handRaised ? ' ✋' : ''}`;
      const subEl = document.createElement('div');
      subEl.className = 'part-sub';
      subEl.textContent = p.online ? (p.isHost ? 'O‘qituvchi · Jonli' : 'Jonli darsda') : 'Offlayn · Kirmagan';
      txt.appendChild(nameEl);
      txt.appendChild(subEl);
      left.appendChild(txt);
      row.appendChild(left);

      const right = document.createElement('div');
      right.className = 'part-right';
      right.appendChild(this.makeIndPill('mic', Boolean(p.micOn)));
      right.appendChild(this.makeIndPill('cam', Boolean(p.camOn)));

      if (this.cfg.isHost && p.online && p.peerId && p.peerId !== this.peerId) {
        const micBtn = document.createElement('button');
        micBtn.type = 'button';
        micBtn.className = `btn btn-sm ${p.micPermitted ? 'btn-teal' : ''}`;
        micBtn.textContent = p.micPermitted ? 'Mic ✓' : 'Mic +';
        micBtn.onclick = () => this.rpc('grantPermission', { targetPeerId: p.peerId, mic: !p.micPermitted });
        const camBtn = document.createElement('button');
        camBtn.type = 'button';
        camBtn.className = `btn btn-sm ${p.cameraPermitted ? 'btn-teal' : ''}`;
        camBtn.textContent = p.cameraPermitted ? 'Kam ✓' : 'Kam +';
        camBtn.onclick = () => this.rpc('grantPermission', { targetPeerId: p.peerId, camera: !p.cameraPermitted });
        right.appendChild(micBtn);
        right.appendChild(camBtn);
      }
      row.appendChild(right);
      box.appendChild(row);
    }
    void this.refreshLiveAttendance();
    this.updateStageFocus();
  }

  private syncMediaButtons() {
    const mBtn = document.getElementById('btnMic');
    const cBtn = document.getElementById('btnCam');
    const sBtn = document.getElementById('btnScreen');
    if (mBtn) {
      const on = this.producers.has('mic');
      mBtn.classList.toggle('is-on', on);
      syncLiveControl(mBtn, on, on ? '🎤 Mikrofonni o‘chirish' : '🎤 Mikrofon');
    }
    if (cBtn) {
      const on = this.producers.has('camera');
      cBtn.classList.toggle('is-on', on);
      syncLiveControl(cBtn, on, on ? '📷 Kamerani o‘chirish' : '📷 Kamera');
    }
    if (sBtn) {
      const on = this.producers.has('screen');
      sBtn.classList.toggle('is-on', on);
      syncLiveControl(sBtn, on, on ? '🖥 To‘xtatish' : '🖥 Ekran');
    }
    const startTools = document.getElementById('roomLabStart') as HTMLButtonElement | null;
    const stopTools = document.getElementById('roomLabStop') as HTMLButtonElement | null;
    if (startTools) startTools.disabled = this.screenPending || this.scopedScreen;
    if (stopTools) stopTools.hidden = !this.scopedScreen;
    if (sBtn instanceof HTMLButtonElement) sBtn.disabled = this.screenPending;
  }

  private cleanup() {
    this.screenEpoch++;
    this.scopedScreen = false;
    (document.getElementById('roomLabTools') as HTMLDialogElement | null)?.close();
    if (this.hbTimer) clearInterval(this.hbTimer);
    if (this.acousticTimer) clearInterval(this.acousticTimer);
    for (const entry of this.producers.values()) {
      try { entry.cleanup(); entry.prod.close(); } catch {}
    }
    this.rawStreams.clear();
    for (const pid of [...this.remoteAudioStreams.keys()]) {
      this.detachRemoteAudioMonitor(pid);
    }
    this.sendTransport?.close();
    this.recvTransport?.close();
  }

  public bindControls() {
    this.bindRoomTools();
    document.getElementById('btnMic')?.addEventListener('click', () => void this.toggleMic());
    document.getElementById('btnCam')?.addEventListener('click', () => void this.toggleCamera());
    document.getElementById('btnScreen')?.addEventListener('click', () => void this.toggleScreen());
    document.getElementById('btnMuteSpeaker')?.addEventListener('click', () => this.toggleSpeakerMute());
    document.getElementById('btnAudioOnly')?.addEventListener('click', () => void this.toggleAudioOnly());

    document.getElementById('btnSlideMode')?.addEventListener('click', () => {
      const board = document.getElementById('slideBoardBar');
      if (board) syncLiveControl(document.getElementById('btnSlideMode'), !board.classList.toggle('hidden'));
      this.syncStageLayout();
    });

    const uploadSlideInp = document.getElementById('slideUploadInput') as HTMLInputElement | null;
    if (uploadSlideInp && this.cfg.isHost) {
      uploadSlideInp.addEventListener('change', () => {
        const file = uploadSlideInp.files?.[0];
        if (!file) return;
        const img = new Image();
        const url = URL.createObjectURL(file);
        img.onload = async () => {
          const maxW = 960;
          const scale = Math.min(1, maxW / Math.max(1, img.width));
          const c = document.createElement('canvas');
          c.width = Math.round(img.width * scale);
          c.height = Math.round(img.height * scale);
          const ctx = c.getContext('2d');
          ctx?.drawImage(img, 0, 0, c.width, c.height);
          URL.revokeObjectURL(url);
          const b64 = c.toDataURL('image/jpeg', 0.72);
          await fetch(`${this.cfg.basePath}/api/rooms/${this.cfg.roomId}/snapshot`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': this.cfg.csrfToken },
            body: JSON.stringify({ imageBase64: b64 })
          }).catch(() => {});
        };
        img.src = url;
      });
    }

    const wbCanvas = document.getElementById('slideCanvas') as HTMLCanvasElement | null;
    if (wbCanvas && this.cfg.isHost) {
      const ctx = wbCanvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, wbCanvas.width, wbCanvas.height);
        ctx.strokeStyle = '#0b4fd8';
        ctx.lineWidth = 3;
        ctx.lineCap = 'round';
        let drawing = false;
        const pt = (ev: PointerEvent) => {
          const rect = wbCanvas.getBoundingClientRect();
          return {
            x: ((ev.clientX - rect.left) / rect.width) * wbCanvas.width,
            y: ((ev.clientY - rect.top) / rect.height) * wbCanvas.height
          };
        };
        wbCanvas.addEventListener('pointerdown', (ev) => {
          drawing = true;
          const p = pt(ev);
          ctx.beginPath();
          ctx.moveTo(p.x, p.y);
        });
        wbCanvas.addEventListener('pointermove', (ev) => {
          if (!drawing) return;
          const p = pt(ev);
          ctx.lineTo(p.x, p.y);
          ctx.stroke();
        });
        const stopDraw = () => { drawing = false; };
        wbCanvas.addEventListener('pointerup', stopDraw);
        wbCanvas.addEventListener('pointerleave', stopDraw);

        document.getElementById('btnWbClear')?.addEventListener('click', () => {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, wbCanvas.width, wbCanvas.height);
        });
        document.getElementById('btnWbSend')?.addEventListener('click', async () => {
          const b64 = wbCanvas.toDataURL('image/jpeg', 0.72);
          await fetch(`${this.cfg.basePath}/api/rooms/${this.cfg.roomId}/snapshot`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': this.cfg.csrfToken },
            body: JSON.stringify({ imageBase64: b64 })
          }).catch(() => {});
        });
      }
    }

    document.getElementById('btnSlideClearRemote')?.addEventListener('click', async () => {
      await fetch(`${this.cfg.basePath}/api/rooms/${this.cfg.roomId}/snapshot`, {
        method: 'DELETE',
        headers: { 'X-CSRF-Token': this.cfg.csrfToken }
      }).catch(() => {});
    });

    document.getElementById('btnToggleOverlayChat')?.addEventListener('click', () => {
      const ov = document.getElementById('stageChatOverlay');
      if (ov) syncLiveControl(document.getElementById('btnToggleOverlayChat'), !ov.classList.toggle('hidden'));
    });

    let raised = false;
    document.getElementById('btnHand')?.addEventListener('click', () => {
      raised = !raised;
      void this.rpc('raiseHand', { raised });
      const b = document.getElementById('btnHand');
      if (b) {
        b.classList.toggle('is-on', raised);
        syncLiveControl(b, raised, raised ? '✋ Tushirish' : '✋ Qo‘l');
      }
    });

    document.getElementById('btnMuteAll')?.addEventListener('click', () => void this.rpc('muteAll'));
    document.getElementById('btnRecStart')?.addEventListener('click', async () => {
      const r = await fetch(`${this.cfg.basePath}/api/rooms/${this.cfg.roomId}/recording/start`, {
        method: 'POST',
        headers: { 'X-CSRF-Token': this.cfg.csrfToken }
      }).then((x) => x.json());
      alert(r.ok ? 'Dars yozib olish boshlandi' : r.message);
    });
    document.getElementById('btnRecStop')?.addEventListener('click', async () => {
      await fetch(`${this.cfg.basePath}/api/rooms/${this.cfg.roomId}/recording/stop`, {
        method: 'POST',
        headers: { 'X-CSRF-Token': this.cfg.csrfToken }
      });
      alert('Yozib olish to‘xtatildi va saqlandi');
    });

    document.getElementById('mediaProfileSelect')?.addEventListener('change', (e) => {
      const val = (e.target as HTMLSelectElement).value;
      this.audioOnly = val === 'ultra_lite';
      this.syncAudioModeButton();
      document.getElementById('stageBox')?.classList.toggle('audio-only-mode', this.audioOnly);
      void this.rpc('setProfile', { profile: val }).then(() => this.refreshCameras()).catch(() => {});
    });

    const wireChatForm = (formId: string, inputId: string, channelId?: string) => {
      document.getElementById(formId)?.addEventListener('submit', (e) => {
        e.preventDefault();
        const inp = document.getElementById(inputId) as HTMLInputElement | null;
        const ch = channelId ? (document.getElementById(channelId) as HTMLSelectElement | null) : null;
        if (!inp || !inp.value.trim()) return;
        void this.rpc('chat', { body: inp.value.trim(), channel: ch?.value || 'room_chat' });
        inp.value = '';
      });
    };
    wireChatForm('roomChatForm', 'roomChatInput', 'roomChatChannel');
    wireChatForm('overlayChatForm', 'overlayChatInput');

    if (this.cfg.isHost) {
      window.setInterval(() => void this.sendSnapshotFallback(), 8000);
    }
  }
}

const cfg = readConfig();
if (cfg) {
  const client = new LiveRoomClient(cfg);
  client.bindControls();
  void client.connect();
}
