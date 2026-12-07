import { Device } from 'mediasoup-client';
import type { RtpCapabilities, Transport } from 'mediasoup-client/lib/types';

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

  constructor(cfg: RoomConfig) {
    this.cfg = cfg;
    this.micPermitted = true;
    this.cameraPermitted = cfg.isHost;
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

  private syncStageLayout() {
    const stage = document.getElementById('stageVideos');
    if (!stage) return;
    const hasScreen = Boolean(stage.querySelector('video[data-media-tag="screen"]'));
    stage.classList.toggle('has-screen', hasScreen);
  }

  private rebalanceRemoteVolumes() {
    const audios = Array.from(document.querySelectorAll<HTMLAudioElement>('#stageVideos audio'));
    const count = Math.max(1, audios.length);
    const mixNorm = 1 / Math.sqrt(Math.min(6, count));
    const vol = Math.max(0.08, Math.min(1, mixNorm * this.duckFactor));
    for (const a of audios) {
      a.muted = this.speakerMuted;
      a.volume = vol;
    }
  }

  /**
   * Non-destructive acoustic monitor: keeps raw hardware-AEC3 mic track untouched for sendTransport.produce(),
   * while passively watching for local speech (soft speaker ducking) & acoustic howling spikes (chiyillash)
   * when nearby devices are on loudspeaker.
   */
  private async startAcousticGuard(rawStream: MediaStream, rawTrack: MediaStreamTrack): Promise<() => void> {
    if (this.acousticTimer) {
      clearInterval(this.acousticTimer);
      this.acousticTimer = null;
    }
    try {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return () => rawTrack.stop();
      const ctx = new Ctx({ sampleRate: 48000 });
      this.audioCtx = ctx;
      if (ctx.state === 'suspended') {
        await ctx.resume().catch(() => {});
      }
      const src = ctx.createMediaStreamSource(rawStream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.45;
      // Read-only tap: NEVER connect to ctx.destination so hardware AEC3 remains 100% intact
      src.connect(analyser);

      const bins = new Uint8Array(analyser.frequencyBinCount);
      const binHz = ctx.sampleRate / analyser.fftSize; // ~46.875 Hz/bin
      const lowBin = Math.floor(1500 / binHz);
      const highBin = Math.min(bins.length - 1, Math.ceil(6500 / binHz));
      let howlStreak = 0;
      let suppressUntil = 0;

      this.acousticTimer = window.setInterval(() => {
        if (rawTrack.readyState === 'ended') return;
        analyser.getByteFrequencyData(bins);

        let voiceSum = 0;
        let voiceCount = 0;
        for (let i = 4; i < lowBin; i++) {
          voiceSum += bins[i];
          voiceCount++;
        }
        const voiceAvg = voiceCount > 0 ? voiceSum / voiceCount : 0;

        let highSum = 0;
        let highMax = 0;
        for (let i = lowBin; i <= highBin; i++) {
          const v = bins[i];
          highSum += v;
          if (v > highMax) highMax = v;
        }
        const highAvg = highBin >= lowBin ? highSum / (highBin - lowBin + 1) : 0;

        // Narrowband high-Q acoustic feedback howl signature (dominant tonal peak >> surrounding band)
        const remoteActive = !this.speakerMuted && document.querySelectorAll('#stageVideos audio').length > 0;
        const isResonance = remoteActive && highMax > 158 && highMax - highAvg > 58;
        howlStreak = isResonance ? howlStreak + 1 : Math.max(0, howlStreak - 1);

        const now = Date.now();
        if (howlStreak >= 4 && now > suppressUntil) {
          suppressUntil = now + 850;
          howlStreak = 0;
          this.duckFactor = 0.12;
          this.rebalanceRemoteVolumes();
          rawTrack.enabled = false;
          window.setTimeout(() => {
            if (rawTrack.readyState === 'live') rawTrack.enabled = true;
            this.duckFactor = 0.65;
            this.rebalanceRemoteVolumes();
          }, 650);
          return;
        }

        if (now < suppressUntil) return;
        const localSpeaking = voiceAvg > 28 && rawTrack.enabled;
        const targetDuck = localSpeaking && remoteActive ? 0.42 : 1.0;
        if (Math.abs(targetDuck - this.duckFactor) > 0.05) {
          this.duckFactor = this.duckFactor + (targetDuck - this.duckFactor) * 0.5;
          this.rebalanceRemoteVolumes();
        }
      }, 80);

      return () => {
        if (this.acousticTimer) {
          clearInterval(this.acousticTimer);
          this.acousticTimer = null;
        }
        this.duckFactor = 1;
        this.rebalanceRemoteVolumes();
        rawTrack.stop();
        void ctx.close().catch(() => {});
      };
    } catch {
      return () => rawTrack.stop();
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
        this.iceServers = joinRes.iceServers?.urls?.length
          ? [{ urls: joinRes.iceServers.urls, username: joinRes.iceServers.username || undefined, credential: joinRes.iceServers.credential || undefined }]
          : [];

        await this.device.load({ routerRtpCapabilities: joinRes.routerRtpCapabilities as RtpCapabilities });
        await this.rpc('setRtpCapabilities', { rtpCapabilities: this.device.rtpCapabilities });
        await this.setupRecvTransport();
        if (this.cfg.isHost) {
          await this.setupSendTransport();
        }
        for (const pr of joinRes.existingProducers || []) {
          await this.consume(pr.producerId);
        }
        this.renderParticipants(joinRes.participants || []);
        if (joinRes.hasSlide) {
          this.showRemoteSlide();
        }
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
        await this.consume(msg.producerId);
      } else if (msg.type === 'consumerClosed' || msg.type === 'producerClosed') {
        this.removeMediaElement(msg.producerId);
        if (msg.consumerId) this.consumers.delete(msg.consumerId);
      } else if (msg.type === 'peerJoined' || msg.type === 'peerLeft' || msg.type === 'participantsUpdated') {
        this.renderParticipants(msg.participants || []);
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
      } else if (msg.type === 'slideCleared') {
        this.hideRemoteSlide();
      } else if (msg.type === 'roomClosed') {
        this.setStatus('Dars yakunlandi');
        this.cleanup();
      }
    };

    this.ws.onclose = () => {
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
  }

  private async consume(producerId: string) {
    if (!this.recvTransport) return;
    const data = await this.rpc('consume', { producerId }).catch(() => null);
    if (!data || data.peerId === this.peerId) return;

    const stage = document.getElementById('stageVideos');
    if (!stage) return;
    if (data.kind === 'video' && data.mediaTag !== 'screen') {
      const remoteVideos = stage.querySelectorAll('video[data-media-tag="camera"]:not([data-producer-id^="local-"])');
      if (remoteVideos.length >= 8) return;
    }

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
      const audio = document.createElement('audio');
      audio.autoplay = true;
      (audio as any).playsInline = true;
      audio.muted = this.speakerMuted;
      audio.dataset.producerId = producerId;
      audio.srcObject = stream;
      stage.appendChild(audio);
      this.rebalanceRemoteVolumes();
      audio.play().catch(() => {
        const unlock = () => {
          audio.play().catch(() => {});
          document.removeEventListener('click', unlock);
        };
        document.addEventListener('click', unlock, { once: true });
      });
    } else {
      const video = document.createElement('video');
      video.autoplay = true;
      video.playsInline = true;
      video.dataset.producerId = producerId;
      video.dataset.mediaTag = String(data.mediaTag || 'camera');
      video.srcObject = stream;
      stage.appendChild(video);
      this.syncStageLayout();
    }
  }

  private removeMediaElement(producerId: string) {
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
        autoGainControl: { ideal: true },
        channelCount: 1,
        sampleRate: 48000,
        ...({
          googEchoCancellation: true,
          googExperimentalEchoCancellation: true,
          googAutoGainControl: true,
          googNoiseSuppression: true,
          googExperimentalNoiseSuppression: true,
          googHighpassFilter: true,
          googTypingNoiseDetection: true,
          googAudioMirroring: false
        } as unknown as MediaTrackConstraints)
      }
    }).catch(() => navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    }));

    const rawTrack = rawStream.getAudioTracks()[0];
    const cleanup = await this.startAcousticGuard(rawStream, rawTrack);
    const prod = await this.sendTransport!.produce({
      track: rawTrack,
      codecOptions: {
        opusStereo: false,
        opusFec: true,
        opusDtx: true,
        opusMaxAverageBitrate: 32000,
        opusMaxPlaybackRate: 48000,
        opusPtime: 20
      },
      appData: { mediaTag: 'mic' }
    });
    this.producers.set('mic', { prod, cleanup });
    this.syncMediaButtons();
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
      return;
    }
    if (!this.cameraPermitted) {
      alert('Kamera yoqish uchun o‘qituvchi ruxsati kerak.');
      return;
    }
    await this.setupSendTransport();
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 854 }, height: { ideal: 480 }, frameRate: { max: 24 } }
    });
    const track = stream.getVideoTracks()[0];
    const prod = await this.sendTransport!.produce({
      track,
      encodings: [
        { maxBitrate: 180_000, scaleResolutionDownBy: 2 },
        { maxBitrate: 600_000, scaleResolutionDownBy: 1 }
      ],
      appData: { mediaTag: 'camera' }
    });
    this.producers.set('camera', { prod, cleanup: () => track.stop() });

    const stage = document.getElementById('stageVideos');
    if (stage) {
      const v = document.createElement('video');
      v.autoplay = true;
      v.muted = true;
      v.playsInline = true;
      v.dataset.producerId = 'local-cam';
      v.dataset.mediaTag = 'camera';
      v.srcObject = stream;
      stage.appendChild(v);
      this.syncStageLayout();
    }
    this.syncMediaButtons();
  }

  public async toggleScreen() {
    if (!this.cfg.isHost) return;
    const existing = this.producers.get('screen');
    if (existing) {
      await this.rpc('closeProducer', { producerId: existing.prod.id }).catch(() => {});
      existing.cleanup();
      existing.prod.close();
      this.producers.delete('screen');
      this.removeMediaElement('local-screen');
      this.syncMediaButtons();
      return;
    }
    await this.setupSendTransport();
    // Request display media without mic-echo loop (screen audio disabled by default unless needed)
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 15, max: 24 } },
      audio: false
    });
    const vTrack = stream.getVideoTracks()[0];
    const prod = await this.sendTransport!.produce({ track: vTrack, appData: { mediaTag: 'screen' } });
    this.producers.set('screen', { prod, cleanup: () => vTrack.stop() });

    const stage = document.getElementById('stageVideos');
    if (stage) {
      const v = document.createElement('video');
      v.autoplay = true;
      v.muted = true;
      v.playsInline = true;
      v.dataset.producerId = 'local-screen';
      v.dataset.mediaTag = 'screen';
      v.srcObject = stream;
      stage.appendChild(v);
      this.syncStageLayout();
    }

    vTrack.onended = () => {
      if (this.producers.has('screen')) void this.toggleScreen();
    };
    this.syncMediaButtons();
  }

  private showRemoteSlide() {
    const box = document.getElementById('stageSlideBox');
    const img = document.getElementById('stageSlideImg') as HTMLImageElement | null;
    if (box && img) {
      img.src = `${this.cfg.basePath}/api/rooms/${this.cfg.roomId}/snapshot.jpg?t=${Date.now()}`;
      box.classList.remove('hidden');
    }
  }

  private hideRemoteSlide() {
    document.getElementById('stageSlideBox')?.classList.add('hidden');
  }

  public async toggleAudioOnly() {
    this.audioOnly = !this.audioOnly;
    const nextProfile = this.audioOnly ? 'ultra_lite' : 'standard';
    const sel = document.getElementById('mediaProfileSelect') as HTMLSelectElement | null;
    if (sel) sel.value = nextProfile;
    document.getElementById('stageBox')?.classList.toggle('audio-only-mode', this.audioOnly);
    const btn = document.getElementById('btnAudioOnly');
    if (btn) {
      btn.classList.toggle('is-on', this.audioOnly);
      btn.textContent = this.audioOnly ? '🎧 Audio rejim: Yoniq' : '🎧 Audio rejim';
    }
    await this.rpc('setProfile', { profile: nextProfile }).catch(() => {});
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
      btn.textContent = this.speakerMuted ? '🔇 Ovoz o‘chiq' : '🔊 Ovoz';
    }
  }

  public toggleFullscreen() {
    const stageBox = document.getElementById('stageBox');
    if (!stageBox) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else {
      void stageBox.requestFullscreen?.();
    }
  }

  public async sendSnapshotFallback() {
    if (!this.cfg.isHost) return;
    const vid = (document.querySelector('#stageVideos video[data-media-tag="screen"]') ||
      document.querySelector('#stageVideos video')) as HTMLVideoElement | null;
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
      body: JSON.stringify({ imageBase64: b64 })
    }).catch(() => {});
  }

  private renderParticipants(list: any[]) {
    const box = document.getElementById('participantsList');
    if (!box) return;
    box.innerHTML = '';
    // Put raised hands at top so teacher immediately notices them
    const sorted = [...list].sort((a, b) => Number(Boolean(b.handRaised)) - Number(Boolean(a.handRaised)));
    const raisedCount = sorted.filter((p) => p.handRaised).length;
    const badgeEl = document.getElementById('participantsRaisedBadge');
    if (badgeEl) {
      badgeEl.textContent = raisedCount > 0 ? `✋ ${raisedCount}` : `${sorted.length}`;
    }
    for (const p of sorted) {
      const row = document.createElement('div');
      row.style.cssText = `display:flex;justify-content:space-between;align-items:center;padding:6px 4px;border-bottom:1px solid var(--border);gap:6px;${p.handRaised ? 'background:var(--warn-soft);border-radius:6px' : ''}`;
      const left = document.createElement('span');
      left.style.fontSize = '13px';
      left.textContent = `${p.fullName} (${p.role})${p.handRaised ? ' ✋ Qo‘l ko‘tardi' : ''}`;
      row.appendChild(left);

      if (this.cfg.isHost && p.peerId !== this.peerId) {
        const btns = document.createElement('div');
        btns.style.cssText = 'display:flex;gap:4px;flex-shrink:0';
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
        btns.appendChild(micBtn);
        btns.appendChild(camBtn);
        row.appendChild(btns);
      }
      box.appendChild(row);
    }
    void this.refreshLiveAttendance();
  }

  private syncMediaButtons() {
    const mBtn = document.getElementById('btnMic');
    const cBtn = document.getElementById('btnCam');
    const sBtn = document.getElementById('btnScreen');
    if (mBtn) {
      const on = this.producers.has('mic');
      mBtn.classList.toggle('is-on', on);
      mBtn.textContent = on ? '🎤 O‘chirish' : '🎤 Mic';
    }
    if (cBtn) {
      const on = this.producers.has('camera');
      cBtn.classList.toggle('is-on', on);
      cBtn.textContent = on ? '📷 O‘chirish' : '📷 Kamera';
    }
    if (sBtn) {
      const on = this.producers.has('screen');
      sBtn.classList.toggle('is-on', on);
      sBtn.textContent = on ? '🖥 To‘xtatish' : '🖥 Ekran';
    }
  }

  private cleanup() {
    if (this.hbTimer) clearInterval(this.hbTimer);
    if (this.acousticTimer) clearInterval(this.acousticTimer);
    for (const entry of this.producers.values()) {
      try { entry.cleanup(); entry.prod.close(); } catch {}
    }
    this.rawStreams.clear();
    this.sendTransport?.close();
    this.recvTransport?.close();
  }

  public bindControls() {
    document.getElementById('btnMic')?.addEventListener('click', () => void this.toggleMic());
    document.getElementById('btnCam')?.addEventListener('click', () => void this.toggleCamera());
    document.getElementById('btnScreen')?.addEventListener('click', () => void this.toggleScreen());
    document.getElementById('btnMuteSpeaker')?.addEventListener('click', () => this.toggleSpeakerMute());
    document.getElementById('btnAudioOnly')?.addEventListener('click', () => void this.toggleAudioOnly());
    document.getElementById('btnFullscreen')?.addEventListener('click', () => this.toggleFullscreen());

    document.getElementById('btnSlideMode')?.addEventListener('click', () => {
      document.getElementById('slideBoardBar')?.classList.toggle('hidden');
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
      if (ov) ov.classList.toggle('hidden');
    });

    let raised = false;
    document.getElementById('btnHand')?.addEventListener('click', () => {
      raised = !raised;
      void this.rpc('raiseHand', { raised });
      const b = document.getElementById('btnHand');
      if (b) {
        b.classList.toggle('is-on', raised);
        b.textContent = raised ? '✋ Tushirish' : '✋ Qo‘l';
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
      void this.rpc('setProfile', { profile: val });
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
