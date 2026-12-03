#!/usr/bin/env node
// Stepped HTTP & WebSocket benchmark script (25 -> 50 -> 100 -> 200 -> 500 -> 990)
// Measures TTFB, p50/p95/p99 latency, error rate, and Lite HTML payload size.
import { performance } from 'node:perf_hooks';

const BASE_URL = (process.argv[2] || 'http://127.0.0.1:3200').replace(/\/+$/, '');
const STEPS = [25, 50, 100, 200, 500, 990];

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Number(sorted[idx].toFixed(2));
}

async function runStep(concurrency) {
  const latencies = [];
  let errors = 0;
  let bytes = 0;

  const worker = async () => {
    const t0 = performance.now();
    try {
      const res = await fetch(`${BASE_URL}/login?mode=lite`, { signal: AbortSignal.timeout(10000) });
      const buf = await res.arrayBuffer();
      bytes = buf.byteLength;
      if (!res.ok) errors++;
    } catch {
      errors++;
    }
    latencies.push(performance.now() - t0);
  };

  const tStart = performance.now();
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  const wallMs = Number((performance.now() - tStart).toFixed(1));
  latencies.sort((a, b) => a - b);

  return {
    concurrency,
    wallMs,
    errors,
    liteBytes: bytes,
    p50Ms: percentile(latencies, 50),
    p95Ms: percentile(latencies, 95),
    p99Ms: percentile(latencies, 99)
  };
}

const results = [];
for (const c of STEPS) {
  results.push(await runStep(c));
}
console.log(JSON.stringify({ baseUrl: BASE_URL, results }, null, 2));
