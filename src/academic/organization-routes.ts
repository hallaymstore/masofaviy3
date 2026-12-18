import { config } from '../config.js';
import { esc, renderAppShell } from '../web/ui-renderer.js';
import ExcelJS from 'exceljs';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAuth, verifyCsrf, type AuthUser } from '../auth/session.js';
import { query, withTransaction } from '../db/pool.js';
import { canViewStaff, canAssignStaff, type OrganizationMember } from './organization-scope.js';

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

async function appealScopeIds(user:AuthUser):Promise<number[]> {
  if(user.isPreviewRole||user.primaryRole==='talaba')return [];
  const scoped=(await staffScope(user)).map(m=>m.id);
  const descendants=await query(`WITH RECURSIVE tree(id) AS (
    SELECT $1::bigint UNION SELECT l.staff_id FROM org_reporting_lines l JOIN tree t ON l.manager_id=t.id
  ) SELECT t.id FROM tree t JOIN users u ON u.id=t.id WHERE u.is_active AND u.primary_role<>'talaba'`,[user.id]);
  return [...new Set([...scoped,...descendants.rows.map(r=>Number(r.id))])];
}

const taskInput = z.object({
  priority:z.enum(['normal','important','urgent']).default('normal'),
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
      ORDER BY CASE WHEN t.status IN ('approved','cancelled') THEN 1 ELSE 0 END, CASE t.priority WHEN 'urgent' THEN 0 WHEN 'important' THEN 1 ELSE 2 END,t.due_at ASC NULLS LAST,t.created_at DESC LIMIT 500`,[user.id,ids]);
    return {ok:true,tasks:rows.rows};
  });
  app.post('/api/organization/tasks',async(req,reply)=>{
    const user=await requireAuth(req,reply); if(!user)return;
    if(user.isPreviewRole || !verifyCsrf(req,user))return reply.code(403).send({ok:false});
    const p=taskInput.safeParse(req.body); if(!p.success)return reply.code(400).send({ok:false,message:'Topshiriq ma’lumotlari noto‘g‘ri'});
    const d=p.data;
    if(String(d.assigneeId)===String(user.id) || !(await staffScope(user)).some(r=>r.id===d.assigneeId&&canAssignStaff(user,r)))return reply.code(403).send({ok:false,message:'Xodim sizga biriktirilmagan'});
    const task=await withTransaction(async c=>{
      const r=await c.query(`INSERT INTO org_work_tasks(creator_id,assignee_id,title,description,category,due_at,priority)
        VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`,[user.id,d.assigneeId,d.title,d.description,d.category,d.dueAt??null,d.priority]);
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
      const last=(await c.query('SELECT action FROM org_task_events WHERE task_id=$1 ORDER BY id DESC LIMIT 1',[id.data])).rows[0]?.action;
      if(last==='unable')return 409;
      const assignee=String(t.assignee_id)===String(user.id), creator=String(t.creator_id)===String(user.id);
      if((action==='start'||action==='submit')?!assignee:!creator)return 403;
      const next=action==='start'&&['assigned','returned'].includes(t.status)?'in_progress':
        action==='submit'&&t.status==='in_progress'?'submitted':
        action==='approve'&&t.status==='submitted'?'approved':
        action==='return'&&t.status==='submitted'?'returned':null;
      if(!next)return 409;
      if(action==='submit'||action==='approve'){
        const pending=await c.query("SELECT 1 FROM org_work_tasks WHERE parent_id=$1 AND status NOT IN ('approved','cancelled') LIMIT 1",[id.data]);
        if(pending.rowCount)return 409;
      }
      await c.query('UPDATE org_work_tasks SET status=$2,updated_at=now() WHERE id=$1',[id.data,next]);
      await c.query('INSERT INTO org_task_events(task_id,actor_id,action,note) VALUES($1,$2,$3,$4)',[id.data,user.id,next,note]);
      return 200;
    });
    return reply.code(result).send({ok:result===200});
  });

  app.get('/api/organization/schedule',async(req,reply)=>{
    const user=await requireAuth(req,reply); if(!user)return;
    if(user.isPreviewRole || user.primaryRole==='talaba')return reply.code(403).send({ok:false});
    const ids=(await staffScope(user)).map(r=>r.id);
    const rows=await query(`SELECT s.id,s.weekday,to_char(s.start_time,'HH24:MI') AS start_time,
      to_char(s.end_time,'HH24:MI') AS end_time,s.room,s.delivery_mode,
      u.full_name AS teacher_name,g.name AS group_name,sub.name AS subject_name
      FROM schedules s JOIN teachers t ON t.id=s.teacher_id JOIN users u ON u.id=t.user_id
      JOIN groups g ON g.id=s.group_id JOIN subjects sub ON sub.id=s.subject_id
      WHERE s.is_active AND u.id=ANY($1::bigint[]) ORDER BY s.weekday,s.start_time,u.full_name`,[ids]);
    return {ok:true,schedules:rows.rows};
  });
  app.get('/api/organization/task-report',async(req,reply)=>{
    const user=await requireAuth(req,reply); if(!user)return;
    if(user.isPreviewRole || user.primaryRole==='talaba')return reply.code(403).send({ok:false});
    const parsed=z.object({period:z.enum(['day','week','month','quarter','year']).default('month'),
      from:z.string().datetime({offset:true}),to:z.string().datetime({offset:true})}).safeParse(req.query);
    if(!parsed.success)return reply.code(400).send({ok:false});
    const {period,from,to}=parsed.data;
    if(Date.parse(to)<=Date.parse(from))return reply.code(400).send({ok:false});
    const ids=(await staffScope(user)).map(r=>r.id);
    const rows=await query(`SELECT date_trunc($1,created_at AT TIME ZONE 'Asia/Tashkent') AS period,
      count(*)::int AS total,count(*) FILTER(WHERE status='approved')::int AS approved,
      count(*) FILTER(WHERE status='submitted')::int AS submitted,
      count(*) FILTER(WHERE status='returned')::int AS returned,
      count(*) FILTER(WHERE due_at<now() AND status NOT IN ('approved','cancelled'))::int AS overdue
      FROM org_work_tasks WHERE created_at >= $2::timestamptz AND created_at < $3::timestamptz
      AND (creator_id=$4 OR assignee_id=$4 OR assignee_id=ANY($5::bigint[]))
      GROUP BY 1 ORDER BY 1`,[period,from,to,user.id,ids]);
    return {ok:true,period,rows:rows.rows};
  });

  app.get('/api/organization/tutor/groups',async(req,reply)=>{
    const user=await requireAuth(req,reply); if(!user)return;
    if(user.isPreviewRole || user.actualRole!=='tyutor' || user.primaryRole!=='tyutor')return reply.code(403).send({ok:false});
    const rows=await query(`SELECT g.id,g.name,count(s.id)::int AS student_count
      FROM org_tutor_groups tg JOIN groups g ON g.id=tg.group_id
      LEFT JOIN students s ON s.group_id=g.id
      WHERE tg.tutor_id=$1 AND g.is_active GROUP BY g.id,g.name ORDER BY g.name`,[user.id]);
    return {ok:true,groups:rows.rows};
  });
  app.get('/api/organization/tutor/groups/:id/students',async(req,reply)=>{
    const user=await requireAuth(req,reply); if(!user)return;
    if(user.isPreviewRole || user.actualRole!=='tyutor' || user.primaryRole!=='tyutor')return reply.code(403).send({ok:false});
    const id=z.coerce.number().int().positive().safeParse((req.params as {id:string}).id);
    if(!id.success)return reply.code(400).send({ok:false});
    const assigned=await query('SELECT 1 FROM org_tutor_groups WHERE tutor_id=$1 AND group_id=$2',[user.id,id.data]);
    if(!assigned.rowCount)return reply.code(403).send({ok:false});
    const rows=await query(`SELECT s.id,u.full_name,s.group_id FROM students s JOIN users u ON u.id=s.user_id
      JOIN org_tutor_groups tg ON tg.group_id=s.group_id AND tg.tutor_id=$1
      WHERE s.group_id=$2 AND u.is_active ORDER BY u.full_name`,[user.id,id.data]);
    return {ok:true,students:rows.rows};
  });
  app.get('/api/organization/contests',async(req,reply)=>{
    const user=await requireAuth(req,reply); if(!user)return;
    const rows=await query(`SELECT c.id,c.title,c.description,c.registration_until,c.starts_at,c.ends_at,
      CASE WHEN c.ends_at<=now() THEN c.results ELSE NULL END AS results,
      EXISTS(SELECT 1 FROM org_contest_entries e WHERE e.contest_id=c.id AND e.user_id=$1) AS registered
      FROM org_contests c WHERE c.published ORDER BY c.starts_at DESC LIMIT 200`,[user.id]);
    return {ok:true,contests:rows.rows};
  });
  app.post('/api/organization/contests/:id/register',async(req,reply)=>{
    const user=await requireAuth(req,reply); if(!user)return;
    if(user.isPreviewRole || user.actualRole!=='talaba' || !verifyCsrf(req,user))return reply.code(403).send({ok:false});
    const id=z.coerce.number().int().positive().safeParse((req.params as {id:string}).id);
    if(!id.success)return reply.code(400).send({ok:false});
    const result=await withTransaction(async c=>{
      const contest=await c.query('SELECT id FROM org_contests WHERE id=$1 AND published AND registration_until>now() AND ends_at>now() FOR UPDATE',[id.data]);
      if(!contest.rowCount)return false;
      await c.query('INSERT INTO org_contest_entries(contest_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[id.data,user.id]);
      return true;
    });
    if(result&&String(req.headers['content-type']).startsWith('application/x-www-form-urlencoded'))return reply.code(303).redirect(config.basePath+'/organization/contests');
    return reply.code(result?200:409).send({ok:result});
  });

  app.post('/api/organization/checkin',async(req,reply)=>{
    const user=await requireAuth(req,reply); if(!user)return;
    if(user.isPreviewRole || user.primaryRole==='talaba' || !verifyCsrf(req,user))return reply.code(403).send({ok:false});
    const p=z.object({latitude:z.number().min(-90).max(90),longitude:z.number().min(-180).max(180),
      accuracy:z.number().finite().min(0).max(100000),consent:z.literal(true)}).safeParse(req.body);
    if(!p.success)return reply.code(400).send({ok:false,message:'Joylashuv va rozilik talab qilinadi'});
    const d=p.data;
    const zones=await query<{id:number;latitude:number;longitude:number;radius_m:number}>(
      'SELECT id,latitude,longitude,radius_m FROM org_work_zones WHERE active AND (faculty_id IS NULL OR faculty_id=$1)',[user.facultyId??null]);
    const rad=Math.PI/180;
    const distances=zones.rows.map(z=>{
      const a=Math.sin((z.latitude-d.latitude)*rad/2)**2+Math.cos(d.latitude*rad)*Math.cos(z.latitude*rad)*Math.sin((z.longitude-d.longitude)*rad/2)**2;
      return {zone:z,distance:6371000*2*Math.asin(Math.sqrt(Math.min(1,Math.max(0,a))))};
    });
    const inside=distances.find(x=>x.distance+d.accuracy<=x.zone.radius_m);
    const status=d.accuracy>100||!distances.length?'unknown':inside?'inside':
      distances.every(x=>x.distance-d.accuracy>x.zone.radius_m)?'outside':'unknown';
    const row=await query('INSERT INTO org_work_checkins(user_id,zone_id,status,accuracy_m) VALUES($1,$2,$3,$4) RETURNING id,status,created_at',
      [user.id,status==='inside'?inside?.zone.id:null,status,d.accuracy]);
    return {ok:true,checkin:row.rows[0]};
  });
  app.get('/api/organization/checkins',async(req,reply)=>{
    const user=await requireAuth(req,reply); if(!user)return;
    if(user.isPreviewRole || user.primaryRole==='talaba')return reply.code(403).send({ok:false});
    const ids=(await staffScope(user)).map(r=>r.id);
    const rows=await query(`SELECT DISTINCT ON(c.user_id) c.user_id,u.full_name,c.status,c.created_at,z.name AS zone_name
      FROM org_work_checkins c JOIN users u ON u.id=c.user_id LEFT JOIN org_work_zones z ON z.id=c.zone_id
      WHERE c.user_id=ANY($1::bigint[]) AND c.created_at>=date_trunc('day',now() AT TIME ZONE 'Asia/Tashkent') AT TIME ZONE 'Asia/Tashkent'
      ORDER BY c.user_id,c.created_at DESC,c.id DESC`,[ids]);
    return {ok:true,checkins:rows.rows};
  });
  app.post('/api/organization/absences',async(req,reply)=>{
    const user=await requireAuth(req,reply); if(!user)return;
    if(user.isPreviewRole || user.primaryRole==='talaba' || !verifyCsrf(req,user))return reply.code(403).send({ok:false});
    const p=z.object({startsAt:z.preprocess(v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v)?v+':00+05:00':v,z.string().datetime({offset:true})),endsAt:z.preprocess(v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v)?v+':00+05:00':v,z.string().datetime({offset:true})),reason:z.string().trim().min(3).max(4000)}).safeParse(req.body);
    if(!p.success || Date.parse(p.data.endsAt)<=Date.parse(p.data.startsAt))return reply.code(400).send({ok:false});
    const r=await query('INSERT INTO org_absence_requests(user_id,starts_at,ends_at,reason) VALUES($1,$2,$3,$4) RETURNING *',[user.id,p.data.startsAt,p.data.endsAt,p.data.reason]);
    if(String(req.headers['content-type']).startsWith('application/x-www-form-urlencoded'))return reply.code(303).redirect(config.basePath+'/organization/absences');
    return reply.code(201).send({ok:true,absence:r.rows[0]});
  });
  app.get('/api/organization/absences',async(req,reply)=>{
    const user=await requireAuth(req,reply); if(!user)return;
    if(user.isPreviewRole || user.primaryRole==='talaba')return reply.code(403).send({ok:false});
    const ids=(await staffScope(user)).map(r=>r.id);
    const r=await query('SELECT a.*,u.full_name FROM org_absence_requests a JOIN users u ON u.id=a.user_id WHERE a.user_id=ANY($1::bigint[]) ORDER BY a.created_at DESC LIMIT 500',[ids]);
    return {ok:true,absences:r.rows};
  });
  app.post('/api/organization/absences/:id/review',async(req,reply)=>{
    const user=await requireAuth(req,reply); if(!user)return;
    if(user.isPreviewRole || !verifyCsrf(req,user))return reply.code(403).send({ok:false});
    const id=z.coerce.number().int().positive().safeParse((req.params as {id:string}).id);
    const p=z.object({status:z.enum(['approved','rejected']),note:z.string().trim().min(1).max(4000)}).safeParse(req.body);
    if(!id.success||!p.success)return reply.code(400).send({ok:false});
    const ids=(await staffScope(user)).filter(r=>canAssignStaff(user,r)).map(r=>r.id);
    const r=await query(`UPDATE org_absence_requests SET status=$2,review_note=$3,reviewer_id=$4,reviewed_at=now()
      WHERE id=$1 AND status='pending' AND user_id=ANY($5::bigint[]) RETURNING id,status`,[id.data,p.data.status,p.data.note,user.id,ids]);
    if(r.rowCount&&String(req.headers['content-type']).startsWith('application/x-www-form-urlencoded'))return reply.code(303).redirect(config.basePath+'/organization/absences');
    return reply.code(r.rowCount?200:404).send({ok:!!r.rowCount,absence:r.rows[0]});
  });

  app.post('/api/organization/contests',async(req,reply)=>{
    const user=await requireAuth(req,reply); if(!user)return;
    if(user.isPreviewRole || !verifyCsrf(req,user) || !(user.actualRole==='rektor'||(user.actualRole==='admin'&&user.permissions.has('structure.manage'))))return reply.code(403).send({ok:false});
    const p=z.object({title:z.string().trim().min(3).max(200),description:z.string().max(20000),
      registrationUntil:z.preprocess(v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v)?v+':00+05:00':v,z.string().datetime({offset:true})),startsAt:z.preprocess(v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v)?v+':00+05:00':v,z.string().datetime({offset:true})),endsAt:z.preprocess(v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v)?v+':00+05:00':v,z.string().datetime({offset:true})),
      published:z.union([z.boolean(),z.literal('yes')]).transform(v=>v===true||v==='yes').default(false)}).safeParse(req.body);
    if(!p.success)return reply.code(400).send({ok:false});
    const d=p.data;
    if(Date.parse(d.registrationUntil)>Date.parse(d.startsAt)||Date.parse(d.endsAt)<=Date.parse(d.startsAt))return reply.code(400).send({ok:false,message:'Sanalar noto‘g‘ri'});
    const result=await query('INSERT INTO org_contests(creator_id,title,description,registration_until,starts_at,ends_at,published) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *',[user.id,d.title,d.description,d.registrationUntil,d.startsAt,d.endsAt,d.published]);
    if(String(req.headers['content-type']).startsWith('application/x-www-form-urlencoded'))return reply.code(303).redirect(config.basePath+'/organization/contests');
    return reply.code(201).send({ok:true,contest:result.rows[0]});
  });
  app.post('/api/organization/tutor/assign',async(req,reply)=>{
    const user=await requireAuth(req,reply); if(!user)return;
    if(user.isPreviewRole||!verifyCsrf(req,user)||!['admin','rektor','dekan'].includes(user.actualRole))return reply.code(403).send({ok:false});
    const p=z.object({tutorId:z.coerce.number().int().positive(),groupId:z.coerce.number().int().positive(),assigned:z.boolean().default(true)}).safeParse(req.body);
    if(!p.success)return reply.code(400).send({ok:false});
    const d=p.data;
    if(!(await staffScope(user)).some(r=>r.id===d.tutorId&&r.role==='tyutor'&&canAssignStaff(user,r)))return reply.code(403).send({ok:false});
    const group=await query('SELECT id FROM groups WHERE id=$1 AND is_active AND ($2::boolean OR faculty_id=$3)',[d.groupId,user.actualRole!=='dekan',user.facultyId??null]);
    if(!group.rowCount)return reply.code(403).send({ok:false});
    if(d.assigned)await query('INSERT INTO org_tutor_groups(tutor_id,group_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[d.tutorId,d.groupId]);
    else await query('DELETE FROM org_tutor_groups WHERE tutor_id=$1 AND group_id=$2',[d.tutorId,d.groupId]);
    return {ok:true};
  });
  app.post('/api/organization/zones',async(req,reply)=>{
    const user=await requireAuth(req,reply); if(!user)return;
    if(user.isPreviewRole||!verifyCsrf(req,user)||!(user.actualRole==='rektor'||(user.actualRole==='admin'&&user.permissions.has('structure.manage'))))return reply.code(403).send({ok:false});
    const p=z.object({name:z.string().trim().min(2).max(200),facultyId:z.number().int().positive().nullable().default(null),
      latitude:z.number().min(-90).max(90),longitude:z.number().min(-180).max(180),radius:z.number().int().min(20).max(5000),active:z.boolean().default(false)}).safeParse(req.body);
    if(!p.success)return reply.code(400).send({ok:false});
    const d=p.data;
    if(d.facultyId!==null&&!(await query('SELECT id FROM faculties WHERE id=$1 AND is_active',[d.facultyId])).rowCount)return reply.code(400).send({ok:false});
    const result=await query('INSERT INTO org_work_zones(name,faculty_id,latitude,longitude,radius_m,active) VALUES($1,$2,$3,$4,$5,$6) RETURNING *',[d.name,d.facultyId,d.latitude,d.longitude,d.radius,d.active]);
    return reply.code(201).send({ok:true,zone:result.rows[0]});
  });

  app.get('/api/organization/tasks/export.xlsx',async(req,reply)=>{
    const user=await requireAuth(req,reply); if(!user)return;
    if(user.isPreviewRole||user.primaryRole==='talaba')return reply.code(403).send({ok:false});
    const p=z.object({from:z.string().datetime({offset:true}),to:z.string().datetime({offset:true})}).safeParse(req.query);
    if(!p.success||Date.parse(p.data.to)<=Date.parse(p.data.from))return reply.code(400).send({ok:false});
    const ids=(await staffScope(user)).map(r=>r.id);
    const result=await query(`SELECT t.id,t.title,t.category,t.status,t.created_at,t.due_at,
      a.full_name AS assignee,c.full_name AS creator FROM org_work_tasks t
      JOIN users a ON a.id=t.assignee_id JOIN users c ON c.id=t.creator_id
      WHERE t.created_at >= $3::timestamptz AND t.created_at < $4::timestamptz
      AND (t.creator_id=$1 OR t.assignee_id=$1 OR t.assignee_id=ANY($2::bigint[]))
      ORDER BY t.created_at DESC LIMIT 10001`,[user.id,ids,p.data.from,p.data.to]);
    if(result.rows.length>10000)return reply.code(413).send({ok:false,message:'Hisobot davrini qisqartiring'});
    const wb=new ExcelJS.Workbook();
    const sheet=wb.addWorksheet('Topshiriqlar',{views:[{state:'frozen',ySplit:1}]});
    sheet.columns=[
      {header:'ID',key:'id',width:12},{header:'Topshiriq',key:'title',width:45},
      {header:'Toifa',key:'category',width:20},{header:'Holat',key:'status',width:20},
      {header:'Ijrochi',key:'assignee',width:32},{header:'Rahbar',key:'creator',width:32},
      {header:'Yaratilgan',key:'created_at',width:26},{header:'Muddat',key:'due_at',width:26}
    ];
    const labels:Record<string,string>={assigned:'Biriktirilgan',in_progress:'Jarayonda',submitted:'Tekshiruvda',approved:'Tasdiqlangan',returned:'Qaytarilgan',cancelled:'Bekor qilingan'};
    const format=(v:unknown)=>v?new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Tashkent',dateStyle:'short',timeStyle:'short'}).format(new Date(String(v))):'';
    for(const row of result.rows)sheet.addRow({...row,status:labels[String(row.status)]??String(row.status),created_at:format(row.created_at),due_at:format(row.due_at)});
    sheet.getRow(1).font={bold:true,color:{argb:'FFFFFFFF'}};
    sheet.getRow(1).fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF166534'}};
    sheet.autoFilter='A1:H1';
    const buffer=await wb.xlsx.writeBuffer();
    return reply.header('Cache-Control','no-store').header('Content-Disposition','attachment; filename="topshiriqlar.xlsx"')
      .type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(Buffer.from(buffer));
  });

  app.post('/api/organization/tasks/:id/delegate',async(req,reply)=>{
    const user=await requireAuth(req,reply); if(!user)return;
    if(user.isPreviewRole||!verifyCsrf(req,user))return reply.code(403).send({ok:false});
    const id=z.coerce.number().int().positive().safeParse((req.params as {id:string}).id);
    const p=taskInput.safeParse(req.body);
    if(!id.success||!p.success)return reply.code(400).send({ok:false});
    const d=p.data;
    if(String(d.assigneeId)===String(user.id)||!(await staffScope(user)).some(r=>r.id===d.assigneeId&&canAssignStaff(user,r)))return reply.code(403).send({ok:false});
    const result=await withTransaction(async c=>{
      const parent=(await c.query('SELECT * FROM org_work_tasks WHERE id=$1 FOR UPDATE',[id.data])).rows[0];
      if(!parent||String(parent.assignee_id)!==String(user.id)||!['assigned','in_progress','returned'].includes(parent.status))return null;
      const due=d.dueAt??parent.due_at??null;
      if(parent.due_at&&due&&new Date(due).getTime()>new Date(parent.due_at).getTime())return null;
      const child=(await c.query(`INSERT INTO org_work_tasks(parent_id,creator_id,assignee_id,title,description,category,due_at,priority)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,[id.data,user.id,d.assigneeId,d.title,d.description,d.category,due,d.priority])).rows[0];
      await c.query('INSERT INTO org_task_events(task_id,actor_id,action,note) VALUES($1,$2,$3,$4),($5,$2,$6,$7)',
        [child.id,user.id,'assigned','',id.data,'delegated',String(child.id)]);
      return child;
    });
    return reply.code(result?201:409).send({ok:!!result,task:result});
  });
  app.get('/api/organization/tasks/:id/history',async(req,reply)=>{
    const user=await requireAuth(req,reply); if(!user)return;
    if(user.isPreviewRole||user.primaryRole==='talaba')return reply.code(403).send({ok:false});
    const id=z.coerce.number().int().positive().safeParse((req.params as {id:string}).id);
    if(!id.success)return reply.code(400).send({ok:false});
    const ids=(await staffScope(user)).map(r=>r.id);
    const task=await query('SELECT id FROM org_work_tasks WHERE id=$1 AND (creator_id=$2 OR assignee_id=$2 OR assignee_id=ANY($3::bigint[]))',[id.data,user.id,ids]);
    if(!task.rowCount)return reply.code(404).send({ok:false});
    const events=await query(`SELECT e.id,e.action,e.note,e.created_at,u.full_name AS actor_name
      FROM org_task_events e JOIN users u ON u.id=e.actor_id WHERE e.task_id=$1 ORDER BY e.created_at,e.id`,[id.data]);
    return {ok:true,events:events.rows};
  });

  app.get('/organization',async(req,reply)=>{
    const user=await requireAuth(req,reply); if(!user)return;
    if(user.isPreviewRole)return reply.code(403).send('Ruxsat yo‘q');
    const bp=config.basePath;
    const student=user.primaryRole==='talaba';
    const members=student?[]:await staffScope(user);
    const ids=members.map(r=>r.id);
    const assignable=members.filter(r=>canAssignStaff(user,r));
    const names=assignable.length?(await query('SELECT id,full_name FROM users WHERE id=ANY($1::bigint[]) ORDER BY full_name',[assignable.map(r=>r.id)])).rows:[];
    const tasks=student?[]:(await query(`SELECT t.*,u.full_name, (SELECT e.action FROM org_task_events e WHERE e.task_id=t.id ORDER BY e.id DESC LIMIT 1) AS last_action, (SELECT e.note FROM org_task_events e WHERE e.task_id=t.id AND e.action='unable' ORDER BY e.id DESC LIMIT 1) AS unable_reason, (SELECT min(e.created_at) FROM org_task_events e WHERE e.task_id=t.id AND e.action='approved') AS approved_at FROM org_work_tasks t JOIN users u ON u.id=t.assignee_id
      WHERE t.creator_id=$1 OR t.assignee_id=$1 OR t.assignee_id=ANY($2::bigint[]) ORDER BY t.created_at DESC LIMIT 50`,[user.id,ids])).rows;
    const contests=(await query('SELECT title,description,registration_until,starts_at FROM org_contests WHERE published ORDER BY starts_at DESC LIMIT 30')).rows;
    const labels:Record<string,string>={assigned:'Biriktirilgan',in_progress:'Jarayonda',submitted:'Tekshiruvda',approved:'Tasdiqlangan',returned:'Qaytarilgan',cancelled:'Bekor qilingan'};
    const evidence=student?[]:(await query('SELECT id,task_id FROM org_task_evidence WHERE task_id=ANY($1::bigint[]) ORDER BY id',[tasks.map(t=>t.id)])).rows;
    const taskCard=(t:Record<string,any>)=>{
      const late=t.due_at&&t.status!=='cancelled'?Math.max(0,Math.floor(((t.approved_at?new Date(t.approved_at).getTime():Date.now())-new Date(t.due_at).getTime())/60000)):0;
      const open=['assigned','in_progress','returned'].includes(t.status);
      const form=(action:string,inner:string)=>`<form method="post" action="${bp}/organization/tasks/${esc(t.id)}/${action}"><input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">${inner}</form>`;
      return `<div class="item-card"><div class="item-title">${esc(t.title)}</div><div class="item-meta">${esc(t.full_name)}</div><span class="badge">${esc(labels[String(t.status)]??t.status)}</span><span class="badge ${t.priority==='urgent'?'badge-err':t.priority==='important'?'badge-warn':''}">${t.priority==='urgent'?'Shoshilinch':t.priority==='important'?'Muhim':'Oddiy'}</span><p>Muddat: ${t.due_at?esc(new Date(t.due_at).toLocaleString('uz-UZ',{timeZone:'Asia/Tashkent'})):'Belgilanmagan'}</p>${late?'<p class="alert alert-err">Kechikish: '+Math.floor(late/60)+' soat '+late%60+' daqiqa</p>':''}
      ${evidence.filter(e=>String(e.task_id)===String(t.id)).map(e=>`<a class="btn" href="${bp}/api/organization/tasks/evidence/${esc(e.id)}">Dalil #${esc(e.id)}</a>`).join('')}
      ${String(t.assignee_id)===String(user.id)&&t.status==='in_progress'&&t.last_action!=='unable'?`<form class="appeal-upload" data-endpoint="${bp}/api/organization/tasks/${esc(t.id)}/evidence"><input type="hidden" name="_csrf" value="${esc(user.csrfToken)}"><input type="file" accept="image/jpeg,image/png,image/webp" required><button class="btn">Rasmli dalil qo‘shish</button><p role="status"></p></form>`:''}
      ${t.last_action==='unable'?'<p class="alert alert-err">Ijrochi bajara olmasligini bildirdi: '+esc(t.unable_reason??'')+'</p>':''}
      ${String(t.assignee_id)===String(user.id)&&['assigned','returned'].includes(t.status)&&t.last_action!=='unable'?form('start','<button class="btn btn-primary" type="submit">Ishni boshlash</button>'):''}
      ${String(t.assignee_id)===String(user.id)&&t.status==='in_progress'&&t.last_action!=='unable'?form('submit','<textarea name="note" required maxlength="10000" placeholder="Bajarilgan ish natijasi"></textarea><button class="btn btn-primary" type="submit">Tekshiruvga yuborish</button>'):''}
      ${String(t.creator_id)===String(user.id)&&t.status==='submitted'?form('approve','<button class="btn btn-primary" type="submit">Tasdiqlash</button>')+form('return','<textarea name="note" required maxlength="10000" placeholder="Qaytarish sababi"></textarea><button class="btn" type="submit">Qayta ishlashga qaytarish</button>'):''}
      ${open&&String(t.assignee_id)===String(user.id)&&t.last_action!=='unable'?form('unable','<textarea name="reason" required maxlength="2000" placeholder="Bajara olmaslik sababi"></textarea><button class="btn" type="submit">Bajara olmayman</button>'):''}
      ${open&&String(t.creator_id)===String(user.id)&&t.last_action==='unable'&&names.some(n=>String(n.id)!==String(t.assignee_id))?form('reassign','<select name="assigneeId" required>'+names.filter(n=>String(n.id)!==String(t.assignee_id)).map(n=>'<option value="'+esc(n.id)+'">'+esc(n.full_name)+'</option>').join('')+'</select><button class="btn btn-primary" type="submit">Boshqa xodimga yo‘naltirish</button>'):''}</div>`;
    };
    const bodyHtml=`<div class="hero-banner"><div><h2>Tashkilot markazi</h2><p class="section-sub">Topshiriqlar va universitet tanlovlari</p></div></div>
      ${student?'':`<div class="item-grid"><div class="item-card"><div class="item-title">Vakolatdagi xodimlar</div><h2>${ids.length}</h2></div><div class="item-card"><div class="item-title">So‘nggi topshiriqlar</div><h2>${tasks.length}</h2></div></div>
      <script defer src="${bp}/public/appeal-upload.js"></script><h3>Topshiriqlar</h3>${names.length?`<form class="card" method="post" action="${bp}/organization/task-create"><h3>Yangi topshiriq</h3><input type="hidden" name="_csrf" value="${esc(user.csrfToken)}"><div class="field"><label for="org-assignee">Ijrochi</label><select id="org-assignee" name="assigneeId" required>${names.map(n=>`<option value="${esc(n.id)}">${esc(n.full_name)}</option>`).join('')}</select></div><div class="field"><label for="org-title">Topshiriq nomi</label><input id="org-title" name="title" maxlength="200" required></div><div class="field"><label for="org-desc">Tavsif</label><textarea id="org-desc" name="description" maxlength="10000"></textarea></div><div class="field"><label for="org-priority">Muhimlik darajasi</label><select id="org-priority" name="priority"><option value="normal">Oddiy</option><option value="important">Muhim</option><option value="urgent">Shoshilinch</option></select></div><div class="field"><label for="org-due">Bajarish muddati (Toshkent vaqti)</label><input id="org-due" name="dueLocal" type="datetime-local" required></div><button class="btn btn-primary" type="submit">Biriktirish</button></form>`:''}<div class="item-grid">${tasks.map(taskCard).join('')||'<p>Topshiriqlar mavjud emas.</p>'}</div>`}
      <a class="btn btn-primary" href="${bp}/organization/appeals">Elektron murojaatlar</a><h3>Tanlovlar</h3><div class="item-grid">${contests.map(t=>`<div class="item-card"><div class="item-title">${esc(t.title)}</div><p>${esc(t.description)}</p><div class="item-meta">Ro‘yxatdan o‘tish: ${esc(new Date(t.registration_until).toLocaleDateString('uz-UZ',{timeZone:'Asia/Tashkent'}))}</div></div>`).join('')||'<p>Hozircha e’lon qilingan tanlovlar yo‘q.</p>'}</div>
      <a class="btn" href="${bp}/">Bosh sahifa</a>`;
    return reply.type('text/html; charset=utf-8').send(renderAppShell({user,activeKey:'organization',title:'Tashkilot markazi',bodyHtml}));
  });

  app.post('/organization/task-create',async(req,reply)=>{
    const user=await requireAuth(req,reply);if(!user)return;
    if(user.isPreviewRole||!verifyCsrf(req,user))return reply.code(403).send('Ruxsat yo‘q');
    const body=req.body as Record<string,unknown>;
    const local=String(body.dueLocal??'');
    if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)||!Number.isFinite(Date.parse(local+'+05:00'))||Date.parse(local+'+05:00')<=Date.now())return reply.code(400).send('Kelajakdagi muddatni belgilang');
    const p=taskInput.safeParse({...body,dueAt:local+':00+05:00'});
    if(!p.success)return reply.code(400).send('Topshiriq ma’lumotlari noto‘g‘ri');
    const d=p.data;
    if(!(await staffScope(user)).some(r=>r.id===d.assigneeId&&canAssignStaff(user,r)))return reply.code(403).send('Ruxsat yo‘q');
    await withTransaction(async c=>{
      const result=await c.query('INSERT INTO org_work_tasks(creator_id,assignee_id,title,description,category,due_at,priority) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id',[user.id,d.assigneeId,d.title,d.description,d.category,d.dueAt??null,d.priority]);
      await c.query('INSERT INTO org_task_events(task_id,actor_id,action) VALUES($1,$2,$3)',[result.rows[0].id,user.id,'assigned']);
    });
    return reply.code(303).redirect(config.basePath+'/organization');
  });

  app.post('/organization/tasks/:id/:action',async(req,reply)=>{
    const user=await requireAuth(req,reply);if(!user)return;
    if(user.isPreviewRole||user.primaryRole==='talaba'||!verifyCsrf(req,user))return reply.code(403).send('Ruxsat yo‘q');
    const params=req.params as {id:string;action:string};
    const id=z.coerce.number().int().positive().safeParse(params.id);
    const body=req.body as Record<string,unknown>;
    if(!id.success||!['unable','reassign','start','submit','approve','return'].includes(params.action))return reply.code(400).send('Noto‘g‘ri amal');
    const target=z.coerce.number().int().positive().safeParse(body.assigneeId);
    const reason=z.string().trim().min(1).max(2000).safeParse(body.reason);
    if(params.action==='reassign'&&(!target.success||!(await staffScope(user)).some(r=>r.id===target.data&&canAssignStaff(user,r))))return reply.code(403).send('Ruxsat yo‘q');
    const result=await withTransaction(async c=>{
      const t=(await c.query('SELECT * FROM org_work_tasks WHERE id=$1 FOR UPDATE',[id.data])).rows[0];
      if(!t)return 404;
      if(['unable','reassign'].includes(params.action)&&!['assigned','in_progress','returned'].includes(t.status))return 409;
      const last=(await c.query('SELECT action FROM org_task_events WHERE task_id=$1 ORDER BY id DESC LIMIT 1',[id.data])).rows[0]?.action;
      if(['start','submit','approve','return'].includes(params.action)){
        const action=params.action;
        const actor=String(user.id);
        if((action==='start'||action==='submit')?String(t.assignee_id)!==actor:String(t.creator_id)!==actor)return 403;
        if(last==='unable')return 409;
        const next=action==='start'&&['assigned','returned'].includes(t.status)?'in_progress':action==='submit'&&t.status==='in_progress'?'submitted':action==='approve'&&t.status==='submitted'?'approved':action==='return'&&t.status==='submitted'?'returned':null;
        if(!next)return 409;
        const note=z.string().trim().max(10000).default('').safeParse(body.note);
        if(!note.success||(['submit','return'].includes(action)&&!note.data))return 400;
        if(['submit','approve'].includes(action)&&(await c.query("SELECT 1 FROM org_work_tasks WHERE parent_id=$1 AND status NOT IN ('approved','cancelled') LIMIT 1",[id.data])).rowCount)return 409;
        await c.query('UPDATE org_work_tasks SET status=$2,updated_at=now() WHERE id=$1',[id.data,next]);
        await c.query('INSERT INTO org_task_events(task_id,actor_id,action,note) VALUES($1,$2,$3,$4)',[id.data,user.id,next,note.data]);
      }else if(params.action==='unable'){
        if(String(t.assignee_id)!==String(user.id)||!reason.success)return 403;
        if(last==='unable')return 409;
        await c.query('INSERT INTO org_task_events(task_id,actor_id,action,note) VALUES($1,$2,$3,$4)',[id.data,user.id,'unable',reason.data]);
      }else{
        if(String(t.creator_id)!==String(user.id)||!target.success||String(target.data)===String(t.assignee_id))return 403;
        if(last!=='unable')return 409;
        await c.query("UPDATE org_work_tasks SET assignee_id=$2,status='assigned',updated_at=now() WHERE id=$1",[id.data,target.data]);
        await c.query('INSERT INTO org_task_events(task_id,actor_id,action,note) VALUES($1,$2,$3,$4)',[id.data,user.id,'reassigned',JSON.stringify({previousAssignee:t.assignee_id,newAssignee:target.data})]);
      }
      return 200;
    });
    if(result!==200)return reply.code(result).send('Amal bajarilmadi');
    return reply.code(303).redirect(config.basePath+'/organization');
  });

  app.post('/api/organization/appeals',async(req,reply)=>{
    const user=await requireAuth(req,reply);if(!user)return;
    if(user.isPreviewRole||user.primaryRole!=='talaba'||!verifyCsrf(req,user))return reply.code(403).send({ok:false});
    const p=z.object({category:z.enum(['application','complaint','suggestion','other']),title:z.string().trim().min(3).max(200),body:z.string().trim().min(5).max(20000),againstTutor:z.union([z.literal(true),z.literal('yes')]).optional()}).safeParse(req.body);
    if(!p.success)return reply.code(400).send({ok:false});
    const result=await withTransaction(async c=>{
      const tutors=(await c.query("SELECT DISTINCT u.id FROM org_tutor_groups g JOIN users u ON u.id=g.tutor_id WHERE g.group_id=$1 AND u.is_active AND u.primary_role='tyutor'",[user.groupId??null])).rows;
      if(tutors.length!==1)return null;
      let handler=tutors[0].id;
      const confidential=!!p.data.againstTutor;
      if(confidential){
        if(p.data.category!=='complaint')return null;
        const manager=(await c.query("SELECT u.id FROM org_reporting_lines l JOIN users u ON u.id=l.manager_id WHERE l.staff_id=$1 AND u.is_active AND u.primary_role NOT IN ('talaba','tyutor')",[handler])).rows[0];
        if(!manager)return null;
        handler=manager.id;
      }
      const a=(await c.query('INSERT INTO org_appeals(applicant_id,handler_id,category,title,body,confidential,due_at) VALUES($1,$2,$3,$4,$5,$6,now()+(SELECT duration_hours * make_interval(hours => 1) FROM org_appeal_deadline_policy WHERE category=$3)) RETURNING *',[user.id,handler,p.data.category,p.data.title,p.data.body,confidential])).rows[0];
      await c.query("INSERT INTO org_appeal_events(appeal_id,actor_id,to_handler_id,action) VALUES($1,$2,$3,'created')",[a.id,user.id,handler]);
      return a;
    });
    if(result&&req.headers['content-type']?.startsWith('application/x-www-form-urlencoded'))return reply.code(303).redirect(config.basePath+'/organization/appeals');
    return reply.code(result?201:409).send({ok:!!result,appeal:result,message:result?undefined:'Murojaat uchun vakolatli qabul qiluvchi aniqlanmadi'});
  });
  app.get('/api/organization/appeals',async(req,reply)=>{
    const user=await requireAuth(req,reply);if(!user)return;
    if(user.isPreviewRole)return reply.code(403).send({ok:false});
    const ids=await appealScopeIds(user);
    const rows=await query(`SELECT a.*,u.full_name AS applicant_name,h.full_name AS handler_name FROM org_appeals a
      JOIN users u ON u.id=a.applicant_id LEFT JOIN users h ON h.id=a.handler_id
      WHERE a.applicant_id=$1 OR a.handler_id=$1 OR (NOT a.confidential AND a.handler_id=ANY($2::bigint[]))
      ORDER BY a.updated_at DESC LIMIT 200`,[user.id,ids]);
    return {ok:true,appeals:rows.rows};
  });
  app.post('/api/organization/appeals/:id/transition',async(req,reply)=>{
    const user=await requireAuth(req,reply);if(!user)return;
    if(user.isPreviewRole||!verifyCsrf(req,user))return reply.code(403).send({ok:false});
    const id=z.coerce.number().int().positive().safeParse((req.params as {id:string}).id);
    const p=z.object({action:z.enum(['accepted','escalated','resolved','reopened']),note:z.string().trim().max(20000).default('')}).safeParse(req.body);
    if(!id.success||!p.success)return reply.code(400).send({ok:false});
    const {action,note}=p.data;
    if(action!=='accepted'&&!note)return reply.code(400).send({ok:false});
    const result=await withTransaction(async c=>{
      const a=(await c.query('SELECT * FROM org_appeals WHERE id=$1 FOR UPDATE',[id.data])).rows[0];
      if(!a)return 404;
      if(action==='reopened'?String(a.applicant_id)!==String(user.id):String(a.handler_id)!==String(user.id))return 403;
      if(action==='reopened'?a.status!=='resolved':!['pending','in_review','reopened'].includes(a.status))return 409;
      let handler=a.handler_id;
      if(action==='escalated'){
        const m=(await c.query("SELECT u.id FROM org_reporting_lines l JOIN users u ON u.id=l.manager_id WHERE l.staff_id=$1 AND u.is_active AND u.primary_role<>'talaba'",[user.id])).rows[0];
        if(!m)return 409;
        const seen=await c.query('SELECT 1 FROM org_appeal_events WHERE appeal_id=$1 AND to_handler_id=$2 LIMIT 1',[id.data,m.id]);
        if(seen.rowCount)return 409;
        handler=m.id;
      }
      const status=action==='resolved'?'resolved':action==='reopened'?'reopened':action==='escalated'?'pending':'in_review';
      await c.query('UPDATE org_appeals SET handler_id=$2,status=$3,updated_at=now() WHERE id=$1',[id.data,handler,status]);
      await c.query('INSERT INTO org_appeal_events(appeal_id,actor_id,from_handler_id,to_handler_id,action,note) VALUES($1,$2,$3,$4,$5,$6)',[id.data,user.id,a.handler_id,handler,action,note]);
      return 200;
    });
    if(result===200&&req.headers['content-type']?.startsWith('application/x-www-form-urlencoded'))return reply.code(303).redirect(config.basePath+'/organization/appeals');
    return reply.code(result).send({ok:result===200});
  });

  app.get('/api/organization/reporting-lines',async(req,reply)=>{
    const user=await requireAuth(req,reply);if(!user)return;
    if(user.isPreviewRole||user.primaryRole==='talaba')return reply.code(403).send({ok:false});
    const ids=(await staffScope(user)).map(r=>r.id);
    const rows=await query(`SELECT l.staff_id,l.manager_id,s.full_name AS staff_name,m.full_name AS manager_name
      FROM org_reporting_lines l JOIN users s ON s.id=l.staff_id JOIN users m ON m.id=l.manager_id
      WHERE l.staff_id=ANY($1::bigint[]) OR l.staff_id=$2 ORDER BY s.full_name`,[ids,user.id]);
    return {ok:true,lines:rows.rows};
  });
  app.post('/api/organization/reporting-lines',async(req,reply)=>{
    const user=await requireAuth(req,reply);if(!user)return;
    if(user.isPreviewRole||!verifyCsrf(req,user)||!(user.primaryRole==='rektor'||(user.primaryRole==='admin'&&user.permissions.has('users.manage'))))return reply.code(403).send({ok:false});
    const p=z.object({staffId:z.coerce.number().int().positive(),managerId:z.coerce.number().int().positive()}).safeParse(req.body);
    if(!p.success||p.data.staffId===p.data.managerId)return reply.code(400).send({ok:false});
    const {staffId,managerId}=p.data;
    const result=await withTransaction(async c=>{
      await c.query('LOCK TABLE org_reporting_lines IN SHARE ROW EXCLUSIVE MODE');
      const people=(await c.query("SELECT id,primary_role FROM users WHERE id=ANY($1::bigint[]) AND is_active AND primary_role<>'talaba'",[[staffId,managerId]])).rows;
      if(people.length!==2)return 404;
      const staff=people.find(x=>Number(x.id)===staffId);
      if(staff?.primary_role==='rektor')return 409;
      const cycle=await c.query(`WITH RECURSIVE ancestors(id) AS (
        SELECT $1::bigint UNION SELECT l.manager_id FROM org_reporting_lines l JOIN ancestors a ON l.staff_id=a.id
      ) SELECT 1 FROM ancestors WHERE id=$2 LIMIT 1`,[managerId,staffId]);
      if(cycle.rowCount)return 409;
      await c.query('INSERT INTO org_reporting_lines(staff_id,manager_id) VALUES($1,$2) ON CONFLICT(staff_id) DO UPDATE SET manager_id=EXCLUDED.manager_id',[staffId,managerId]);
      return 200;
    });
    if(result===200&&String(req.headers['content-type']).startsWith('application/x-www-form-urlencoded'))return reply.code(303).redirect(config.basePath+'/organization/monitoring');
    return reply.code(result).send({ok:result===200});
  });
  app.get('/api/organization/appeals/:id/history',async(req,reply)=>{
    const user=await requireAuth(req,reply);if(!user)return;
    if(user.isPreviewRole)return reply.code(403).send({ok:false});
    const id=z.coerce.number().int().positive().safeParse((req.params as {id:string}).id);
    if(!id.success)return reply.code(400).send({ok:false});
    const ids=await appealScopeIds(user);
    const allowed=await query('SELECT id FROM org_appeals WHERE id=$1 AND (applicant_id=$2 OR handler_id=$2 OR (NOT confidential AND handler_id=ANY($3::bigint[])))',[id.data,user.id,ids]);
    if(!allowed.rowCount)return reply.code(404).send({ok:false});
    const events=await query(`SELECT e.id,e.action,e.note,e.created_at,u.full_name AS actor_name,h.full_name AS recipient_name
      FROM org_appeal_events e JOIN users u ON u.id=e.actor_id LEFT JOIN users h ON h.id=e.to_handler_id WHERE e.appeal_id=$1 ORDER BY e.id`,[id.data]);
    return {ok:true,events:events.rows};
  });

  app.get('/organization/appeals',async(req,reply)=>{
    const user=await requireAuth(req,reply);if(!user)return;
    if(user.isPreviewRole)return reply.code(403).send('Ruxsat yo‘q');
    const bp=config.basePath;
    const student=user.primaryRole==='talaba';
    const ids=await appealScopeIds(user);
    const rows=(await query(`SELECT a.*,u.full_name AS applicant_name,h.full_name AS handler_name,
      (SELECT e.note FROM org_appeal_events e WHERE e.appeal_id=a.id AND e.action='resolved' ORDER BY e.id DESC LIMIT 1) AS resolution
      FROM org_appeals a JOIN users u ON u.id=a.applicant_id LEFT JOIN users h ON h.id=a.handler_id
      WHERE a.applicant_id=$1 OR a.handler_id=$1 OR (NOT a.confidential AND a.handler_id=ANY($2::bigint[]))
      ORDER BY CASE WHEN a.status='resolved' THEN 1 ELSE 0 END,a.updated_at DESC LIMIT 200`,[user.id,ids])).rows;
    const csrf=`<input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">`;
    const labels:Record<string,string>={pending:'Yangi',in_review:'Ko‘rib chiqilmoqda',resolved:'Hal etilgan',reopened:'Qayta ochilgan'};
    const categories:Record<string,string>={application:'Ariza',complaint:'Shikoyat',suggestion:'Taklif',other:'Boshqa'};
    const files=(await query('SELECT id,appeal_id,mime_type FROM org_appeal_attachments WHERE appeal_id=ANY($1::bigint[]) ORDER BY id',[rows.map(a=>a.id)])).rows;
    const cards=rows.map(a=>{
      const form=(action:string,label:string,placeholder?:string)=>`<form method="post" action="${bp}/api/organization/appeals/${esc(a.id)}/transition">${csrf}<input type="hidden" name="action" value="${action}">${placeholder?`<textarea name="note" required maxlength="20000" placeholder="${esc(placeholder)}"></textarea>`:''}<button class="btn" type="submit">${label}</button></form>`;
      const handler=String(a.handler_id)===String(user.id);
      return `<div class="item-card"><div class="item-title">#${esc(a.id)} · ${esc(a.title)}</div><span class="badge">${esc(labels[a.status]??a.status)}</span><div class="item-meta">${esc(categories[a.category]??a.category)} · ${esc(a.applicant_name)} → ${esc(a.handler_name??'')}</div><p style="white-space:pre-wrap;overflow-wrap:anywhere">${esc(a.body)}</p>
      ${files.filter(f=>String(f.appeal_id)===String(a.id)).map(f=>`<a class="btn" href="${bp}/api/organization/appeals/attachments/${esc(f.id)}/image">Rasm #${esc(f.id)}</a>`).join("")}
      ${a.due_at?`<p>Muddat: ${esc(new Date(a.due_at).toLocaleString("uz-UZ",{timeZone:"Asia/Tashkent"}))}${a.status!=="resolved"&&new Date(a.due_at).getTime()<Date.now()?" · Muddati o‘tgan":""}</p>`:""}
      ${a.resolution?`<p><strong>Yakuniy javob:</strong> ${esc(a.resolution)}</p>`:''}
      ${(handler||String(a.applicant_id)===String(user.id))&&a.status!=="resolved"?`<form class="appeal-upload" data-endpoint="${bp}/api/organization/appeals/${esc(a.id)}/attachments">${csrf}<label>Rasm biriktirish <input type="file" accept="image/jpeg,image/png,image/webp" required></label><button class="btn" type="submit">Yuklash</button><p role="status"></p></form>`:""}
      ${handler&&a.status!=='resolved'?(a.status==='pending'?form('accepted','Qabul qilish'):'')+form('resolved','Hal etish','Yakuniy javob')+form('escalated','Yuqori rahbarga yuborish','Yo‘naltirish sababi'):''}
      ${String(a.applicant_id)===String(user.id)&&a.status==='resolved'?form('reopened','Qayta ochish','Qoniqmaslik sababi'):''}</div>`;
    }).join('');
    const bodyHtml=`<div class="hero-banner"><div><h2>Elektron murojaatlar</h2><p class="section-sub">Ariza, shikoyat va takliflar</p></div></div>
      ${student?`<form class="card" method="post" action="${bp}/api/organization/appeals">${csrf}<h3>Yangi murojaat</h3><label for="appeal-category">Murojaat turi</label><select id="appeal-category" name="category"><option value="application">Ariza</option><option value="complaint">Shikoyat</option><option value="suggestion">Taklif</option><option value="other">Boshqa</option></select><label for="appeal-title">Mavzu</label><input id="appeal-title" name="title" required minlength="3" maxlength="200"><label for="appeal-body">Murojaat matni</label><textarea id="appeal-body" name="body" required minlength="5" maxlength="20000"></textarea><label><input type="checkbox" name="againstTutor" value="yes"> Shikoyat tyutorning o‘zi haqida (maxfiy, bevosita rahbariga yuboriladi)</label><p>Oddiy murojaatlar guruhingizga biriktirilgan tyutorga yuboriladi.</p><button class="btn btn-primary" type="submit">Yuborish</button></form>`:''}
      <script defer src="${bp}/public/appeal-upload.js"></script><h3>Murojaatlar</h3><div class="item-grid">${cards||'<p>Hozircha murojaatlar mavjud emas.</p>'}</div><a class="btn" href="${bp}/organization">Tashkilot markazi</a>`;
    return reply.header('Cache-Control','no-store').type('text/html; charset=utf-8').send(renderAppShell({user,activeKey:'appeals',title:'Elektron murojaatlar',bodyHtml}));
  });

  app.get('/api/organization/appeals/summary',async(req,reply)=>{
    const user=await requireAuth(req,reply);if(!user)return;
    if(user.isPreviewRole||user.primaryRole==='talaba')return reply.code(403).send({ok:false});
    const ids=(await staffScope(user)).map(r=>r.id);
    const rows=await query(`SELECT category,status,count(*)::int AS total,count(*) FILTER (WHERE status<>\'resolved\' AND due_at<now())::int AS overdue
      FROM org_appeals WHERE handler_id=$1 OR (NOT confidential AND handler_id=ANY($2::bigint[]))
      GROUP BY category,status ORDER BY category,status`,[user.id,ids]);
    return reply.header('Cache-Control','no-store').send({ok:true,summary:rows.rows});
  });

  app.post('/api/organization/appeals/:id/attachments',{bodyLimit:3000000},async(req,reply)=>{
    const user=await requireAuth(req,reply);if(!user)return;
    if(user.isPreviewRole||!verifyCsrf(req,user))return reply.code(403).send({ok:false});
    const id=z.coerce.number().int().positive().safeParse((req.params as {id:string}).id);
    const p=z.object({data:z.string().min(16).max(2796204).regex(/^[A-Za-z0-9+/]+={0,2}$/)}).safeParse(req.body);
    if(!id.success||!p.success)return reply.code(400).send({ok:false});
    const bytes=Buffer.from(p.data.data,'base64');
    if(bytes.length>2097152||bytes.toString('base64')!==p.data.data)return reply.code(400).send({ok:false});
    const mime=bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))?'image/png':
      bytes[0]===255&&bytes[1]===216&&bytes[2]===255?'image/jpeg':
      bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP'?'image/webp':null;
    if(!mime)return reply.code(415).send({ok:false});
    const result=await withTransaction(async c=>{
      const a=(await c.query('SELECT applicant_id,handler_id,status FROM org_appeals WHERE id=$1 FOR UPDATE',[id.data])).rows[0];
      if(!a||![String(a.applicant_id),String(a.handler_id)].includes(String(user.id)))return {status:404};
      if(a.status==='resolved')return {status:409};
      const count=(await c.query('SELECT count(*)::int AS total FROM org_appeal_attachments WHERE appeal_id=$1',[id.data])).rows[0].total;
      if(count>=5)return {status:409};
      const row=(await c.query('INSERT INTO org_appeal_attachments(appeal_id,uploader_id,mime_type,image_data) VALUES($1,$2,$3,$4) RETURNING id,mime_type,created_at',[id.data,user.id,mime,bytes])).rows[0];
      return {status:201,attachment:row};
    });
    return reply.code(result.status).send({ok:result.status===201,attachment:result.attachment});
  });
  app.get('/api/organization/appeals/:id/attachments',async(req,reply)=>{
    const user=await requireAuth(req,reply);if(!user)return;
    if(user.isPreviewRole)return reply.code(403).send({ok:false});
    const id=z.coerce.number().int().positive().safeParse((req.params as {id:string}).id);
    if(!id.success)return reply.code(400).send({ok:false});
    const ids=await appealScopeIds(user);
    const allowed=await query('SELECT id FROM org_appeals WHERE id=$1 AND (applicant_id=$2 OR handler_id=$2 OR (NOT confidential AND handler_id=ANY($3::bigint[])))',[id.data,user.id,ids]);
    if(!allowed.rowCount)return reply.code(404).send({ok:false});
    const rows=await query('SELECT id,mime_type,created_at,octet_length(image_data) AS size FROM org_appeal_attachments WHERE appeal_id=$1 ORDER BY id',[id.data]);
    return reply.header('Cache-Control','no-store').send({ok:true,attachments:rows.rows});
  });
  app.get('/api/organization/appeals/attachments/:id/image',async(req,reply)=>{
    const user=await requireAuth(req,reply);if(!user)return;
    if(user.isPreviewRole)return reply.code(403).send({ok:false});
    const id=z.coerce.number().int().positive().safeParse((req.params as {id:string}).id);
    if(!id.success)return reply.code(400).send({ok:false});
    const ids=await appealScopeIds(user);
    const row=(await query(`SELECT f.mime_type,f.image_data FROM org_appeal_attachments f JOIN org_appeals a ON a.id=f.appeal_id
      WHERE f.id=$1 AND (a.applicant_id=$2 OR a.handler_id=$2 OR (NOT a.confidential AND a.handler_id=ANY($3::bigint[])))`,[id.data,user.id,ids])).rows[0];
    if(!row)return reply.code(404).send({ok:false});
    return reply.header('Cache-Control','private, no-store').header('X-Content-Type-Options','nosniff').header('Content-Disposition','attachment').type(row.mime_type).send(row.image_data);
  });

  app.get('/organization/monitoring',async(req,reply)=>{
    const user=await requireAuth(req,reply);if(!user)return;
    if(user.isPreviewRole||user.primaryRole==='talaba')return reply.code(403).send('Ruxsat yo‘q');
    const members=await staffScope(user),ids=members.map(m=>m.id),bp=config.basePath;
    const [schedule,checkins,lines]=await Promise.all([
      query(`SELECT s.weekday,to_char(s.start_time,'HH24:MI') AS starts,to_char(s.end_time,'HH24:MI') AS ends,s.room,u.full_name AS teacher,g.name AS group_name,sub.name AS subject
      FROM schedules s JOIN teachers t ON t.id=s.teacher_id JOIN users u ON u.id=t.user_id JOIN groups g ON g.id=s.group_id JOIN subjects sub ON sub.id=s.subject_id
      WHERE s.is_active AND u.id=ANY($1::bigint[]) ORDER BY s.weekday,s.start_time,u.full_name LIMIT 2000`,[ids]),
      query(`SELECT DISTINCT ON(c.user_id) c.user_id,c.status,c.created_at,z.name AS zone_name FROM org_work_checkins c LEFT JOIN org_work_zones z ON z.id=c.zone_id
      WHERE c.user_id=ANY($1::bigint[]) AND c.created_at>=date_trunc('day',now() AT TIME ZONE 'Asia/Tashkent') AT TIME ZONE 'Asia/Tashkent' ORDER BY c.user_id,c.created_at DESC,c.id DESC`,[ids]),
      query(`SELECT u.full_name AS staff,m.full_name AS manager FROM org_reporting_lines l JOIN users u ON u.id=l.staff_id JOIN users m ON m.id=l.manager_id WHERE l.staff_id=ANY($1::bigint[]) ORDER BY u.full_name`,[ids])
    ]);
    const csrf=esc(user.csrfToken);
    const canManage=user.primaryRole==='rektor'||(user.primaryRole==='admin'&&user.permissions.has('users.manage'));
    const options=members.map(m=>'<option value="'+esc(m.id)+'">'+esc((m as unknown as {fullName:string}).fullName)+' · '+esc(m.role)+'</option>').join('');
    const reportingForm=canManage?`<form method="post" action="${bp}/api/organization/reporting-lines"><input type="hidden" name="_csrf" value="${csrf}"><label>Xodim<select name="staffId" required>${options}</select></label><label>Bevosita rahbar<select name="managerId" required>${options}</select></label><button class="btn" type="submit">Biriktirish</button></form>`:'';
    const canManageZones=user.primaryRole==='rektor'||(user.primaryRole==='admin'&&user.permissions.has('users.manage')&&user.permissions.has('structure.manage'));
    const zones=canManageZones?(await query("SELECT z.id,z.name,z.radius_m,z.active,f.name AS faculty FROM org_work_zones z LEFT JOIN faculties f ON f.id=z.faculty_id ORDER BY z.name")).rows:[];
    const faculties=canManageZones?(await query("SELECT id,name FROM faculties WHERE is_active ORDER BY name")).rows:[];
    const latest=new Map(checkins.rows.map(c=>[String(c.user_id),c]));
    const statuses:Record<string,string>={inside:'Hudud ichida',outside:'Hudud tashqarisida',unknown:'Aniqlanmagan'};
    const table=(headers:string[],rows:unknown[][])=>'<div style="overflow-x:auto"><table><thead><tr>'+headers.map(h=>'<th>'+esc(h)+'</th>').join('')+'</tr></thead><tbody>'+rows.map(row=>'<tr>'+row.map(v=>'<td>'+esc(String(v??'—'))+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
    const bodyHtml=`<div class="hero-banner"><div><h2>Tashkilot monitoringi</h2><p>Vakolatingiz doirasidagi xodimlar va darslar</p></div></div>
      <div class="card"><h3>Bugungi joylashuv qaydlari</h3><form id="org-checkin" data-endpoint="${bp}/api/organization/checkin"><input type="hidden" name="_csrf" value="${csrf}"><label><input type="checkbox" required> Joylashuvimni bir martalik tekshirishga roziman</label><button class="btn" type="submit">Joylashuvni tasdiqlash</button><p role="status"></p></form><script defer src="${bp}/public/org-checkin.js"></script><p>Qayd mavjud emasligi ishga kelmaganlikni anglatmaydi.</p>${table(['Xodim','Holat','Hudud','Qayd vaqti'],members.map(m=>{const c=latest.get(String(m.id));return [(m as unknown as {fullName:string}).fullName,statuses[c?.status]??'Qayd yo‘q',c?.zone_name,c?new Date(c.created_at).toLocaleString('uz-UZ',{timeZone:'Asia/Tashkent'}):'—'];}))}</div>
      <div class="card"><h3>Umumiy dars jadvali</h3><p>Ko‘pi bilan 2000 ta faol jadval yozuvi.</p>${table(['Hafta kuni','Boshlanish','Tugash','O‘qituvchi','Guruh','Fan','Xona'],schedule.rows.map(x=>[x.weekday,x.starts,x.ends,x.teacher,x.group_name,x.subject,x.room]))}</div>
      ${canManageZones?`<div class="card"><h3>Ish hududlari</h3>${table(["Hudud","Fakultet","Radius (m)","Holat"],zones.map(z=>[z.name,z.faculty??"Umumiy",z.radius_m,z.active?"Faol":"Nofaol"]))}<form method="post" action="${bp}/organization/zones"><input type="hidden" name="_csrf" value="${csrf}"><label>Hudud nomi<input name="name" required maxlength="200"></label><label>Fakultet<select name="facultyId"><option value="">Umumiy universitet hududi</option>${faculties.map(f=>`<option value="${esc(f.id)}">${esc(f.name)}</option>`).join("")}</select></label><label>Kenglik<input name="latitude" type="number" step="any" min="-90" max="90" required></label><label>Uzunlik<input name="longitude" type="number" step="any" min="-180" max="180" required></label><label>Radius (metr)<input name="radius" type="number" min="20" max="5000" required></label><button class="btn">Nofaol hudud yaratish</button></form>${zones.map(z=>`<form method="post" action="${bp}/organization/zones/${esc(z.id)}/toggle"><input type="hidden" name="_csrf" value="${csrf}"><button class="btn">${esc(z.name)}: ${z.active?"O‘chirish":"Faollashtirish"}</button></form>`).join("")}</div>`:""}<div class="card"><h3>Subordinatsiya</h3>${reportingForm}${table(['Xodim','Bevosita rahbar'],lines.rows.map(x=>[x.staff,x.manager]))}</div><a class="btn" href="${bp}/organization">Tashkilot markazi</a>`;
    return reply.header('Cache-Control','no-store').type('text/html; charset=utf-8').send(renderAppShell({user,activeKey:'monitoring',title:'Tashkilot monitoringi',bodyHtml}));
  });

  app.get('/organization/absences',async(req,reply)=>{
    const user=await requireAuth(req,reply);if(!user)return;
    if(user.isPreviewRole||user.primaryRole==='talaba')return reply.code(403).send('Ruxsat yo‘q');
    const members=await staffScope(user),ids=members.map(m=>m.id),reviewIds=new Set(members.filter(m=>canAssignStaff(user,m)).map(m=>String(m.id))),bp=config.basePath;
    const rows=(await query('SELECT a.*,u.full_name FROM org_absence_requests a JOIN users u ON u.id=a.user_id WHERE a.user_id=ANY($1::bigint[]) ORDER BY a.created_at DESC LIMIT 500',[ids])).rows;
    const csrf=`<input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">`;
    const date=(v:unknown)=>esc(new Date(String(v)).toLocaleString('uz-UZ',{timeZone:'Asia/Tashkent'}));
    const labels:Record<string,string>={pending:'Kutilmoqda',approved:'Tasdiqlangan',rejected:'Rad etilgan'};
    const bodyHtml=`<div class="hero-banner"><h2>Ishda bo‘lmaslik arizalari</h2></div><form class="card" method="post" action="${bp}/api/organization/absences">${csrf}<h3>Yangi ariza</h3><label>Boshlanish (Toshkent vaqti)<input type="datetime-local" name="startsAt" required></label><label>Tugash<input type="datetime-local" name="endsAt" required></label><label>Sabab<textarea name="reason" required minlength="3" maxlength="4000"></textarea></label><button class="btn btn-primary">Yuborish</button></form><div class="item-grid">${rows.map(a=>`<div class="item-card"><h3>${esc(a.full_name)}</h3><span class="badge">${esc(labels[a.status]??a.status)}</span><p>${date(a.starts_at)} — ${date(a.ends_at)}</p><p>${esc(a.reason)}</p>${a.review_note?`<p>Rahbar izohi: ${esc(a.review_note)}</p>`:''}${a.status==='pending'&&reviewIds.has(String(a.user_id))?`<form method="post" action="${bp}/api/organization/absences/${esc(a.id)}/review">${csrf}<textarea name="note" required maxlength="4000" placeholder="Qaror izohi"></textarea><button class="btn" name="status" value="approved">Tasdiqlash</button><button class="btn" name="status" value="rejected">Rad etish</button></form>`:''}</div>`).join('')||'<p>Arizalar mavjud emas.</p>'}</div>`;
    return reply.header('Cache-Control','no-store').type('text/html; charset=utf-8').send(renderAppShell({user,activeKey:'absences',title:'Ishda bo‘lmaslik arizalari',bodyHtml}));
  });
  app.get('/organization/tutor',async(req,reply)=>{
    const user=await requireAuth(req,reply);if(!user)return;
    if(user.isPreviewRole||user.actualRole!=='tyutor'||user.primaryRole!=='tyutor')return reply.code(403).send('Ruxsat yo‘q');
    const groups=(await query('SELECT g.id,g.name FROM org_tutor_groups tg JOIN groups g ON g.id=tg.group_id WHERE tg.tutor_id=$1 AND g.is_active ORDER BY g.name',[user.id])).rows;
    const students=(await query(`SELECT s.group_id,u.full_name FROM students s JOIN users u ON u.id=s.user_id JOIN org_tutor_groups tg ON tg.group_id=s.group_id WHERE tg.tutor_id=$1 AND u.is_active ORDER BY u.full_name`,[user.id])).rows;
    const analytics=(await query(`SELECT s.group_id,u.full_name,
      a.total,a.present,a.rate,g.grade_count,g.avg_pct
      FROM students s JOIN users u ON u.id=s.user_id
      JOIN org_tutor_groups tg ON tg.group_id=s.group_id
      JOIN groups grp ON grp.id=s.group_id AND grp.is_active
      LEFT JOIN LATERAL (SELECT count(*)::int AS total,count(*) FILTER(WHERE status IN ('present','late'))::int AS present,
        round(100.0*count(*) FILTER(WHERE status IN ('present','late'))/NULLIF(count(*),0),1) AS rate
        FROM attendance WHERE student_id=s.id AND attendance_date>=CURRENT_DATE-29 AND attendance_date<=CURRENT_DATE) a ON true
      LEFT JOIN LATERAL (SELECT count(*)::int AS grade_count,round(avg(100.0*score/NULLIF(max_score,0)),1) AS avg_pct
        FROM grades WHERE student_id=s.id AND created_at>=now()-interval '30 days') g ON true
      WHERE tg.tutor_id=$1 AND u.is_active ORDER BY grp.name,u.full_name`,[user.id])).rows;
    const analyticsHtml=groups.map(group=>`<div class="card" style="overflow-x:auto"><h3>${esc(group.name)} · 30 kunlik tahlil</h3><table><thead><tr><th>Talaba</th><th>Davomat qaydlari</th><th>Qatnashgan</th><th>Davomat %</th><th>Baholar soni</th><th>O‘rtacha %</th></tr></thead><tbody>${analytics.filter(a=>String(a.group_id)===String(group.id)).map(a=>'<tr>'+[a.full_name,a.total,a.present,a.rate??'Ma’lumot yo‘q',a.grade_count,a.avg_pct??'Ma’lumot yo‘q'].map(v=>'<td>'+esc(String(v))+'</td>').join('')+'</tr>').join('')}</tbody></table></div>`).join('');
    const bodyHtml=`<div class="hero-banner"><h2>Tyutor markazi</h2><p>Biriktirilgan guruhlar: ${groups.length} · Faol talabalar: ${students.length}</p></div><div class="item-grid">${groups.map(g=>{const list=students.filter(s=>String(s.group_id)===String(g.id));return `<div class="item-card"><h3>${esc(g.name)}</h3><p>Talabalar: ${list.length}</p><details><summary>Talabalar ro‘yxati</summary><ol>${list.map(s=>'<li>'+esc(s.full_name)+'</li>').join('')}</ol></details></div>`;}).join('')||'<p>Guruh biriktirilmagan.</p>'}</div>${analyticsHtml}<p>Davomat faqat mavjud qaydlar asosida; baho foizi rasmiy semestr bahosi emas.</p><a class="btn" href="${config.basePath}/organization/appeals">Elektron murojaatlar</a>`;
    return reply.header('Cache-Control','no-store').type('text/html; charset=utf-8').send(renderAppShell({user,activeKey:'tutor-center',title:'Tyutor markazi',bodyHtml}));
  });

  app.get('/organization/contests',async(req,reply)=>{
    const user=await requireAuth(req,reply);if(!user)return;
    if(user.isPreviewRole)return reply.code(403).send('Ruxsat yo‘q');
    const manage=user.actualRole==='rektor'||(user.actualRole==='admin'&&user.permissions.has('structure.manage')),bp=config.basePath;
    const rows=(await query(`SELECT c.*,EXISTS(SELECT 1 FROM org_contest_entries e WHERE e.contest_id=c.id AND e.user_id=$1) AS registered,
      CASE WHEN $2::boolean THEN (SELECT count(*) FROM org_contest_entries e WHERE e.contest_id=c.id) ELSE NULL END AS entries
      FROM org_contests c WHERE c.published OR $2::boolean ORDER BY c.starts_at DESC LIMIT 200`,[user.id,manage])).rows;
    const photos=(await query('SELECT id,contest_id FROM org_contest_photos WHERE contest_id=ANY($1::bigint[]) ORDER BY id',[rows.map(c=>c.id)])).rows;
    const csrf=`<input type="hidden" name="_csrf" value="${esc(user.csrfToken)}">`;
    const date=(v:unknown)=>esc(new Date(String(v)).toLocaleString('uz-UZ',{timeZone:'Asia/Tashkent'}));
    const bodyHtml=`<div class="hero-banner"><h2>Universitet tanlovlari</h2><p>Tanlovlar, ro‘yxatdan o‘tish va natijalar</p></div>
      ${manage?`<form class="card" method="post" action="${bp}/api/organization/contests">${csrf}<h3>Yangi tanlov</h3><label>Nomi<input name="title" required minlength="3" maxlength="200"></label><label>Tavsif<textarea name="description" required maxlength="20000"></textarea></label><label>Ro‘yxatdan o‘tish muddati<input type="datetime-local" name="registrationUntil" required></label><label>Boshlanish<input type="datetime-local" name="startsAt" required></label><label>Tugash<input type="datetime-local" name="endsAt" required></label><label><input type="checkbox" name="published" value="yes"> E’lon qilish</label><button class="btn btn-primary">Saqlash</button></form>`:''}
      <script defer src="${bp}/public/appeal-upload.js"></script><div class="item-grid">${rows.map(c=>{const ended=Date.parse(c.ends_at)<=Date.now(),open=c.published&&Date.parse(c.registration_until)>Date.now()&&!ended;return `<div class="item-card"><h3>${esc(c.title)}</h3><span class="badge">${!c.published?'Qoralama':ended?'Yakunlangan':open?'Ro‘yxat ochiq':'Ro‘yxat yopilgan'}</span><p style="white-space:pre-wrap">${esc(c.description)}</p><p>Ro‘yxat muddati: ${date(c.registration_until)}</p><p>Tanlov: ${date(c.starts_at)} — ${date(c.ends_at)}</p>${c.registered?'<p>Ro‘yxatdan o‘tilgan</p>':open&&user.actualRole==='talaba'?`<form method="post" action="${bp}/api/organization/contests/${esc(c.id)}/register">${csrf}<button class="btn btn-primary">Qatnashish</button></form>`:''}${ended&&c.results?`<p>Natijalar: ${esc(c.results)}</p>`:''}${photos.filter(f=>String(f.contest_id)===String(c.id)).map(f=>`<a href="${bp}/api/organization/contests/photos/${esc(f.id)}"><img loading="lazy" style="max-width:160px;max-height:120px;object-fit:contain" alt="Tanlov rasmi" src="${bp}/api/organization/contests/photos/${esc(f.id)}"></a>`).join("")}${manage?`<form class="appeal-upload" data-endpoint="${bp}/api/organization/contests/${esc(c.id)}/photos">${csrf}<input type="file" accept="image/jpeg,image/png,image/webp" required><button class="btn">Rasm qo‘shish</button><p role="status"></p></form><p>Ishtirokchilar: ${esc(c.entries)}</p><a class="btn" href="${bp}/api/organization/contests/${esc(c.id)}/entries.xlsx">Excel yuklash</a><form method="post" action="${bp}/api/organization/contests/${esc(c.id)}/manage">${csrf}<button class="btn" name="action" value="${c.published?'unpublish':'publish'}">${c.published?'E’lonni yashirish':'E’lon qilish'}</button></form>${ended?`<form method="post" action="${bp}/api/organization/contests/${esc(c.id)}/manage">${csrf}<textarea name="results" required maxlength="20000">${esc(c.results??'')}</textarea><button class="btn" name="action" value="results">Natijalarni saqlash</button></form>`:''}`:''}</div>`;}).join('')||'<p>Tanlovlar mavjud emas.</p>'}</div>`;
    return reply.header('Cache-Control','no-store').type('text/html; charset=utf-8').send(renderAppShell({user,activeKey:'contests',title:'Universitet tanlovlari',bodyHtml}));
  });
  app.post('/api/organization/contests/:id/manage',async(req,reply)=>{
    const user=await requireAuth(req,reply);if(!user)return;
    if(user.isPreviewRole||!verifyCsrf(req,user)||!(user.actualRole==='rektor'||(user.actualRole==='admin'&&user.permissions.has('structure.manage'))))return reply.code(403).send({ok:false});
    const id=z.coerce.number().int().positive().safeParse((req.params as {id:string}).id);
    const p=z.object({action:z.enum(['publish','unpublish','results']),results:z.string().trim().max(20000).optional()}).safeParse(req.body);
    if(!id.success||!p.success)return reply.code(400).send({ok:false});
    if(p.data.action==='results'&&!p.data.results)return reply.code(400).send({ok:false});
    const result=p.data.action==='results'?await query('UPDATE org_contests SET results=$2 WHERE id=$1 AND ends_at<=now() RETURNING id',[id.data,p.data.results]):await query('UPDATE org_contests SET published=$2 WHERE id=$1 RETURNING id',[id.data,p.data.action==='publish']);
    if(!result.rowCount)return reply.code(409).send({ok:false});
    if(String(req.headers['content-type']).startsWith('application/x-www-form-urlencoded'))return reply.code(303).redirect(config.basePath+'/organization/contests');
    return {ok:true};
  });

  app.get('/api/organization/contests/:id/entries.xlsx',async(req,reply)=>{
    const user=await requireAuth(req,reply);if(!user)return;
    if(user.isPreviewRole||!(user.actualRole==='rektor'||(user.actualRole==='admin'&&user.permissions.has('structure.manage'))))return reply.code(403).send({ok:false});
    const id=z.coerce.number().int().positive().safeParse((req.params as {id:string}).id);
    if(!id.success)return reply.code(400).send({ok:false});
    const contest=(await query('SELECT title FROM org_contests WHERE id=$1',[id.data])).rows[0];
    if(!contest)return reply.code(404).send({ok:false});
    const rows=(await query(`SELECT u.full_name,g.name AS group_name,e.created_at FROM org_contest_entries e JOIN users u ON u.id=e.user_id LEFT JOIN students s ON s.user_id=u.id LEFT JOIN groups g ON g.id=s.group_id WHERE e.contest_id=$1 ORDER BY e.created_at,u.full_name LIMIT 10001`,[id.data])).rows;
    if(rows.length>10000)return reply.code(413).send({ok:false});
    const book=new ExcelJS.Workbook(),sheet=book.addWorksheet('Ishtirokchilar',{views:[{state:'frozen',ySplit:1}]});
    sheet.columns=[{header:'№',width:8},{header:'F.I.Sh.',width:42},{header:'Guruh',width:22},{header:'Ro‘yxatdan o‘tgan vaqt',width:30}];
    rows.forEach((r,i)=>sheet.addRow([i+1,String(r.full_name),String(r.group_name??''),new Date(r.created_at).toLocaleString('uz-UZ',{timeZone:'Asia/Tashkent'})]));
    sheet.getRow(1).font={bold:true,color:{argb:'FFFFFFFF'}};
    sheet.getRow(1).fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF087F5B'}};
    sheet.autoFilter='A1:D1';
    return reply.header('Cache-Control','private, no-store').header('Content-Disposition','attachment; filename="contest-'+id.data+'-entries.xlsx"').type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(Buffer.from(await book.xlsx.writeBuffer()));
  });

  app.post('/api/organization/contests/:id/photos',{bodyLimit:3000000},async(req,reply)=>{
    const user=await requireAuth(req,reply);if(!user)return;
    if(user.isPreviewRole||!verifyCsrf(req,user)||!(user.actualRole==='rektor'||(user.actualRole==='admin'&&user.permissions.has('structure.manage'))))return reply.code(403).send({ok:false});
    const id=z.coerce.number().int().positive().safeParse((req.params as {id:string}).id);
    const p=z.object({data:z.string().min(16).max(2796204).regex(/^[A-Za-z0-9+/]+={0,2}$/)}).safeParse(req.body);
    if(!id.success||!p.success)return reply.code(400).send({ok:false});
    const bytes=Buffer.from(p.data.data,'base64');
    if(bytes.length>2097152||bytes.toString('base64')!==p.data.data)return reply.code(400).send({ok:false});
    const mime=bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))?'image/png':bytes[0]===255&&bytes[1]===216&&bytes[2]===255?'image/jpeg':bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP'?'image/webp':null;
    if(!mime)return reply.code(415).send({ok:false});
    const status=await withTransaction(async c=>{
      if(!(await c.query('SELECT id FROM org_contests WHERE id=$1 FOR UPDATE',[id.data])).rowCount)return 404;
      if(Number((await c.query('SELECT count(*) AS n FROM org_contest_photos WHERE contest_id=$1',[id.data])).rows[0].n)>=20)return 409;
      await c.query('INSERT INTO org_contest_photos(contest_id,uploader_id,mime_type,image_data) VALUES($1,$2,$3,$4)',[id.data,user.id,mime,bytes]);return 201;
    });
    return reply.code(status).send({ok:status===201});
  });
  app.get('/api/organization/contests/photos/:id',async(req,reply)=>{
    const user=await requireAuth(req,reply);if(!user)return;
    if(user.isPreviewRole)return reply.code(403).send({ok:false});
    const id=z.coerce.number().int().positive().safeParse((req.params as {id:string}).id);
    if(!id.success)return reply.code(400).send({ok:false});
    const manage=user.actualRole==='rektor'||(user.actualRole==='admin'&&user.permissions.has('structure.manage'));
    const row=(await query('SELECT p.mime_type,p.image_data FROM org_contest_photos p JOIN org_contests c ON c.id=p.contest_id WHERE p.id=$1 AND (c.published OR $2::boolean)',[id.data,manage])).rows[0];
    if(!row)return reply.code(404).send({ok:false});
    return reply.header('Cache-Control','private, no-store').header('X-Content-Type-Options','nosniff').type(row.mime_type).send(row.image_data);
  });

  app.post('/organization/zones',async(req,reply)=>{
    const user=await requireAuth(req,reply);if(!user)return;
    if(user.isPreviewRole||!verifyCsrf(req,user)||!(user.actualRole==='rektor'||(user.actualRole==='admin'&&user.permissions.has('users.manage')&&user.permissions.has('structure.manage'))))return reply.code(403).send({ok:false});
    const p=z.object({name:z.string().trim().min(2).max(200),facultyId:z.preprocess(v=>v===''||v===undefined?null:v,z.coerce.number().int().positive().nullable()),latitude:z.coerce.number().min(-90).max(90),longitude:z.coerce.number().min(-180).max(180),radius:z.coerce.number().int().min(20).max(5000)}).safeParse(req.body);
    if(!p.success)return reply.code(400).send({ok:false});
    if(p.data.facultyId!==null&&!(await query('SELECT id FROM faculties WHERE id=$1 AND is_active',[p.data.facultyId])).rowCount)return reply.code(400).send({ok:false});
    await query('INSERT INTO org_work_zones(name,latitude,longitude,radius_m,active,faculty_id) VALUES($1,$2,$3,$4,false,$5)',[p.data.name,p.data.latitude,p.data.longitude,p.data.radius,p.data.facultyId]);
    return reply.code(303).redirect(config.basePath+'/organization/monitoring');
  });
  app.post('/organization/zones/:id/toggle',async(req,reply)=>{
    const user=await requireAuth(req,reply);if(!user)return;
    if(user.isPreviewRole||!verifyCsrf(req,user)||!(user.actualRole==='rektor'||(user.actualRole==='admin'&&user.permissions.has('users.manage')&&user.permissions.has('structure.manage'))))return reply.code(403).send({ok:false});
    const id=z.coerce.number().int().positive().safeParse((req.params as {id:string}).id);
    if(!id.success)return reply.code(400).send({ok:false});
    const result=await query('UPDATE org_work_zones SET active=NOT active WHERE id=$1 RETURNING id',[id.data]);
    if(!result.rowCount)return reply.code(404).send({ok:false});
    return reply.code(303).redirect(config.basePath+'/organization/monitoring');
  });

  app.get('/organization/reports',async(req,reply)=>{
    const user=await requireAuth(req,reply);if(!user)return;
    if(user.isPreviewRole||user.primaryRole==='talaba')return reply.code(403).send('Ruxsat yo‘q');
    const p=z.object({period:z.enum(['day','week','month','quarter','year']).default('month'),from:z.string().regex(/^\d{4}-\d{2}-\d{2}$/).default('2026-01-01'),to:z.string().regex(/^\d{4}-\d{2}-\d{2}$/).default(new Date().toISOString().slice(0,10))}).safeParse(req.query);
    if(!p.success)return reply.code(400).send('Sanalar noto‘g‘ri');
    const {period,from,to}=p.data;
    const start=Date.parse(from+'T00:00:00+05:00'),end=Date.parse(to+'T00:00:00+05:00')+86400000;
    if(!Number.isFinite(start)||!Number.isFinite(end)||end<=start||end-start>3660*86400000)return reply.code(400).send('Davr noto‘g‘ri');
    const ids=(await staffScope(user)).map(m=>m.id);
    const rows=(await query(`SELECT to_char(date_trunc($1,t.created_at AT TIME ZONE 'Asia/Tashkent'),'YYYY-MM-DD') AS period,
      count(*)::int AS total,count(*) FILTER(WHERE t.status='approved')::int AS approved,
      count(*) FILTER(WHERE t.status='submitted')::int AS submitted,
      count(*) FILTER(WHERE t.status='returned')::int AS returned,
      count(*) FILTER(WHERE t.due_at<now() AND t.status NOT IN ('approved','cancelled'))::int AS overdue
      FROM org_work_tasks t WHERE t.created_at >= $2::timestamptz AND t.created_at < $3::timestamptz
      AND (t.creator_id=$4 OR t.assignee_id=$4 OR t.assignee_id=ANY($5::bigint[])) GROUP BY 1 ORDER BY 1`,[period,new Date(start).toISOString(),new Date(end).toISOString(),user.id,ids])).rows;
    const periods:Record<string,string>={day:'Kunlik',week:'Haftalik',month:'Oylik',quarter:'Choraklik',year:'Yillik'};
    const bodyHtml=`<div class="hero-banner"><h2>Topshiriqlar hisoboti</h2><p>Yaratilgan sana bo‘yicha guruhlangan joriy holatlar</p></div><form class="card" method="get"><label>Davr<select name="period">${Object.entries(periods).map(([k,v])=>`<option value="${k}" ${k===period?'selected':''}>${v}</option>`).join('')}</select></label><label>Dan<input type="date" name="from" value="${esc(from)}"></label><label>Gacha<input type="date" name="to" value="${esc(to)}"></label><button class="btn">Hisoblash</button></form><div class="card" style="overflow-x:auto"><table><thead><tr><th>Davr</th><th>Jami</th><th>Tasdiqlangan</th><th>Tekshiruvda</th><th>Qaytarilgan</th><th>Muddati o‘tgan</th></tr></thead><tbody>${rows.map(r=>'<tr>'+[r.period,r.total,r.approved,r.submitted,r.returned,r.overdue].map(v=>'<td>'+esc(String(v))+'</td>').join('')+'</tr>').join('')}</tbody></table><a class="btn" href="${config.basePath}/api/organization/tasks/export.xlsx?from=${encodeURIComponent(new Date(start).toISOString())}&amp;to=${encodeURIComponent(new Date(end).toISOString())}">Excel yuklash</a></div>`;
    return reply.header('Cache-Control','no-store').type('text/html; charset=utf-8').send(renderAppShell({user,activeKey:'reports',title:'Topshiriqlar hisoboti',bodyHtml}));
  });

  app.post('/api/organization/tasks/:id/evidence',{bodyLimit:3000000},async(req,reply)=>{
    const user=await requireAuth(req,reply);if(!user)return;
    if(user.isPreviewRole||user.primaryRole==='talaba'||!verifyCsrf(req,user))return reply.code(403).send({ok:false});
    const id=z.coerce.number().int().positive().safeParse((req.params as {id:string}).id);
    const p=z.object({data:z.string().min(16).max(2796204).regex(/^[A-Za-z0-9+/]+={0,2}$/)}).safeParse(req.body);
    if(!id.success||!p.success)return reply.code(400).send({ok:false});
    const bytes=Buffer.from(p.data.data,'base64');
    if(bytes.length>2097152||bytes.toString('base64')!==p.data.data)return reply.code(400).send({ok:false});
    const mime=bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))?'image/png':bytes[0]===255&&bytes[1]===216&&bytes[2]===255?'image/jpeg':bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP'?'image/webp':null;
    if(!mime)return reply.code(415).send({ok:false});
    const status=await withTransaction(async c=>{
      const t=(await c.query('SELECT assignee_id,status FROM org_work_tasks WHERE id=$1 FOR UPDATE',[id.data])).rows[0];
      if(!t||String(t.assignee_id)!==String(user.id))return 404;
      if(t.status!=='in_progress')return 409;
      if(Number((await c.query('SELECT count(*) AS n FROM org_task_evidence WHERE task_id=$1',[id.data])).rows[0].n)>=10)return 409;
      await c.query('INSERT INTO org_task_evidence(task_id,uploader_id,mime_type,image_data) VALUES($1,$2,$3,$4)',[id.data,user.id,mime,bytes]);return 201;
    });
    return reply.code(status).send({ok:status===201});
  });
  app.get('/api/organization/tasks/evidence/:id',async(req,reply)=>{
    const user=await requireAuth(req,reply);if(!user)return;
    if(user.isPreviewRole||user.primaryRole==='talaba')return reply.code(403).send({ok:false});
    const id=z.coerce.number().int().positive().safeParse((req.params as {id:string}).id);
    if(!id.success)return reply.code(400).send({ok:false});
    const ids=(await staffScope(user)).map(m=>m.id);
    const row=(await query('SELECT e.mime_type,e.image_data FROM org_task_evidence e JOIN org_work_tasks t ON t.id=e.task_id WHERE e.id=$1 AND (t.creator_id=$2 OR t.assignee_id=$2 OR t.assignee_id=ANY($3::bigint[]))',[id.data,user.id,ids])).rows[0];
    if(!row)return reply.code(404).send({ok:false});
    return reply.header('Cache-Control','private, no-store').header('X-Content-Type-Options','nosniff').type(row.mime_type).send(row.image_data);
  });

  app.get('/organization/notifications',async(req,reply)=>{
    const user=await requireAuth(req,reply);if(!user)return;
    if(user.isPreviewRole||user.actualRole!==user.primaryRole)return reply.code(403).send('Ruxsat yo‘q');
    const student=user.primaryRole==='talaba',bp=config.basePath;
    const reviewIds=student?[]:(await staffScope(user)).filter(m=>canAssignStaff(user,m)).map(m=>m.id);
    const [tasks,appeals,absences]=await Promise.all([
      student?Promise.resolve({rows:[]}):query(`SELECT id,title,status,due_at,assignee_id,creator_id FROM org_work_tasks
        WHERE (assignee_id=$1 AND status IN ('assigned','in_progress','returned')) OR (creator_id=$1 AND status='submitted')
        ORDER BY due_at ASC NULLS LAST LIMIT 100`,[user.id]),
      query(`SELECT id,title,status,due_at,handler_id FROM org_appeals WHERE (handler_id=$1 AND status IN ('pending','in_review','reopened')) OR (applicant_id=$1 AND status='resolved') ORDER BY updated_at DESC LIMIT 100`,[user.id]),
      student?Promise.resolve({rows:[]}):query(`SELECT a.id,a.status,u.full_name FROM org_absence_requests a JOIN users u ON u.id=a.user_id WHERE (a.user_id=$1 AND a.status IN ('approved','rejected')) OR (a.user_id=ANY($2::bigint[]) AND a.status='pending') ORDER BY a.created_at DESC LIMIT 100`,[user.id,reviewIds])
    ]);
    const item=(title:unknown,detail:string,url:string)=>`<div class="item-card"><h3>${esc(String(title))}</h3><p>${esc(detail)}</p><a class="btn" href="${bp}${url}">Ko‘rish</a></div>`;
    const deadline=(v:unknown)=>v&&Date.parse(String(v))<Date.now()?' · Muddati o‘tgan':v&&Date.parse(String(v))-Date.now()<86400000?' · 24 soatdan kam qoldi':'';
    const bodyHtml=`<div class="hero-banner"><h2>Bildirishnomalar</h2><p>Joriy vazifalar va qarorlar · har ochilganda yangilanadi</p></div><h3>Topshiriqlar (${tasks.rows.length})</h3><div class="item-grid">${tasks.rows.map(t=>item(t.title,(t.status==='submitted'?'Tekshirish kerak':t.status==='returned'?'Qayta ishlash kerak':'Bajarish kerak')+deadline(t.due_at),'/organization')).join('')||'<p>Faol bildirishnoma yo‘q.</p>'}</div><h3>Murojaatlar (${appeals.rows.length})</h3><div class="item-grid">${appeals.rows.map(a=>item(a.title,(a.status==='resolved'?'Javob berildi':'Ko‘rib chiqish kerak')+(a.status==='resolved'?'':deadline(a.due_at)),'/organization/appeals')).join('')||'<p>Faol bildirishnoma yo‘q.</p>'}</div><h3>Arizalar (${absences.rows.length})</h3><div class="item-grid">${absences.rows.map(a=>item(a.full_name,a.status==='pending'?'Arizani ko‘rib chiqish kerak':a.status==='approved'?'Ariza tasdiqlandi':'Ariza rad etildi','/organization/absences')).join('')||'<p>Faol bildirishnoma yo‘q.</p>'}</div>`;
    return reply.header('Cache-Control','no-store').type('text/html; charset=utf-8').send(renderAppShell({user,activeKey:'notifications',title:'Bildirishnomalar',bodyHtml}));
  });
}
