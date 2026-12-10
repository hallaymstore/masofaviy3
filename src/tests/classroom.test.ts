import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToString } from 'katex';
import { PHYSICS_25, examples, quiz } from '../academic/lessons/physics-25.js';
import { StagePolicy, playbackLevel } from '../media/stage-policy.js';

test('Stage waits 3.5 seconds and returns to teacher on silence', () => {
  const stage = new StagePolicy();
  for (let t=0; t<3500; t+=100) assert.equal(stage.sample('student',t),'');
  assert.equal(stage.sample('student',3500),'student');
  assert.equal(stage.expire(4900),'student');
  assert.equal(stage.expire(5000),'');
});
test('Speech bursts and different speakers cannot combine for promotion', () => {
  const stage = new StagePolicy();
  for (let t=0; t<=3000; t+=100) stage.sample('one',t);
  assert.equal(stage.sample('two',3100),'');
  assert.equal(stage.sample('one',3200),'');
  assert.equal(stage.sample('one',8000),'');
});
test('Teacher volume is independent of participant count and feedback cut silences all', () => {
  assert.equal(playbackLevel(true, 100, 1), 1);
  assert.equal(playbackLevel(false, 1, 1), .76);
  for (const host of [true,false]) assert.equal(playbackLevel(host, 5, 0), 0);
});
test('Optics chapter includes renderable formulas, complete practice and assessment', () => {
  assert.deepEqual([PHYSICS_25.topics.length,examples.length,PHYSICS_25.problems.length,PHYSICS_25.control.length,quiz.length], [10,2,9,15,20]);
  for (const topic of PHYSICS_25.topics) assert.match(renderToString(topic.formula!, { strict:'ignore' }), /katex/);
  for (const [,answers,key] of quiz) assert.ok(Array.isArray(answers) && answers[Number(key)]);
});
