import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {AuthUser} from '../auth/session.js';
import {canViewStaff,canAssignStaff,canViewTutorGroup,type OrganizationMember} from '../academic/organization-scope.js';
const actor=(role:string, overrides:Partial<AuthUser>={}):AuthUser=>({id:1,login:'test',fullName:'Test',primaryRole:role,actualRole:role,isPreviewRole:false,authSource:'local',mfaEnabled:false,mfaVerified:false,sessionId:'test',csrfSecret:'test',csrfToken:'test',deviceProfile:'standard',facultyId:10,permissions:new Set(),...overrides});
const member=(role:string,overrides:Partial<OrganizationMember>={}):OrganizationMember=>({id:2,role,facultyId:10,departmentId:20,active:true,...overrides});
test('dean cannot access another faculty or assign peer dean',()=>{
 assert.equal(canViewStaff(actor('dekan'),member('oqituvchi',{facultyId:11})),false);
 assert.equal(canViewStaff(actor('dekan'),member('oqituvchi')),true);
 assert.equal(canAssignStaff(actor('dekan'),member('dekan')),false);
});
test('preview roles cannot access or assign staff',()=>{
 const a=actor('rektor',{isPreviewRole:true,actualRole:'admin'});
 assert.equal(canViewStaff(a,member('oqituvchi')),false);
 assert.equal(canAssignStaff(a,member('oqituvchi')),false);
});
test('department head is restricted to own department',()=>{
 assert.equal(canViewStaff(actor('kafedra_mudiri'),member('oqituvchi'),{departmentId:20}),true);
 assert.equal(canViewStaff(actor('kafedra_mudiri'),member('oqituvchi'),{departmentId:21}),false);
});
test('self assignment and inactive targets are forbidden',()=>{
 assert.equal(canAssignStaff(actor('rektor'),member('oqituvchi',{id:1})),false);
 assert.equal(canAssignStaff(actor('rektor'),member('oqituvchi',{active:false})),false);
});
test('tutor can access only assigned groups',()=>{
 assert.equal(canViewTutorGroup(actor('tyutor'),10,new Set([10])),true);
 assert.equal(canViewTutorGroup(actor('tyutor'),11,new Set([10])),false);
 assert.equal(canViewTutorGroup(actor('admin'),10,new Set([10])),false);
});
