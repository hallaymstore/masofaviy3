import assert from 'node:assert/strict';
import test from 'node:test';
import { leadershipRole, leadershipScope, resolveLeadershipFaculty } from '../web/leadership-policy.js';

test('does not treat unrelated roles or prototype keys as leadership', () => {
  for (const name of ['talaba', 'admin', 'constructor', 'toString', '__proto__']) {
    assert.equal(leadershipRole(name), undefined);
  }
});

test('requires a valid faculty assignment for deans and never derives department scope from faculty', () => {
  assert.deepEqual(leadershipScope({ primaryRole: 'dekan' }), { kind: 'unassigned' });
  assert.deepEqual(leadershipScope({ primaryRole: 'dekan_orinbosari', facultyId: 2 }), { kind: 'faculty', id: 2 });
  assert.deepEqual(leadershipScope({ primaryRole: 'kafedra_mudiri', facultyId: 2 }), { kind: 'unassigned' });
});

test('denies another faculty or malformed requested ID to restricted users', () => {
  const scope = leadershipScope({ primaryRole: 'dekan', facultyId: 2 });
  assert.deepEqual(resolveLeadershipFaculty(scope, undefined), { allowed: true, id: 2 });
  assert.deepEqual(resolveLeadershipFaculty(scope, '2'), { allowed: true, id: 2 });
  for (const input of ['3', '02', ['2', '3'], '-1', '2.0', '2e0', '9007199254740992']) {
    assert.deepEqual(resolveLeadershipFaculty(scope, input), { allowed: false });
  }
});

test('rector and prorector may drill down without losing their own permissions', () => {
  for (const role of ['rektor', 'prorektor']) {
    const scope = leadershipScope({ primaryRole: role, facultyId: 2 });
    assert.deepEqual(resolveLeadershipFaculty(scope, undefined), { allowed: true, id: null });
    assert.deepEqual(resolveLeadershipFaculty(scope, '3'), { allowed: true, id: 3 });
  }
});
