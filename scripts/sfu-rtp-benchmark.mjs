#!/usr/bin/env node
// Real Mediasoup SFU RTP/Transport capacity benchmark on the target host.
// Measures cold start, worker RAM/CPU, and max rooms/consumers with real SFU objects + UDP RTP injection.
import dgram from 'node:dgram';
import os from 'node:os';
import { performance } from 'node:perf_hooks';
import * as mediasoup from 'mediasoup';

const ROOMS = Number(process.argv[2] || 5);
const CONSUMERS_PER_ROOM = Number(process.argv[3] || 30);

const codecs = [
  { kind: 'audio', mimeType: 'audio/opus', clockRate: 48000, channels: 2 },
  { kind: 'video', mimeType: 'video/VP8', clockRate: 90000, parameters: {} }
];

const tBoot = performance.now();
const worker = await mediasoup.createWorker({ logLevel: 'warn' });
const bootMs = Number((performance.now() - tBoot).toFixed(1));

const routers = [];
const transports = [];
const udpSender = dgram.createSocket('udp4');
let packetsSent = 0;

try {
  for (let r = 0; r < ROOMS; r++) {
    const router = await worker.createRouter({ mediaCodecs: codecs });
    routers.push(router);

    // Simulate teacher PlainTransport injecting real RTP packets into SFU router
    const pt = await router.createPlainTransport({ listenIp: '127.0.0.1', rtcpMux: true, comedia: true });
    transports.push(pt);
    const prod = await pt.produce({
      kind: 'audio',
      rtpParameters: {
        codecs: [{ mimeType: 'audio/opus', payloadType: 111, clockRate: 48000, channels: 2 }],
        encodings: [{ ssrc: 10000 + r }]
      }
    });

    // Inject 20 real RTP packets (Opus-sized) into PlainTransport tuple port
    const rtpBuf = Buffer.alloc(64);
    rtpBuf[0] = 0x80;
    rtpBuf[1] = 111;
    rtpBuf.writeUInt32BE(10000 + r, 8);
    for (let k = 0; k < 20; k++) {
      rtpBuf.writeUInt16BE(k, 2);
      rtpBuf.writeUInt32BE(k * 960, 4);
      udpSender.send(rtpBuf, pt.tuple.localPort, '127.0.0.1');
      packetsSent++;
    }

    // Create student WebRTC receive transports & consumers
    for (let c = 0; c < CONSUMERS_PER_ROOM; c++) {
      const wt = await router.createWebRtcTransport({ listenIps: [{ ip: '127.0.0.1' }], enableUdp: true });
      transports.push(wt);
      await wt.consume({
        producerId: prod.id,
        rtpCapabilities: router.rtpCapabilities,
        paused: false
      });
    }
  }

  await new Promise((r) => setTimeout(r, 400));
  const stats = await worker.getResourceUsage();
  const memMb = Math.round(process.memoryUsage().rss / 1048576);
  console.log(JSON.stringify({
    ok: true,
    workerBootMs: bootMs,
    rooms: ROOMS,
    consumersPerRoom: CONSUMERS_PER_ROOM,
    totalConsumers: ROOMS * CONSUMERS_PER_ROOM,
    rtpPacketsInjected: packetsSent,
    nodeRssMb: memMb,
    workerUtimeMs: Math.round((stats.ru_utime || 0) / 1000),
    workerStimeMs: Math.round((stats.ru_stime || 0) / 1000),
    workerMaxRssMb: Math.round((stats.ru_maxrss || 0) / 1024),
    loadAvg: os.loadavg()
  }, null, 2));
} finally {
  udpSender.close();
  for (const t of transports) try { t.close(); } catch {}
  for (const r of routers) try { r.close(); } catch {}
  worker.close();
}
