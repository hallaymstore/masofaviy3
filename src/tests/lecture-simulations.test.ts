import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const context = {};
vm.runInNewContext(readFileSync(new URL('../../public/js/lecture-simulations.js', import.meta.url), 'utf8'), {window: context});
const { optics, market } = (context as {HallaymLectureSimulations: {
  optics: (wavelength: number, slit: number, distance: number) => { spacingMM: number; intensity: (position: number) => number };
  market: (demand: number, cost: number, tax: number, price: number) => {
     q: number; price: number | null; sellerPrice: number | null; shortage: number
  };
}}).HallaymLectureSimulations;

test('Young model sees symmetric intensities, correct peak and dark fringe', () => {
  const model = optics(550, 0.5, 1);
  assert.ok(Math.abs(model.spacingMM - 1.1) < 1e-9);
  assert.equal(model.intensity(0), 1);
  assert.equal(model.intensity(1.2), model.intensity(-1.2));
  assert.ok(model.intensity(model.spacingMM/2) < 1e-8);
  assert.ok(model.intensity(model.spacingMM) > 0.9);
  assert.ok(optics(550,0.5,2).spacingMM > model.spacingMM);
  assert.ok(optics(550,0.6,1).spacingMM < model.spacingMM);
});

test('market equilibrium, tax wedge, shortages and no-trade corner', () => {
  const before = market(86,19,0,20);
  const after = market(86,19,12,75);
  assert.ok(before.q > after.q);
  assert.ok(before.shortage > 0 && after.shortage < 0);
  assert.equal(after.price! - after.sellerPrice!, 12);
  assert.ok(Math.abs((86 - after.q) - (19 + 12 + 0.6*after.q)) < 1e-9);
  assert.equal(market(40,60,25,30).price,null);
  assert.equal(market(40,60,25,30).q,0);
});
