import fs from 'node:fs/promises';
import os from 'node:os';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { config } from '../config.js';
import { checkDbHealth } from '../db/pool.js';

export type ResourcePressureLevel = 'normal' | 'elevated' | 'congested' | 'critical';

export interface ResourceSnapshot {
  timestamp: string;
  cpuPercent: number;
  cpuCores: number;
  loadAvg: number[];
  ramTotalMb: number;
  ramUsedMb: number;
  ramPercent: number;
  swapTotalMb: number;
  swapUsedMb: number;
  swapPercent: number;
  diskTotalGb: number;
  diskUsedGb: number;
  diskFreeGb: number;
  diskPercent: number;
  storageDirBytes: number;
  eventLoopLagMs: number;
  dbOk: boolean;
  dbLatencyMs: number;
  activeWsConnections: number;
  sfu: {
    workers: number;
    routers: number;
    transports: number;
    producers: number;
    consumers: number;
  };
  media: {
    avgPacketLossPct: number;
    avgRttMs: number;
    turnAllocationsEstimate: number;
  };
  pressure: ResourcePressureLevel;
  recommendedVideoProfile: 'hd' | 'high' | 'standard' | 'low' | 'ultra_lite';
  admissionAllowed: boolean;
  suggestAudioOnly: boolean;
  pauseNonEssentialConsumers: boolean;
}

class SmartResourceEngine {
  private prevCpuIdle = 0;
  private prevCpuTotal = 0;
  private loopMonitor = monitorEventLoopDelay({ resolution: 20 });
  private timer: NodeJS.Timeout | null = null;
  private lastLevel: ResourcePressureLevel = 'normal';
  private lastLevelChangedAt = Date.now();
  private highSamples = 0;
  private lowSamples = 0;

  private wsCountProvider: () => number = () => 0;
  private sfuStatsProvider: () => {
    workers: number;
    routers: number;
    transports: number;
    producers: number;
    consumers: number;
    avgPacketLossPct: number;
    avgRttMs: number;
    turnAllocationsEstimate: number;
  } = () => ({
    workers: 0,
    routers: 0,
    transports: 0,
    producers: 0,
    consumers: 0,
    avgPacketLossPct: 0,
    avgRttMs: 0,
    turnAllocationsEstimate: 0
  });

  private latest: ResourceSnapshot;

  constructor() {
    this.sampleCpu();
    this.latest = {
      timestamp: new Date().toISOString(),
      cpuPercent: 0,
      cpuCores: os.cpus().length,
      loadAvg: [0, 0, 0],
      ramTotalMb: Math.round(os.totalmem() / 1048576),
      ramUsedMb: Math.round((os.totalmem() - os.freemem()) / 1048576),
      ramPercent: 0,
      swapTotalMb: 0,
      swapUsedMb: 0,
      swapPercent: 0,
      diskTotalGb: 0,
      diskUsedGb: 0,
      diskFreeGb: 0,
      diskPercent: 0,
      storageDirBytes: 0,
      eventLoopLagMs: 0,
      dbOk: true,
      dbLatencyMs: 0,
      activeWsConnections: 0,
      sfu: { workers: 0, routers: 0, transports: 0, producers: 0, consumers: 0 },
      media: { avgPacketLossPct: 0, avgRttMs: 0, turnAllocationsEstimate: 0 },
      pressure: 'normal',
      recommendedVideoProfile: 'standard',
      admissionAllowed: true,
      suggestAudioOnly: false,
      pauseNonEssentialConsumers: false
    };
  }

  public bindProviders(opts: {
    wsCount?: () => number;
    sfuStats?: () => {
      workers: number;
      routers: number;
      transports: number;
      producers: number;
      consumers: number;
      avgPacketLossPct: number;
      avgRttMs: number;
      turnAllocationsEstimate: number;
    };
  }): void {
    if (opts.wsCount) this.wsCountProvider = opts.wsCount;
    if (opts.sfuStats) this.sfuStatsProvider = opts.sfuStats;
  }

  public start(intervalMs = 5000): void {
    if (this.timer) return;
    this.loopMonitor.enable();
    void this.collect();
    this.timer = setInterval(() => {
      void this.collect();
    }, intervalMs);
    this.timer.unref();
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    try {
      this.loopMonitor.disable();
    } catch {
      // ignore
    }
  }

  public getSnapshot(): ResourceSnapshot {
    return this.latest;
  }

  private sampleCpu(): number {
    const cpus = os.cpus();
    let idle = 0;
    let total = 0;
    for (const c of cpus) {
      idle += c.times.idle;
      total += c.times.user + c.times.nice + c.times.sys + c.times.irq + c.times.idle;
    }
    const dIdle = idle - this.prevCpuIdle;
    const dTotal = total - this.prevCpuTotal;
    this.prevCpuIdle = idle;
    this.prevCpuTotal = total;
    if (dTotal <= 0) return 0;
    return Number(Math.max(0, Math.min(100, (1 - dIdle / dTotal) * 100)).toFixed(1));
  }

