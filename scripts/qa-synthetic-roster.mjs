import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

// Synthetic QA fixture only. It cannot connect to a database and never issues login credentials.
export function buildFixture() {
  const tag = (kind, n) => 'SYN-' + kind + '-' + String(n).padStart(5, '0');
  const seq = (n, fn) => Array.from({length:n}, (_, i)=>fn(i));
  const faculties = seq(8, i=>({id:tag('F',i+1),name:'Sinov fakulteti '+(i+1)}));
  const departments = seq(35, i=>({id:tag('D',i+1),facultyId:faculties[i%8].id,name:'Sinov kafedrasi '+(i+1)}));
  const groups = seq(1146, i=>{
    const d=departments[i%35];
    return {id:tag('G',i+1),facultyId:d.facultyId,departmentId:d.id,year:((i/35)|0)%4+1,name:'Sinov guruh '+(i+1)};
  });
  const users = [];
  function emp(role, i, facultyId=null, departmentId=null, groupId=null, exemplar=false){
    const id=tag('E',i);
    users.push({id,login:id.toLowerCase(),displayName:'Sun’iy xodim '+i,role,facultyId,departmentId,groupId,exemplar});
  }
  for(const role of ['superadmin','admin','rektor','prorektor','texnik_xodim','kutubxonachi']) emp(role,users.length+1,null,null,null,true);
  for(const role of ['dekan','dekan_orinbosari'])for(const f of faculties)emp(role,users.length+1,f.id,null,null,true);
  for(const d of departments)emp('kafedra_mudiri',users.length+1,d.facultyId,d.id,null,true);
  for(const d of departments){
    const g=groups.find(x=>x.departmentId===d.id);
    emp('tyutor',users.length+1,g.facultyId,g.departmentId,g.id,true);
  }
  while(users.length<834){const d=departments[(users.length-92)%35];emp('oqituvchi',users.length+1,d.facultyId,d.id,null,users.length<127)}
  const teachersByDepartment=new Map(departments.map(d=>[d.id,users.filter(u=>u.role==='oqituvchi'&&u.departmentId===d.id)]));
  const learners = seq(18863,i=>{
    const g=groups[i%groups.length],id=tag('S',i+1);
    return {id,studentKey:id,login:id.toLowerCase(),displayName:'Sun’iy talaba '+(i+1),role:'talaba',groupId:g.id,facultyId:g.facultyId,departmentId:g.departmentId,exemplar:i<35};
  });
  const subjects=departments.map((d,i)=>({id:tag('SUB',i+1),departmentId:d.id,name:'Sinov fan '+(i+1)}));
  const schedules=groups.map((g,i)=>{
    const teachers=teachersByDepartment.get(g.departmentId);
    const t=teachers[Math.floor(i/35)%teachers.length];
    return {id:tag('SCH',i+1),groupId:g.id,subjectId:subjects[i%35].id,teacherId:t.id,weekday:Math.floor(i/(35*teachers.length))%6+1,startMinute:540,endMinute:620};
  });
  const results=learners.map((l,i)=>({studentId:l.id,scheduleId:schedules[i%groups.length].id,score:60+(i%41),present:i%9!==0}));
  return {classification:'synthetic-qa-only',faculties,departments,groups,users:[...users,...learners],subjects,schedules,results};
}

export function validateFixture(x){
  const fail=m=>{throw Error('Fixture rejected: '+m)};
  const map=(rows,label)=>{const a=new Map(rows.map(r=>[r.id,r]));if(a.size!==rows.length)fail(label+' duplicate key');return a};
  const f=map(x.faculties,'faculty'),d=map(x.departments,'department'),g=map(x.groups,'group'),u=map(x.users,'user'),s=map(x.subjects,'subject'),schedules=map(x.schedules,'schedule');
  if(new Set(x.users.map(v=>v.login)).size!==u.size)fail('duplicate login');
  for(const row of d.values())if(!f.has(row.facultyId))fail('orphan department');
  for(const row of g.values())if(d.get(row.departmentId)?.facultyId!==row.facultyId)fail('group outside faculty');
  for(const row of u.values()){
    if(!row.id.startsWith('SYN-')||!row.login.startsWith('syn-'))fail('non-synthetic identifier');
    if(row.facultyId&&!f.has(row.facultyId))fail('bad role faculty');
    if(row.departmentId&&d.get(row.departmentId)?.facultyId!==row.facultyId)fail('bad role department');
    if((row.role==='talaba'||row.role==='tyutor') && (!row.groupId||g.get(row.groupId)?.facultyId!==row.facultyId||g.get(row.groupId)?.departmentId!==row.departmentId))fail('bad account group');
  }
  const slots=new Set(), groupSlots=new Set();
  for(const row of schedules.values()){
    const group=g.get(row.groupId), teacher=u.get(row.teacherId);
    if(!group||teacher?.role!=='oqituvchi'||s.get(row.subjectId)?.departmentId!==group.departmentId||teacher.departmentId!==group.departmentId)fail('schedule scope mismatch');
    const key=[teacher.id,row.weekday,row.startMinute].join(':'), groupKey=[row.groupId,row.weekday,row.startMinute].join(':');
    if(slots.has(key)||groupSlots.has(groupKey))fail('schedule overlap');
    slots.add(key);groupSlots.add(groupKey);
  }
  const resultKeys=new Set();
  for(const v of x.results){
    if(u.get(v.studentId)?.role!=='talaba'||u.get(v.studentId)?.groupId!==schedules.get(v.scheduleId)?.groupId||v.score<0||v.score>100||resultKeys.has(v.studentId))fail('bad assessment link');
    resultKeys.add(v.studentId);
  }
  const roles=Object.fromEntries([...new Set(x.users.map(v=>v.role))].map(role=>[role,x.users.filter(v=>v.role===role).length]));
  for(const role of Object.keys(roles))if(!x.users.some(u=>u.role===role&&u.exemplar))fail('missing QA role exemplar');
  return {faculties:f.size,departments:d.size,groups:g.size,users:u.size,employees:u.size-roles.talaba,students:roles.talaba,roles,schedules:schedules.size,results:x.results.length};
}

if(process.argv[1] && fileURLToPath(import.meta.url)===resolve(process.argv[1])){
  const sample=buildFixture();
  const summary=validateFixture(sample);
  console.log(JSON.stringify(process.argv.includes('--fixture')?sample:summary,null,2));
}
