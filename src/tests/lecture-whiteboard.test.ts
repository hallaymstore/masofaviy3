import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createContext, runInContext } from 'node:vm';

type Point = { x: number; y: number };
type Geometry = { clipped(a: Point, b: Point, ray: boolean, width: number, height: number): { start: Point; end: Point } | null; measure(a: Point, b: Point): number };
const sandbox = createContext({ module: { exports: {} } });
runInContext(readFileSync('public/js/lecture-whiteboard.js', 'utf8'), sandbox);
const geometry = sandbox.module.exports as Geometry;

test('an infinite line extends in both directions and clips to its rectangle', () => {
  const line = geometry.clipped({ x: 20, y: 30 }, { x: 30, y: 40 }, false, 100, 80);
  assert.equal(line?.start.x, 0);
  assert.equal(line?.start.y, 10);
  assert.equal(line?.end.x, 70);
  assert.equal(line?.end.y, 80);
  const vertical = geometry.clipped({ x: 55, y: 25 }, { x: 55, y: 15 }, false, 100, 80);
  assert.equal(vertical?.start.y, 80);
  assert.equal(vertical?.end.y, 0);
  assert.equal(geometry.clipped({ x: 1, y: 1 }, { x: 1, y: 1 }, false, 100, 80), null);
});

test('ray starts at its anchor, extends only forward, and handles the boundary', () => {
  const ray = geometry.clipped({ x: 25, y: 25 }, { x: 20, y: 25 }, true, 100, 80);
  assert.equal(ray?.start.x, 25);
  assert.equal(ray?.end.x, 0);
  assert.equal(ray?.end.y, 25);
  assert.equal(geometry.clipped({ x: 0, y: 10 }, { x: -10, y: 10 }, true, 100, 80), null);
});

test('measurement uses Euclidean distance and one unit per math square', () => {
  assert.equal(geometry.measure({ x: 0, y: 0 }, { x: 75, y: 100 }), 5);
  assert.equal(geometry.measure({ x: 100, y: 100 }, { x: 100, y: 100 }), 0);
});
