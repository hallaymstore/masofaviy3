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
  private peerId = '';
  private micPermitted = false;
  private cameraPermitted = false;
  private hbTimer: number | null = null;
  private reconnectDelay = 1500;
  private iceServers: RTCIceServer[] = [];

  constructor(cfg: RoomConfig) {
    this.cfg = cfg;
    this.micPermitted = cfg.isHost;
    this.cameraPermitted = cfg.isHost;
  }

  private setStatus(text: string) {
    const el = document.getElementById('rtcStatusBadge');
    if (el) el.textContent = text;
  }

  private appendChat(sender: string, body: string, channel = 'room_chat') {
    const log = document.getElementById('roomChatLog');
    if (!log) return;
    const div = document.createElement('div');
    div.style.marginBottom = '6px';
    const b = document.createElement('b');
    b.textContent = (channel === 'room_qa' ? '[Savol] ' : '') + sender + ': ';
    const span = document.createElement('span');
    span.textContent = body;
    div.appendChild(b);
    div.appendChild(span);
    log.appendChild(div);
    log.scrollTop = log.scrollHeight;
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
        this.setStatus('Ulangan (WebRTC)');

        if (this.hbTimer) clearInterval(this.hbTimer);
        this.hbTimer = window.setInterval(() => {
          this.rpc('heartbeat', { activityAck: document.visibilityState === 'visible' }).catch(() => {});
        }, 30000);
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
      } else if (msg.type === 'consumerClosed') {
        this.removeMediaElement(msg.producerId);
        this.consumers.delete(msg.consumerId);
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
    if (!data) return;
    const consumer = await this.recvTransport.consume({
      id: data.consumerId,
      producerId: data.producerId,
      kind: data.kind,
      rtpParameters: data.rtpParameters
    });
    this.consumers.set(consumer.id, consumer);
    await this.rpc('resumeConsumer', { consumerId: consumer.id });

    const stage = document.getElementById('stageVideos');
    if (!stage) return;

    const stream = new MediaStream([consumer.track]);
    if (consumer.kind === 'audio') {
      const audio = document.createElement('audio');
      audio.autoplay = true;
      audio.dataset.producerId = producerId;
      audio.srcObject = stream;
      stage.appendChild(audio);
    } else {
      const video = document.createElement('video');
      video.autoplay = true;
      video.playsInline = true;
      video.dataset.producerId = producerId;
      video.srcObject = stream;
      stage.appendChild(video);
    }
  }

  private removeMediaElement(producerId: string) {
    document.querySelectorAll(`[data-producer-id="${producerId}"]`).forEach((el) => el.remove());
  }

  public async toggleMic() {
    const existing = this.producers.get('mic');
    if (existing) {
      await this.rpc('closeProducer', { producerId: existing.id });
      existing.track.stop();
      existing.close();
      this.producers.delete('mic');
      this.syncMediaButtons();
      return;
    }
    if (!this.micPermitted) {
      alert('Mikrofon yoqish uchun o‘qituvchi ruxsati kerak. "Qo‘l ko‘tarish" tugmasini bosing.');
      return;
    }
    await this.setupSendTransport();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    });
    const track = stream.getAudioTracks()[0];
    const prod = await this.sendTransport!.produce({ track, appData: { mediaTag: 'mic' } });
    this.producers.set('mic', prod);
    this.syncMediaButtons();
  }

  public async toggleCamera() {
    const existing = this.producers.get('camera');
    if (existing) {
      await this.rpc('closeProducer', { producerId: existing.id });
      existing.track.stop();
      existing.close();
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
    this.producers.set('camera', prod);
    const stage = document.getElementById('stageVideos');
    if (stage) {
      const v = document.createElement('video');
      v.autoplay = true;
      v.muted = true;
      v.playsInline = true;
      v.dataset.producerId = 'local-cam';
      v.srcObject = stream;
      stage.appendChild(v);
    }
    this.syncMediaButtons();
  }

  public async toggleScreen() {
    if (!this.cfg.isHost) return;
    const existing = this.producers.get('screen');
    if (existing) {
      await this.rpc('closeProducer', { producerId: existing.id });
      existing.track.stop();
      existing.close();
      this.producers.delete('screen');
      this.syncMediaButtons();
      return;
    }
    await this.setupSendTransport();
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 15 }, audio: true });
    const vTrack = stream.getVideoTracks()[0];
    const prod = await this.sendTransport!.produce({ track: vTrack, appData: { mediaTag: 'screen' } });
    this.producers.set('screen', prod);
    vTrack.onended = () => {
      if (this.producers.has('screen')) void this.toggleScreen();
    };
    this.syncMediaButtons();
  }

  public async sendSnapshotFallback() {
    if (!this.cfg.isHost) return;
    const vid = document.querySelector('#stageVideos video') as HTMLVideoElement | null;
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
    for (const p of list) {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-bottom:1px solid var(--border);gap:6px';
      const left = document.createElement('span');
      left.textContent = `${p.fullName} (${p.role})${p.handRaised ? ' ✋' : ''}`;
      row.appendChild(left);

      if (this.cfg.isHost && p.peerId !== this.peerId) {
        const btns = document.createElement('div');
        const micBtn = document.createElement('button');
        micBtn.type = 'button';
        micBtn.className = 'btn btn-sm';
        micBtn.textContent = p.micPermitted ? 'Mic -' : 'Mic +';
        micBtn.onclick = () => this.rpc('grantPermission', { targetPeerId: p.peerId, mic: !p.micPermitted });
        btns.appendChild(micBtn);
        row.appendChild(btns);
      }
      box.appendChild(row);
    }
  }

  private syncMediaButtons() {
    const mBtn = document.getElementById('btnMic');
    const cBtn = document.getElementById('btnCam');
    const sBtn = document.getElementById('btnScreen');
    if (mBtn) mBtn.textContent = this.producers.has('mic') ? 'Mikrofonni o‘chirish' : 'Mikrofon';
    if (cBtn) cBtn.textContent = this.producers.has('camera') ? 'Kamerani o‘chirish' : 'Kamera';
    if (sBtn) sBtn.textContent = this.producers.has('screen') ? 'Ekranni to‘xtatish' : 'Ekran ulashish';
  }

  private cleanup() {
    if (this.hbTimer) clearInterval(this.hbTimer);
    for (const pr of this.producers.values()) {
      try { pr.track?.stop(); pr.close(); } catch {}
    }
    this.sendTransport?.close();
    this.recvTransport?.close();
  }

  public bindControls() {
    document.getElementById('btnMic')?.addEventListener('click', () => void this.toggleMic());
    document.getElementById('btnCam')?.addEventListener('click', () => void this.toggleCamera());
    document.getElementById('btnScreen')?.addEventListener('click', () => void this.toggleScreen());

    let raised = false;
    document.getElementById('btnHand')?.addEventListener('click', () => {
      raised = !raised;
      void this.rpc('raiseHand', { raised });
      const b = document.getElementById('btnHand');
      if (b) b.textContent = raised ? 'Qo‘lni tushirish' : 'Qo‘l ko‘tarish';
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
      alert('Yozib olish to‘xtatildi');
    });

    document.getElementById('mediaProfileSelect')?.addEventListener('change', (e) => {
      const val = (e.target as HTMLSelectElement).value;
      void this.rpc('setProfile', { profile: val });
    });

    document.getElementById('roomChatForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const inp = document.getElementById('roomChatInput') as HTMLInputElement | null;
      const ch = document.getElementById('roomChatChannel') as HTMLSelectElement | null;
      if (!inp || !inp.value.trim()) return;
      void this.rpc('chat', { body: inp.value.trim(), channel: ch?.value || 'room_chat' });
      inp.value = '';
    });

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
