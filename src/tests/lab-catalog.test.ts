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
  assert.ok(!LAB_ENTRIES.some(e => labSearchMatches(e, 'kimyo', 'tok qarshilik')));
  assert.equal(LAB_ENTRIES.filter(e => labSearchMatches(e, 'geometriya', '')).length, 3);
});

test('all 80 localized Physics Playground experiments have separate searchable entries', () => {
  const activities = LAB_ENTRIES.filter(e => e.physics);
  assert.equal(activities.length, 80);
  assert.equal(new Set(activities.map(e => e.physics?.group)).size, 7);
  assert.equal(activities.filter(e => e.physics?.kind === 'task').length, 27);
  assert.equal(activities.filter(e => e.physics?.kind === 'scene').length, 53);
  for (const entry of activities) {
    assert.equal(labEntry(entry.id), entry);
    assert.ok(entry.steps.length >= 2);
    assert.ok(labSearchMatches(entry, 'fizika', entry.title));
    assert.equal(labSearchMatches(entry, 'kimyo', entry.title), false);
    if (entry.physics?.kind === 'task') assert.ok(labEntry('physics-' + entry.physics.group + '-scene-' + entry.physics.scene));
  }
  assert.ok(activities.some(e => labSearchMatches(e, 'all', 'arximed qalqovich')));
  assert.ok(activities.some(e => labSearchMatches(e, 'all', 'magnit siklotron')));
});

test('chemistry benches can be found separately by their topic', () => {
  const cases = [
    ['Davriy jadval', 'chem-elements'], ['ammiak burchak', 'chem-molecules'],
    ['suv moy eruvchanlik', 'chem-polarity'], ['zichlik hajm', 'chem-density'], ['ph indikator', 'ph-indicator']
  ];
  for (const [q,id] of cases) {
    assert.ok(LAB_ENTRIES.some(e => e.id === id && labSearchMatches(e,'kimyo',q)));
  }
  assert.equal(LAB_ENTRIES.filter(e => e.subject === 'kimyo').length,8);
});

test('added mathematics, geometry, Earth science and astronomy modules are independently searchable', () => {
  assert.ok(LAB_ENTRIES.some(e => e.id === 'edu-pythagoras' && labSearchMatches(e,'geometriya','pifagor kvadrat')));
  assert.ok(LAB_ENTRIES.some(e => e.id === 'edu-fraction-wall' && labSearchMatches(e,'matematika','kasr')));
  assert.ok(LAB_ENTRIES.some(e => e.id === 'edu-water-cycle' && labSearchMatches(e,'yer-fanlari','buglanish')));
  assert.ok(LAB_ENTRIES.some(e => e.id === 'edu-moon-phases' && labSearchMatches(e,'astronomiya','oy faza')));
});
