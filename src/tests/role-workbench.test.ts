import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import type {AuthUser} from '../auth/session.js';
import {ALL_ROLES} from '../security/rbac.js';
import {buildNavGroups,renderAppShell} from '../web/ui-renderer.js';
import {compactNavigation,roleWorkbench} from '../web/role-workbench.js';
import {panelDemo,renderPanelDemonstration} from '../web/panel-demonstration.js';

const base=readFileSync('src/db/migrations/002_seed_rbac_settings.sql','utf8');
const extended=readFileSync('src/db/migrations/004_expanded_university_roles.sql','utf8');
const quoted=(s:string)=>[...s.matchAll(/'([^']+)'/g)].map(m=>m[1]);
const permissions=new Set([...base.matchAll(/\('([a-z_]+\.[a-z_]+)'\s*,/g)].map(m=>m[1]));
for(const match of extended.matchAll(/\('([a-z_]+\.[a-z_]+)'\s*,/g)) permissions.add(match[1]);
function synthetic(role:string,index:number,permissionsOverride?:Set<string>):AuthUser {
 const p=new Set<string>();
 for(const m of (base+'\n'+extended).matchAll(/WHERE\s+r\.code\s*(=\s*'[^']+'|IN\s*\([^)]*\))\s+AND\s+p\.code\s+IN\s*\(([^)]*)\)/g)) if(quoted(m[1]).includes(role))quoted(m[2]).forEach(x=>p.add(x));
 if(role==='superadmin'||role==='admin')permissions.forEach(x=>{if(role==='superadmin'||x!=='settings.manage')p.add(x);});
 return {id:700+index,login:'demo-qa',fullName:'Sun’iy sinov foydalanuvchisi',primaryRole:role,actualRole:role,isPreviewRole:false,authSource:'synthetic',mfaEnabled:false,mfaVerified:false,sessionId:'qa',csrfSecret:'qa-only',csrfToken:'qa-only',deviceProfile:'standard',studentId:role==='talaba'?101:null,teacherId:role==='oqituvchi'?102:null,groupId:role==='talaba'?104:null,facultyId:42,permissions:permissionsOverride??p};
}

const expected:Record<string,string>={
 talaba:'schedule',oqituvchi:'live',tyutor:'attendance',kafedra_mudiri:'rector',dekan:'rector',dekan_orinbosari:'schedule',
 prorektor:'rector',rektor:'rector',kutubxonachi:'library',texnik_xodim:'monitoring',admin:'manage',superadmin:'monitoring'
};
for(const [idx,spec] of ALL_ROLES.entries())test(spec.code+' orientation, unchanged link set, and Lite shell',()=>{
 const user=synthetic(spec.code,idx);
 const base=buildNavGroups(user);
 const sections=compactNavigation(user,base);
 const plan=roleWorkbench(user,base);
 assert.equal(plan?.links[0]?.key,expected[spec.code]);
 assert.equal(plan?.links.length,3);
 const keys=(x:typeof base)=>x.flatMap(g=>g.items.map(x=>x.key)).sort();
 assert.deepEqual(keys(sections),keys(base));
 assert.equal(new Set(keys(sections)).size,keys(base).length);
 assert.equal(sections[0].items[0].key,'home');
 if(spec.code==='talaba') assert(!keys(sections).includes('admin'));
 if(spec.code!=='talaba'&&spec.code!=='oqituvchi')assert(!keys(sections).includes('subjects'));
 const out=renderAppShell({user,activeKey:'home',title:'Kabinet',bodyHtml:'<p>Test</p>'});
 assert.match(out,/id="mainContent"/);assert.match(out,/aria-current="page"/);assert.match(out,/id="workbenchHeading"/);
 const lite=renderAppShell({user:{...user,deviceProfile:'lite'},activeKey:'home',title:'Kabinet',bodyHtml:''});
 assert.match(lite,/aria-label="Tezkor bo‘limlar"/);assert.match(lite,/Barcha bo‘limlar/);
 assert.ok(panelDemo(spec.code));
 const d=renderPanelDemonstration({role:spec.code,page:1,basePath:'',csrfToken:'qa-only'});
 assert.match(d,/NAMUNA KABINETI/);assert.match(d,/sun’iy/);
});
test('pinning cannot add links or turn a role preview into an authentic workbench',()=>{
 const user=synthetic('admin',99,new Set());
 const nav=buildNavGroups(user);
 assert.equal(roleWorkbench(user,nav),null);
 assert.equal(roleWorkbench({...user,primaryRole:'talaba',isPreviewRole:true},nav),null);
 assert.equal(roleWorkbench({...user,actualRole:'__proto__'},nav),null);
});
