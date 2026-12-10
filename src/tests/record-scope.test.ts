import test from 'node:test';
import assert from 'node:assert/strict';
import { academicScope, maySearchAccounts, recordScopeSql, requestScopeSql, scopeId } from '../academic/record-scope.js';

function actor(role: string, values: Record<string, unknown> = {}) {
  return { id: 42, actualRole: role, primaryRole: role, isPreviewRole: false,
    permissions: new Set(['attendance.view', 'attendance.manage', 'grades.view', 'grades.manage', 'users.manage']), ...values };
}

test('student sees only self; preview or unassigned actor fails closed', () => {
  const student = actor('talaba', { studentId: '104' });
  assert.deepEqual(academicScope(student, 'grades'), { kind: 'student', id: 104 });
  assert.deepEqual(academicScope(student, 'grades', true), { kind: 'none' });
  for (const user of [actor('talaba'), actor('oqituvchi'), actor('dekan'), actor('kafedra_mudiri'), actor('admin', { isPreviewRole: true }), actor('talaba', { actualRole: 'admin' })]) {
    assert.deepEqual(academicScope(user, 'attendance'), { kind: 'none' });
  }
  assert.equal(scopeId('1e3'), null);
  assert.equal(scopeId('9007199254740992'), null);
});

test('teacher scope links the assigned group plus the subject or exact attendance schedule', () => {
  const teacher = academicScope(actor('oqituvchi', { teacherId: '15' }), 'grades');
  const params: unknown[] = ['existing-filter'];
  assert.match(recordScopeSql(teacher, 'grades', params), /permitted_schedule\.teacher_id = \$2.*group_id = st\.group_id.*subject_id = gr\.subject_id/);
  assert.deepEqual(params, ['existing-filter', 15]);
  assert.match(recordScopeSql(teacher, 'attendance', []), /permitted_schedule\.id = COALESCE\(a\.schedule_id,/);
});

test('faculty and tutor reads are scoped; university leaders cannot submit ordinary edits', () => {
  const dean = academicScope(actor('dekan', { facultyId: 5 }), 'attendance', true);
  assert.match(recordScopeSql(dean, 'groups', []), /permitted_group\.id = g\.id.*faculty_id/);
  assert.match(recordScopeSql(academicScope(actor('tyutor'), 'attendance'), 'attendance', []), /tutor_user_id/);
  assert.deepEqual(academicScope(actor('rektor'), 'grades'), { kind: 'university' });
  assert.deepEqual(academicScope(actor('rektor'), 'grades', true), { kind: 'none' });
});

test('private request listing and review plus global account search honor role and scope', () => {
  const own: unknown[] = [], faculty: unknown[] = [], admin: unknown[] = [];
  assert.equal(requestScopeSql(actor('oqituvchi'), own), 'r.user_id = $1');
  assert.equal(requestScopeSql(actor('oqituvchi'), [], true), 'FALSE');
  assert.match(requestScopeSql(actor('dekan', { facultyId: '8' }), faculty, true), /request_group\.faculty_id = \$1/);
  assert.deepEqual(faculty, [8]);
  assert.equal(requestScopeSql(actor('admin'), admin), 'TRUE');
  assert.deepEqual(admin, []);
  assert.equal(requestScopeSql(actor('admin', { isPreviewRole: true }), []), 'FALSE');
  assert.equal(maySearchAccounts(actor('oqituvchi')), false);
  assert.equal(maySearchAccounts(actor('admin')), true);
});
