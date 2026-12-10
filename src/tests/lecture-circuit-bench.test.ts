import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

type Bench = {
  validLink(a: string,b: string): string | null;
  calculate(v: number, r: number, closed: boolean, connected: string[]): {complete: boolean; flows:boolean; loadVolts:number|null; amps:number; watts:number};
};
const window = {} as { HallaymCircuitBench: Bench };
vm.runInNewContext(readFileSync(new URL('../../public/js/lecture-circuit-bench.js',import.meta.url),'utf8'),{window});
const bench=window.HallaymCircuitBench;
const full=['feed','load','return'];

test('circuit connections are directional for labels, not for physical port selection',()=>{
  assert.equal(bench.validLink('lamp-in','switch-out'),'load');
  assert.equal(bench.validLink('battery-plus','battery-minus'),null);
  assert.equal(bench.validLink('lamp-in','lamp-in'),null);
});
test('current and power are zero with missing wires or an open switch',()=>{
  assert.equal(bench.calculate(6,30,true,['feed','return']).amps,0);
  assert.equal(bench.calculate(6,30,true,['feed','return']).loadVolts,null);
  assert.equal(bench.calculate(6,30,false,full).watts,0);
  assert.equal(bench.calculate(6,30,false,full).loadVolts,0);
});
test('Ohm law, load voltage and power remain consistent as resistance changes',()=>{
  const a=bench.calculate(6,30,true,full), b=bench.calculate(6,60,true,full);
  assert.equal(a.flows,true);
  assert.equal(a.loadVolts,6);
  assert.equal(a.amps,b.amps*2);
  assert.ok(Math.abs(a.watts-1.2)<1e-12);
  assert.ok(Math.abs(b.watts-0.6)<1e-12);
});
