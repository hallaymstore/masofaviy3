import assert from 'node:assert/strict';
import test from 'node:test';
import { MEDIA_PROFILES } from '../media/sfu-engine.js';
import { resourceEngine } from '../monitoring/resource-engine.js';

test('Adaptive media profiles match low-bandwidth and HD tiers', () => {
  assert.equal(MEDIA_PROFILES.ultra_lite.audioOnly, true);
  assert.ok(MEDIA_PROFILES.ultra_lite.maxBitrateBps <= 32_000);
  assert.ok(MEDIA_PROFILES.low.maxBitrateBps <= 250_000);
  assert.ok(MEDIA_PROFILES.standard.maxBitrateBps <= 450_000);
  assert.ok(MEDIA_PROFILES.high.maxBitrateBps <= 800_000);
  assert.ok(MEDIA_PROFILES.hd.maxBitrateBps <= 1_500_000);
});

test('Smart Resource Engine produces valid telemetry snapshot', async () => {
  const snap = await resourceEngine.collect();
  assert.ok(snap.cpuCores >= 1);
  assert.ok(snap.ramTotalMb > 0);
  assert.ok(['normal', 'elevated', 'congested', 'critical'].includes(snap.pressure));
  assert.ok(['hd', 'high', 'standard', 'low', 'ultra_lite'].includes(snap.recommendedVideoProfile));
});
