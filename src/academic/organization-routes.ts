import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAuth, verifyCsrf, type AuthUser } from '../auth/session.js';
import { query, withTransaction } from '../db/pool.js';
import { canViewStaff, type OrganizationMember } from './organization-scope.js';

async function staffScope(user: AuthUser): Promise<OrganizationMember[]> {
  if (user.isPreviewRole || user.primaryRole === 'talaba') return [];
  const [staff, delegates, teacher] = await Promise.all([
    query<OrganizationMember & { fullName: string }>(`SELECT u.id, u.full_name AS "fullName", u.primary_role AS role,
      COALESCE(u.scope_faculty_id,t.faculty_id) AS "facultyId", t.department_id AS "departmentId", u.is_active AS active
      FROM users u LEFT JOIN teachers t ON t.user_id=u.id WHERE u.is_active AND u.primary_role <> 'talaba' ORDER BY u.full_name`),
    query<{staff_id: number}>('SELECT staff_id FROM org_staff_delegations WHERE manager_id=$1',[user.id]),
    query<{department_id: number}>('SELECT department_id FROM teachers WHERE user_id=$1',[user.id])
  ]);
  const delegatedUserIds = new Set(delegates.rows.map(r=>Number(r.staff_id)));
  return staff.rows.map(r=>({...r,id:Number(r.id)})).filter(r=>canViewStaff(user,r,{delegatedUserIds,departmentId:teacher.rows[0]?.department_id}));
}

const taskInput = z.object({
  assigneeId:z.coerce.number().int().positive(),
  title:z.string().trim().min(1).max(200),
  description:z.string().max(10000).default(''),
  category:z.string().trim().min(1).max(80).default('general'),
  dueAt:z.string().datetime({offset:true}).optional()
});
const transition = z.object({action:z.enum(['start','submit','approve','return']),note:z.string().trim().max(10000).default('')});

export async function registerOrganizationRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/organization/staff',async(req,reply)=>{
    const user=await requireAuth(req,reply); if(!user)return;
    if(user.isPreviewRole || user.primaryRole==='talaba')return reply.code(403).send({ok:false});
    return {ok:true,staff:await staffScope(user)};
  });
  app.get('/api/organization/tasks',async(req,reply)=>{
    const user=await requireAuth(req,reply); if(!user)return;
    if(user.isPreviewRole || user.primaryRole==='talaba')return reply.code(403).send({ok:false});
    const ids=(await staffScope(user)).map(r=>r.id);
    const rows=await query(`SELECT t.*, a.full_name AS assignee_name, c.full_name AS creator_name
      FROM org_work_tasks t JOIN users a ON a.id=t.assignee_id JOIN users c ON c.id=t.creator_id
      WHERE t.creator_id=$1 OR t.assignee_id=$1 OR t.assignee_id=ANY($2::bigint[])
      ORDER BY t.created_at DESC LIMIT 500`,[user.id,ids]);
    return {ok:true,tasks:rows.rows};
  });
  app.post('/api/organization/tasks',async(req,reply)=>{
    const user=await requireAuth(req,reply); if(!user)return;
    if(user.isPreviewRole || !verifyCsrf(req,user))return reply.code(403).send({ok:false});
    const p=taskInput.safeParse(req.body); if(!p.success)return reply.code(400).send({ok:false,message:'Topshiriq ma’lumotlari noto‘g‘ri'});
    const d=p.data;
    if(String(d.assigneeId)===String(user.id) || !(await staffScope(user)).some(r=>r.id===d.assigneeId))return reply.code(403).send({ok:false,message:'Xodim sizga biriktirilmagan'});
    const task=await withTransaction(async c=>{
      const r=await c.query(`INSERT INTO org_work_tasks(creator_id,assignee_id,title,description,category,due_at)
        VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,[user.id,d.assigneeId,d.title,d.description,d.category,d.dueAt??null]);
      await c.query('INSERT INTO org_task_events(task_id,actor_id,action) VALUES($1,$2,$3)',[r.rows[0].id,user.id,'assigned']);
      return r.rows[0];
    });
    return reply.code(201).send({ok:true,task});
  });
  app.post('/api/organization/tasks/:id/transition',async(req,reply)=>{
    const user=await requireAuth(req,reply); if(!user)return;
    if(user.isPreviewRole || user.primaryRole==='talaba' || !verifyCsrf(req,user))return reply.code(403).send({ok:false});
    const id=z.coerce.number().int().positive().safeParse((req.params as {id:string}).id);
    const p=transition.safeParse(req.body);
    if(!id.success || !p.success)return reply.code(400).send({ok:false});
    const {action,note}=p.data;
    if((action==='submit'||action==='return')&&!note)return reply.code(400).send({ok:false,message:'Izoh talab qilinadi'});
    const result=await withTransaction(async c=>{
      const r=await c.query('SELECT * FROM org_work_tasks WHERE id=$1 FOR UPDATE',[id.data]);
      const t=r.rows[0]; if(!t)return 404;
      const assignee=String(t.assignee_id)===String(user.id), creator=String(t.creator_id)===String(user.id);
      if((action==='start'||action==='submit')?!assignee:!creator)return 403;
      const next=action==='start'&&['assigned','returned'].includes(t.status)?'in_progress':
        action==='submit'&&t.status==='in_progress'?'submitted':
        action==='approve'&&t.status==='submitted'?'approved':
        action==='return'&&t.status==='submitted'?'returned':null;
      if(!next)return 409;
      await c.query('UPDATE org_work_tasks SET status=$2,updated_at=now() WHERE id=$1',[id.data,next]);
      await c.query('INSERT INTO org_task_events(task_id,actor_id,action,note) VALUES($1,$2,$3,$4)',[id.data,user.id,next,note]);
      return 200;
    });
    return reply.code(result).send({ok:result===200});
  });
}
