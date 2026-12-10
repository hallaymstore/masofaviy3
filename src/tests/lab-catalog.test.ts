import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LAB_ENTRIES, labCategory, labEntry, labSearchMatches, normalizeLabSearch } from '../web/lab-catalog.js';

test('catalog has unique, curated local experiments and closed IDs', () => {
  assert.equal(new Set(LAB_ENTRIES.map(e => e.id)).size, LAB_ENTRIES.length);
  assert.equal(labEntry('circuit-bench')?.subject, 'fizika');
  assert.equal(labEntry('ph-indicator')?.subject, 'kimyo');
  assert.equal(labEntry('triangle-angles')?.subject, 'geometriya');
  assert.equal(labEntry('https://example.org/harmful'), undefined);
  assert.equal(labEntry('__proto__'), undefined);
  assert.equal(labCategory('constructor'), 'all');
});

test('category and instant query normalize Uzbek apostrophes and match all terms', () => {
  assert.equal(normalizeLabSearch("To'lqin  Oʻi SH"), 'tolqin oi sh');
  const physics = LAB_ENTRIES.filter(e => labSearchMatches(e, 'fizika', 'OM qarshilik'));
  assert.deepEqual(physics.map(e => e.id), ['circuit-bench']);
  assert.ok(LAB_ENTRIES.some(e => labSearchMatches(e, 'all', 'toʻlqin optika')));
  assert.ok(!LAB_ENTRIES.some(e => labSearchMatches(e, 'kimyo', 'elektr')));
  assert.equal(LAB_ENTRIES.filter(e => labSearchMatches(e, 'geometriya', '')).length, 1);
});
