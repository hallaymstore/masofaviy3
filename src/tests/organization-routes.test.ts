import {test} from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {registerOrganizationRoutes} from '../academic/organization-routes.js';

test('all organization endpoints reject anonymous requests',async()=>{
  const app=Fastify();
  try {
    await registerOrganizationRoutes(app);
    const endpoints=[
      ['GET','staff'],['GET','tasks'],['POST','tasks'],
      ['POST','tasks/1/transition'],['GET','schedule'],['GET','task-report'],
      ['GET','tutor/groups'],['GET','tutor/groups/1/students'],
      ['GET','contests'],['POST','contests/1/register'],
      ['POST','checkin'],['GET','checkins'],['POST','absences'],['GET','absences'],
      ['POST','absences/1/review'],['POST','contests'],['POST','tutor/assign'],
      ['POST','zones'],['GET','tasks/export.xlsx'],['POST','tasks/1/delegate'],
      ['GET','tasks/1/history']
    ] as const;
    for(const [method,path] of endpoints){
      const response=await app.inject({method,url:'/api/organization/'+path,headers:{accept:'application/json'},...(method==='POST'?{payload:{}}:{})});
      assert.equal(response.statusCode,401,method+' '+path);
      assert.equal(response.json().ok,false);
    }
  } finally {await app.close();}
});
