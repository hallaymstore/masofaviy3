import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { test } from 'node:test';
import { recommendTopicSimulation, topicSimulationKey } from '../web/topic-simulation-registry.js';

test('titles map to reviewed course simulations, not arbitrary executable components', () => {
  assert.equal(recommendTopicSimulation('Keyns xochi va fiskal siyosat'), 'keynesian-cross');
  assert.equal(recommendTopicSimulation('Yorug‘lik interferensiyasi'), 'interference');
  assert.equal(recommendTopicSimulation('Bozor muvozanati'), 'market-equilibrium');
  assert.equal(recommendTopicSimulation('Tanlama usuli'), 'sampling-mean');
  assert.equal(recommendTopicSimulation('Moliya asoslari'), null);
  for (const input of ['__proto__', 'constructor', '<script>', 'arbitrary-gemini-code', ['interference']]) {
    assert.equal(topicSimulationKey(input), null);
  }
});

test('Keynes equilibrium identity and sampling mean use reviewed deterministic models', () => {
  const code = readFileSync('public/js/topic-simulations.js', 'utf8');
  const context = createContext({ module: { exports: {} } });
  runInContext(code, context);
  const m = context.module.exports;
  const equilibrium = m.keynes(30, 60, 75);
  assert.equal(equilibrium.equilibrium, 75);
  assert.equal(equilibrium.planned, 75);
  assert.equal(equilibrium.multiplier, 2.5);
  assert.equal(m.keynes(80, 85, 0).equilibrium.toFixed(2), '533.33');
  let step = 0;
  const result = m.observe(600, () => (step++ % 6 + 0.01) / 6);
  assert.equal(result.mean, 3.5);
  assert.deepEqual(Array.from(result.counts), [100,100,100,100,100,100]);
});