  private async readMemAndSwap(): Promise<{ ramUsedMb: number; ramTotalMb: number; ramPercent: number; swapTotalMb: number; swapUsedMb: number; swapPercent: number }> {
    const totalMem = os.totalmem();
    let availMem = os.freemem();
    let swapTotalKb = 0;
    let swapFreeKb = 0;
    try {
      const txt = await fs.readFile('/proc/meminfo', 'utf8');
      const availMatch = txt.match(/^MemAvailable:\s+(\d+)\s+kB/m);
      if (availMatch) availMem = Number(availMatch[1]) * 1024;
      const stMatch = txt.match(/^SwapTotal:\s+(\d+)\s+kB/m);
      const sfMatch = txt.match(/^SwapFree:\s+(\d+)\s+kB/m);
      if (stMatch) swapTotalKb = Number(stMatch[1]);
      if (sfMatch) swapFreeKb = Number(sfMatch[1]);
    } catch {
      // non-Linux fallback
    }
    const ramTotalMb = Math.round(totalMem / 1048576);
    const ramUsedMb = Math.max(0, Math.round((totalMem - availMem) / 1048576));
    const ramPercent = ramTotalMb > 0 ? Number(((ramUsedMb / ramTotalMb) * 100).toFixed(1)) : 0;
    const swapTotalMb = Math.round(swapTotalKb / 1024);
    const swapUsedMb = Math.max(0, Math.round((swapTotalKb - swapFreeKb) / 1024));
    const swapPercent = swapTotalMb > 0 ? Number(((swapUsedMb / swapTotalMb) * 100).toFixed(1)) : 0;
    return { ramUsedMb, ramTotalMb, ramPercent, swapTotalMb, swapUsedMb, swapPercent };
  }

  private async readDisk(): Promise<{ diskTotalGb: number; diskUsedGb: number; diskFreeGb: number; diskPercent: number }> {
    try {
      await fs.mkdir(config.storageRoot, { recursive: true });
      const st = await fs.statfs(config.storageRoot);
      const total = st.blocks * st.bsize;
      const free = st.bavail * st.bsize;
      const used = Math.max(0, total - st.bfree * st.bsize);
      const gb = 1024 * 1024 * 1024;
      return {
        diskTotalGb: Number((total / gb).toFixed(2)),
        diskUsedGb: Number((used / gb).toFixed(2)),
        diskFreeGb: Number((free / gb).toFixed(2)),
        diskPercent: total > 0 ? Number(((used / total) * 100).toFixed(1)) : 0
      };
    } catch {
      return { diskTotalGb: 0, diskUsedGb: 0, diskFreeGb: 0, diskPercent: 0 };
    }
  }

  public async collect(): Promise<ResourceSnapshot> {
    const cpuPercent = this.sampleCpu();
    const [mem, disk, db] = await Promise.all([this.readMemAndSwap(), this.readDisk(), checkDbHealth()]);
    const lagNs = this.loopMonitor.percentile(95);
    this.loopMonitor.reset();
    const eventLoopLagMs = Number((lagNs / 1e6).toFixed(2));
    const sfuRaw = this.sfuStatsProvider();

    // Hysteresis + 30s cooldown to avoid rapid quality oscillations
    const now = Date.now();
    const cooldownMs = 30000;
    let target: ResourcePressureLevel = this.lastLevel;

    if (cpuPercent >= 88 || mem.ramPercent >= 90 || eventLoopLagMs >= 150) {
      this.highSamples++;
      this.lowSamples = 0;
      if (this.highSamples >= 2) target = 'critical';
    } else if (cpuPercent >= 74 || mem.ramPercent >= 80 || sfuRaw.avgPacketLossPct >= 5) {
      this.highSamples++;
      this.lowSamples = 0;
      if (this.highSamples >= 2 && (this.lastLevel === 'normal' || this.lastLevel === 'elevated')) {
        target = 'congested';
      } else if (this.lastLevel === 'critical' && now - this.lastLevelChangedAt > cooldownMs) {
        target = 'congested';
      }
    } else if (cpuPercent >= 55 || mem.ramPercent >= 68) {
      if (this.lastLevel === 'normal') {
        target = 'elevated';
      } else if ((this.lastLevel === 'congested' || this.lastLevel === 'critical') && now - this.lastLevelChangedAt > cooldownMs) {
        target = 'elevated';
      }
      this.highSamples = 0;
      this.lowSamples = 0;
    } else {
      this.highSamples = 0;
      this.lowSamples++;
      if (this.lastLevel !== 'normal' && this.lowSamples >= 3 && now - this.lastLevelChangedAt > cooldownMs) {
        target = 'normal';
      }
    }

    if (target !== this.lastLevel) {
      this.lastLevel = target;
      this.lastLevelChangedAt = now;
    }

    const recommendedVideoProfile: ResourceSnapshot['recommendedVideoProfile'] =
      target === 'critical'
        ? 'ultra_lite'
        : target === 'congested'
        ? 'low'
        : target === 'elevated'
        ? 'standard'
        : 'high';

    this.latest = {
      timestamp: new Date().toISOString(),
      cpuPercent,
      cpuCores: os.cpus().length,
      loadAvg: os.loadavg().map((x) => Number(x.toFixed(2))),
      ...mem,
      ...disk,
      storageDirBytes: 0,
      eventLoopLagMs,
      dbOk: db.ok,
      dbLatencyMs: db.latencyMs,
      activeWsConnections: this.wsCountProvider(),
      sfu: {
        workers: sfuRaw.workers,
        routers: sfuRaw.routers,
        transports: sfuRaw.transports,
        producers: sfuRaw.producers,
        consumers: sfuRaw.consumers
      },
      media: {
        avgPacketLossPct: sfuRaw.avgPacketLossPct,
        avgRttMs: sfuRaw.avgRttMs,
        turnAllocationsEstimate: sfuRaw.turnAllocationsEstimate
      },
      pressure: target,
      recommendedVideoProfile,
      admissionAllowed: target !== 'critical',
      suggestAudioOnly: target === 'critical',
      pauseNonEssentialConsumers: target === 'critical' || target === 'congested'
    };

    return this.latest;
  }
}

export const resourceEngine = new SmartResourceEngine();
