/** Run only on a disposable local PostgreSQL cluster over a Unix socket:
 * JH_TEST_PG_SOCKET=/path/to/socket JH_TEST_PG_PORT=55432 node tests/integration/advanced-builder-concurrency.mjs
 * Creates and drops a randomly named database; never accepts TCP/production URLs.
 */
import { Client } from 'pg';
import { readFile, readdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

const socket = process.env.JH_TEST_PG_SOCKET;
if (!socket?.startsWith('/') || socket.includes('..') || !process.env.JH_TEST_PG_PORT) throw new Error('Set an absolute disposable PostgreSQL socket and port; TCP is forbidden.');
const config = { host: socket, port: Number(process.env.JH_TEST_PG_PORT), user: process.env.USER, database: 'postgres' };
const dbName = `jobhub_test_${randomBytes(8).toString('hex')}`;
const root = new Client(config); await root.connect();
const clients = [];
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const ADMIN=uuid(11000), COURSE=uuid(11002), PLAN=uuid(11003);
const subjects=[uuid(11010),uuid(11011),uuid(11012)], topics=[uuid(11020),uuid(11021),uuid(11022)];
const sections=subjects.map((subject_id,i)=>({subject_id,topic_ids:[topics[i]],subtopic_ids:[],count:[30,30,40][i],previous_max:[18,18,24][i],hard_count:[21,21,28][i]}));
async function connect(asAdmin=false) {
  const c=new Client({...config,database:dbName}); await c.connect(); clients.push(c);
  await c.query(`set statement_timeout='15s'; set lock_timeout='8s'`);
  if (asAdmin) { await c.query(`select set_config('request.jwt.claim.sub',$1,false)`,[ADMIN]); await c.query('set role authenticated'); }
  return c;
}
async function scalar(c,sql,args=[]) { return Object.values((await c.query(sql,args)).rows[0])[0]; }
async function waitBlocked(observer, pid) {
  const deadline=Date.now()+5000;
  while (Date.now()<deadline) {
    if (await scalar(observer,`select wait_event_type='Lock' from pg_stat_activity where pid=$1`,[pid])) return;
    await new Promise(resolve=>setTimeout(resolve,20));
  }
  throw new Error(`backend ${pid} did not reach the expected lock`);
}
const create = (c,date,manual=false) => c.query(`select public.jh_create_advanced_exam_draft($1,$2,$3,$4::jsonb) result`,[COURSE,PLAN,date,manual?JSON.stringify(sections):null]);
try {
  // Cluster-wide roles are created only in a test cluster designated by the caller.
  await root.query(`do $$ begin if not exists(select 1 from pg_roles where rolname='postgres') then create role postgres superuser nologin; end if; if not exists(select 1 from pg_roles where rolname='anon') then create role anon nologin; end if; if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if; if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role nologin bypassrls; end if; end $$`);
  await root.query(`create database ${dbName}`);
  const owner=await connect();
  await owner.query(`create schema auth; create table auth.users (id uuid primary key default gen_random_uuid(), email text unique, raw_user_meta_data jsonb default '{}'::jsonb, created_at timestamptz default now());
    create function auth.uid() returns uuid language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claim.sub', true),''),(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub'))::uuid $$;
    create function auth.role() returns text language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claim.role', true),''),'anon') $$;
    grant usage on schema auth to anon,authenticated,service_role; grant select,insert,update on auth.users to authenticated,service_role;`);
  for (const f of (await readdir('supabase/migrations')).filter(f=>f.endsWith('.sql')).sort()) {
    try { await owner.query(await readFile(`supabase/migrations/${f}`,'utf8')); } catch(e) { throw new Error(`Migration ${f}: ${e.message}`,{cause:e}); }
  }
  await owner.query(`insert into auth.users(id,email,raw_user_meta_data) values($1,'concurrency@jobhub.test','{"full_name":"Admin"}')`,[ADMIN]);
  await owner.query(`update public.profiles set role_id='super_admin' where id=$1`,[ADMIN]);
  await owner.query(`insert into public.courses(id,slug,title_en,title_bn,status) values($1,'concurrency-course','Selection','নির্বাচন','published')`,[COURSE]);
  for (let i=0;i<3;i++) {
    await owner.query(`insert into public.subjects(id,course_id,slug,title_en,title_bn) values($1,$2,$3,'subject','বিষয়')`,[subjects[i],COURSE,`concurrency-subject-${i}`]);
    await owner.query(`insert into public.topics(id,subject_id,slug,title_en,title_bn) values($1,$2,$3,'topic','টপিক')`,[topics[i],subjects[i],`concurrency-topic-${i}`]);
  }
  await owner.query(`insert into public.routine_plans(id,course_id,title_bn,duration_days,start_date,status) values($1,$2,'প্ল্যান',30,'2032-06-01','published')`,[PLAN,COURSE]);
  for(let i=0;i<3;i++) await owner.query(`insert into public.routines(course_id,plan_id,kind,routine_date,title_bn,subject_id,topic_id,status) values($1,$2,'daily','2032-06-03','দিন',$3,$4,'published')`,[COURSE,PLAN,subjects[i],topics[i]]);
  for(let s=0;s<3;s++) for(let n=0;n<[30,30,40][s];n++) {
    const id=uuid(11100+s*50+n);
    await owner.query(`insert into public.questions(id,course_id,subject_id,topic_id,statement,option_a,option_b,option_c,option_d,correct_option,status,is_verified,fingerprint,source_type) values($1,$2,$3,$4,'Question fixture '||$5,'A','B','C','D',0,'approved',true,$6,'manual')`,[id,COURSE,subjects[s],topics[s],n,`concurrency-${s}-${n}`]);
    await owner.query(`insert into public.exam_builder_question_review(question_id,source_class,difficulty_class,question_version,reviewed_by,reason) select id,'editorial',$2,to_jsonb(q),$3,'fixture review' from public.questions q where id=$1`,[id,n<[21,21,28][s]?'hard':'easy',ADMIN]);
  }
  const a=await connect(true), b=await connect(true), observer=await connect();
  // First transaction remains open so the second creation really waits.
  await a.query('begin'); const first=(await create(a,'2032-06-04',true)).rows[0].result;
  const second=create(b,'2032-06-04',true).then(()=>null,e=>e);
  await waitBlocked(owner,b.processID); await a.query('commit');
  assert.equal((await second)?.code,'23505');
  assert.equal(await scalar(owner,`select count(*)::int from public.exam_schedules where course_id=$1 and source_routine_day='2032-06-04'`,[COURSE]),1);
  assert.equal(await scalar(owner,`select count(distinct question_id)::int from public.exam_questions where paper_id=$1`,[first.paper_id]),100);
  console.log('PASS concurrent duplicate manual creation');

  await a.query('begin'); const automatic=(await create(a,'2032-06-05')).rows[0].result;
  const secondAuto=create(b,'2032-06-05').then(()=>null,e=>e);
  await waitBlocked(owner,b.processID); await a.query('commit');
  assert.equal((await secondAuto)?.code,'23505');
  assert.equal(await scalar(owner,`select count(distinct question_id)::int from public.exam_questions where paper_id=$1`,[automatic.paper_id]),100);
  console.log('PASS concurrent duplicate automatic creation');

  // Existing draft saves serialize and leave one paper with 100 unique members.
  await a.query('begin'); await a.query(`select public.jh_save_advanced_exam_draft($1,$2::jsonb)`,[first.schedule_id,JSON.stringify(sections)]);
  const save=b.query(`select public.jh_save_advanced_exam_draft($1,$2::jsonb)`,[first.schedule_id,JSON.stringify(sections)]);
  await waitBlocked(owner,b.processID); await a.query('commit'); await save;
  assert.equal(await scalar(owner,`select count(*)::int from public.exam_papers where schedule_id=$1`,[first.schedule_id]),1);
  assert.equal(await scalar(owner,`select count(distinct question_id)::int from public.exam_questions where paper_id=$1`,[first.paper_id]),100);
  console.log('PASS concurrent saves');
  const requestKey=uuid(11990);
  await a.query('begin');
  await a.query(`select public.jh_save_advanced_exam_draft($1,$2::jsonb,$3)`,[first.schedule_id,JSON.stringify(sections),requestKey]);
  const replay=b.query(`select public.jh_save_advanced_exam_draft($1,$2::jsonb,$3) result`,[first.schedule_id,JSON.stringify(sections),requestKey]);
  await waitBlocked(observer,b.processID); await a.query('commit');
  assert.equal((await replay).rows[0].result.replayed,true);
  assert.equal(await scalar(owner,`select count(*)::int from public.exam_paper_versions where schedule_id=$1`,[first.schedule_id]),1);
  console.log('PASS concurrent regeneration retries are idempotent');

  // Two reviewers attempt the same replacement; one wins, the other must
  // observe the changed paper instead of overwriting another edit.
  const oldQuestion=uuid(11102), newQuestion=uuid(11901);
  await owner.query(`insert into public.questions(id,course_id,subject_id,topic_id,statement,option_a,option_b,option_c,option_d,correct_option,status,is_verified,fingerprint,source_type)
    values($1,$2,$3,$4,'Replacement fixture','A','B','C','D',0,'approved',true,'concurrency-replacement','manual')`,[newQuestion,COURSE,subjects[0],topics[0]]);
  await a.query(`select public.jh_review_exam_builder_question($1,'editorial','hard','reviewed')`,[newQuestion]);
  await a.query('begin');
  await a.query(`select public.jh_replace_advanced_draft_question($1,$2,$3)`,[first.schedule_id,oldQuestion,newQuestion]);
  const replacement=b.query(`select public.jh_replace_advanced_draft_question($1,$2,$3)`,[first.schedule_id,oldQuestion,newQuestion]).then(()=>null,e=>e);
  await waitBlocked(observer,b.processID); await a.query('commit');
  assert.equal((await replacement)?.code,'P0002');
  assert.equal(await scalar(owner,`select count(distinct question_id)::int from public.exam_questions where paper_id=$1`,[first.paper_id]),100);
  assert.equal(await scalar(owner,`select count(*)::int from public.exam_paper_versions where schedule_id=$1`,[first.schedule_id]),2);
  console.log('PASS concurrent replacements cannot overwrite each other');

  // A legacy insert racing a new V2 draft must not create a duplicate.
  await owner.query('begin');
  await owner.query(`insert into public.exam_schedules(course_id,title_en,title_bn,starts_at,ends_at,result_release_at,duration_minutes,question_count,total_marks,status,source_plan_id,source_routine_day) values($1,'legacy','পুরোনো','2032-06-06T17:00+06','2032-06-06T21:30+06','2032-06-06T22:00+06',60,100,100,'draft',$2,'2032-06-06')`,[COURSE,PLAN]);
  const race=create(b,'2032-06-06',true).then(()=>null,e=>e);
  await waitBlocked(observer,b.processID); await owner.query('commit');
  assert.equal((await race)?.code,'23505');
  assert.equal(await scalar(owner,`select count(*)::int from public.exam_schedules where course_id=$1 and source_routine_day='2032-06-06'`,[COURSE]),1);
  console.log('PASS legacy-first race');
  await a.query('begin'); await create(a,'2032-06-07',true);
  const legacy=owner.query(`insert into public.exam_schedules(course_id,title_en,title_bn,starts_at,ends_at,result_release_at,duration_minutes,question_count,total_marks,status,source_plan_id,source_routine_day) values($1,'legacy','পুরোনো','2032-06-07T17:00+06','2032-06-07T21:30+06','2032-06-07T22:00+06',60,100,100,'draft',$2,'2032-06-07')`,[COURSE,PLAN]).then(()=>null,e=>e);
  await waitBlocked(observer,owner.processID); await a.query('commit');
  assert.equal((await legacy)?.code,'23505');
  assert.equal(await scalar(owner,`select count(*)::int from public.exam_schedules where course_id=$1 and source_routine_day='2032-06-07'`,[COURSE]),1);
  console.log('PASS advanced-first legacy race');

  // An edit racing generation: saved selection must not certify stale content.
  await owner.query('begin');
  await owner.query(`update public.questions set statement='Changed while generation waited' where id=$1`,[uuid(11100)]);
  const editRace=create(b,'2032-06-08',true).then(()=>null,e=>e);
  await waitBlocked(observer,b.processID); await owner.query('commit');
  const editError=await editRace;
  assert.ok(editError, 'generation must reject an invalidated review');
  assert.equal(await scalar(owner,`select count(*)::int from public.exam_schedules where course_id=$1 and source_routine_day='2032-06-08'`,[COURSE]),0);
  console.log('PASS question edit race rolls back');

  // Restore one reviewed question and race verified evidence withdrawal.
  const evidence=await scalar(owner,`insert into public.evidence_records(question_id,exam_name,exam_year,match_kind,verified_by) values($1,'BCS 30',2021,'exact',$2) returning id`,[uuid(11100),ADMIN]);
  await owner.query(`update public.questions set source_type='previous',exam_name='BCS 30' where id=$1`,[uuid(11100)]);
  await a.query(`select public.jh_review_exam_builder_question($1,'previous','hard','verified evidence')`,[uuid(11100)]);
  await owner.query('begin'); await owner.query(`delete from public.evidence_records where id=$1`,[evidence]);
  const evidenceRace=create(b,'2032-06-09',true).then(()=>null,e=>e);
  await waitBlocked(observer,b.processID); await owner.query('commit');
  assert.ok(await evidenceRace, 'generation must reject withdrawn evidence');
  assert.equal(await scalar(owner,`select count(*)::int from public.exam_schedules where course_id=$1 and source_routine_day='2032-06-09'`,[COURSE]),0);
  console.log('PASS evidence withdrawal race rolls back');

  // Restore editorial classification. While an auto draft is building,
  // remove a published routine scope and ensure it is re-read after locking.
  await owner.query(`update public.questions set source_type='manual',exam_name=null where id=$1`,[uuid(11100)]);
  await a.query(`select public.jh_review_exam_builder_question($1,'editorial','hard','fixture review')`,[uuid(11100)]);
  await owner.query('begin');
  await owner.query(`update public.routines set status='draft' where plan_id=$1 and subject_id=$2 and routine_date='2032-06-03'`,[PLAN,subjects[0]]);
  const routineRace=create(b,'2032-06-10').then(()=>null,e=>e);
  await waitBlocked(observer,b.processID); await owner.query('commit');
  assert.ok(await routineRace, 'generation must reject the now-insufficient published routine');
  assert.equal(await scalar(owner,`select count(*)::int from public.exam_schedules where course_id=$1 and source_routine_day='2032-06-10'`,[COURSE]),0);
  console.log('PASS routine edit race rolls back');

  // Test the start boundary on a separate published V2 schedule, not an
  // advanced draft (advanced publication remains intentionally disabled).
  await owner.query(`select set_config('request.jwt.claim.role','service_role',false)`);
  const timed=await scalar(owner,`insert into public.exam_schedules(course_id,kind,title_en,title_bn,starts_at,ends_at,result_release_at,duration_minutes,question_count,total_marks,status,lifecycle_version)
    values($1,'daily_live','timed','সময়',clock_timestamp()+interval '1 hour',clock_timestamp()+interval '2 hours',clock_timestamp()+interval '4 hours',60,1,1,'published',2) returning id`,[COURSE]);
  const timedPaper=await scalar(owner,`insert into public.exam_papers(schedule_id,course_id,paper_type,question_count,duration_minutes,total_marks) values($1,$2,'scheduled',1,60,1) returning id`,[timed,COURSE]);
  const timedQuestion=uuid(11101);
  await owner.query(`insert into public.exam_questions(paper_id,question_id,position) values($1,$2,1)`,[timedPaper,timedQuestion]);
  const originalStatement=await scalar(owner,`select statement from public.questions where id=$1`,[timedQuestion]);
  await owner.query(`update public.exam_schedules set starts_at=clock_timestamp()+interval '3 seconds' where id=$1`,[timed]);
  await owner.query('begin');
  await owner.query(`update public.questions set statement='Must not commit across start' where id=$1`,[timedQuestion]);
  await observer.query(`select pg_sleep(3.3)`);
  const boundary=await owner.query('commit').then(()=>null,e=>e);
  assert.equal(boundary?.code,'42501');
  assert.equal(await scalar(owner,`select statement from public.questions where id=$1`,[timedQuestion]),originalStatement);
  await owner.query(`select public.jh_freeze_v2_paper($1)`,[timed]);
  await owner.query(`update public.questions set statement='Changed after freeze' where id=$1`,[timedQuestion]);
  assert.equal(await scalar(owner,`select content->>'statement' from public.exam_frozen_questions_v2 where paper_id=$1 and question_id=$2`,[timedPaper,timedQuestion]),originalStatement);
  console.log('PASS cross-start edit rollback and immutable frozen content');

  // A draft which was never published must not lock a shared bank forever.
  await owner.query(`select set_config('jh.exam_freeze_bypass','on',false)`);
  await owner.query(`update public.exam_schedules set starts_at=clock_timestamp()-interval '1 second' where id=$1`,[first.schedule_id]);
  await owner.query(`select set_config('jh.exam_freeze_bypass','off',false)`);
  await owner.query(`update public.questions set statement='Editable despite expired draft' where id=$1`,[timedQuestion]);
  console.log('PASS expired unpublished draft does not lock the question bank');
} finally {
  await Promise.allSettled(clients.map(c=>c.end()));
  await root.query(`drop database if exists ${dbName} with (force)`);
  await root.end();
}
