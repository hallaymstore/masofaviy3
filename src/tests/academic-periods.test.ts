import { test } from 'node:test';
import assert from 'node:assert/strict';
import { academicPhase, academicScope, validCalendarDates } from '../academic/academic-periods.js';

const term = { start_date: '2026-09-02', end_date: '2027-01-31', exam_start_date: '2027-01-05', exam_end_date: '2027-01-20' };
test('calendar boundaries and separate exam session', () => {
  assert.equal(academicPhase(term, '2026-09-01'), 'upcoming');
  assert.equal(academicPhase(term, '2026-09-02'), 'active');
  assert.equal(academicPhase(term, '2027-01-05'), 'exams');
  assert.equal(academicPhase(term, '2027-01-20'), 'exams');
  assert.equal(academicPhase(term, '2027-01-21'), 'active');
  assert.equal(academicPhase(term, '2027-01-31'), 'active');
  assert.equal(academicPhase(term, '2027-02-01'), 'ended');
});

test('reject invalid dates, one-sided and out-of-term exam windows', () => {
  assert.equal(validCalendarDates(term), true);
  assert.equal(validCalendarDates({ ...term, exam_end_date: null }), false);
  assert.equal(validCalendarDates({ ...term, end_date: '2027-02-30' }), false);
  assert.equal(validCalendarDates({ ...term, exam_start_date: '2026-08-31' }), false);
  assert.equal(validCalendarDates({ ...term, exam_start_date: null, exam_end_date: null }), true);
});

test('role scope fails closed and disallows administration in preview mode', () => {
  const identity = { id: 8, primaryRole: 'talaba', actualRole: 'talaba', isPreviewRole: false, permissions: new Set(['schedule.manage']) };
  assert.equal(academicScope(identity), null);
  assert.equal(academicScope({ ...identity, groupId: 7 })?.group, 7);
  assert.equal(academicScope({ ...identity, primaryRole: 'dekan', actualRole: 'dekan' }), null);
  assert.equal(academicScope({ ...identity, primaryRole: 'dekan', actualRole: 'dekan', facultyId: 3 })?.faculty, 3);
  assert.equal(academicScope({ ...identity, primaryRole: 'admin', actualRole: 'superadmin', isPreviewRole: true }), null);
  assert.equal(academicScope({ ...identity, primaryRole: 'admin', actualRole: 'admin' })?.manage, true);
});
