import assert from 'node:assert/strict';
import test from 'node:test';
import { buildNavGroups } from '../web/ui-renderer.js';
import { accountPanelContext, isPersonalPanel } from '../auth/panel-context.js';
import { panelScheduleScope, panelScheduleSql } from '../academic/panel-scope.js';
import { demoTab, panelDemo, renderPanelDemonstration, runDemoExample } from '../web/panel-demonstration.js';

const row = { primary_role: 'superadmin', student_id: 7, teacher_id: 9, group_id: 11, scope_faculty_id: 21, student_faculty_id: 31, teacher_faculty_id: 41 };
test('staff session cannot inherit learner or teacher joins; student and teacher stay separated', () => {
  const admin = accountPanelContext(row);
  assert.deepEqual(admin, { primaryRole: 'superadmin', actualRole: 'superadmin', isPreviewRole: false, studentId: null, groupId: null, teacherId: null, facultyId: 21 });
  const student = accountPanelContext({ ...row, primary_role: 'talaba' });
  assert.equal(student.studentId, 7);
  assert.equal(student.teacherId, null);
  assert.equal(student.facultyId, 31);
  const teacher = accountPanelContext({ ...row, primary_role: 'oqituvchi' });
  assert.equal(teacher.teacherId, 9);
  assert.equal(teacher.studentId, null);
  assert.equal(teacher.groupId, null);
  assert.equal(teacher.facultyId, 41);
  assert.equal(isPersonalPanel(admin), false);
  assert.equal(isPersonalPanel(student), true);
  assert.equal(isPersonalPanel({ ...student, actualRole: 'superadmin', isPreviewRole: true }), false);
});

test('schedules do not widen for missing, preview or department roles', () => {
  const actor = { ...accountPanelContext(row), id: 1, permissions: new Set(['schedule.view']) };
  assert.deepEqual(panelScheduleScope(actor), {kind:'university'});
  const faculty = { ...actor, primaryRole:'dekan', actualRole:'dekan' };
  const scope = panelScheduleScope(faculty);
  assert.deepEqual(scope,{kind:'faculty',id:21});
  const params: unknown[] = [0];
  assert.equal(panelScheduleSql(scope!, true, params),'g.faculty_id = $2');
  assert.deepEqual(params,[0,21]);
  assert.equal(panelScheduleScope({...faculty, facultyId:null}),null);
  assert.equal(panelScheduleScope({...faculty, isPreviewRole:true}),null);
  assert.equal(panelScheduleScope({...faculty, primaryRole:'kafedra_mudiri', actualRole:'kafedra_mudiri'}),null);
  assert.equal(panelScheduleScope({...actor, permissions:new Set<string>()}),null);
});

test('demonstration only supports fixed synthetic content and bounded example inputs', () => {
  assert.equal(panelDemo('constructor'),null);
  assert.equal(demoTab('01'),null);
  assert.equal(runDemoExample('oqituvchi',1,'101'),null);
  assert.match(runDemoExample('oqituvchi',1,'85')!,/Bazaga yozilmadi/);
  assert.equal(runDemoExample('talaba',0,'5'),'To‘g‘ri javob: 5.');
  const html = renderPanelDemonstration({role:'talaba',page:0,basePath:'/v3',csrfToken:'<fixture>'});
  assert.match(html,/NAMUNA KABINETI/);
  assert.match(html,/href="\/v3\/"/);
  assert.match(html,/action="\/v3\/panel-demo\/talaba\?tab=0"/);
  assert.match(html,/&lt;fixture&gt;/);
  assert.doesNotMatch(html,/href="\/v3\/subjects/);
});

test('administrator menu keeps oversight and excludes learner controls', () => {
  const account = { ...accountPanelContext(row), id: 1, login:'fixture', fullName:'Fixture Admin', authSource:'local',
    mfaEnabled:true, mfaVerified:true, sessionId:'fixture', csrfSecret:'fixture', csrfToken:'fixture', deviceProfile:'standard' as const,
    permissions:new Set(['admin.dashboard','schedule.view','grades.view','grades.manage','live.join','live.host','monitoring.view']) };
  const items = buildNavGroups(account).flatMap(g=>g.items);
  for (const key of ['subjects','courses','recordings','live']) assert(!items.some(i=>i.key===key));
  for (const key of ['schedule','grades','admin','monitoring']) assert(items.some(i=>i.key===key));
  const student = {...account,...accountPanelContext({...row,primary_role:'talaba'}),permissions:new Set(['schedule.view','live.join'])};
  assert(buildNavGroups(student).flatMap(g=>g.items).some(i=>i.key==='subjects'));
});
