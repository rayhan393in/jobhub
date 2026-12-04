import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { actAs, actAsService, createDatabase, createPrivilegedUser, createUser, migrate, scalar, uuid } from "./harness";

let db: PGlite;
let createdSchedule = ""; let createdPaper = "";
const ADMIN=uuid(11000), STUDENT=uuid(11001), COURSE=uuid(11002), PLAN=uuid(11003);
const SUBJECTS=[uuid(11010),uuid(11011),uuid(11012)], TOPICS=[uuid(11020),uuid(11021),uuid(11022),uuid(11023)];
const sections=SUBJECTS.map((subject_id,i)=>({subject_id,topic_ids:[TOPICS[i]],subtopic_ids:[],count:[30,30,40][i],previous_max:[18,18,24][i],hard_count:[21,21,28][i]}));
type Item={id:string;subject_id:string;topic_id:string;source_class:string;difficulty_class:string;today:boolean};
type Preview={valid:boolean;items:Item[];reason?:string;reviewed_available?:number};
beforeAll(async()=>{
  db=await createDatabase(); await migrate(db);
  await createPrivilegedUser(db,{id:ADMIN,email:"selection-admin@jobhub.test",role:"super_admin"});
  await createUser(db,{id:STUDENT,email:"selection-student@jobhub.test"});
  await actAsService(db);
  await db.query(`insert into public.courses(id,slug,title_en,title_bn,status) values($1,'selection-course','Selection','নির্বাচন','published')`,[COURSE]);
  for(const [i,id] of SUBJECTS.entries()) await db.query(`insert into public.subjects(id,course_id,slug,title_en,title_bn) values($1,$2,$3,'subject','বিষয়')`,[id,COURSE,`selection-subject-${i}`]);
  for(const [i,id] of TOPICS.entries()) await db.query(`insert into public.topics(id,subject_id,slug,title_en,title_bn) values($1,$2,$3,'topic','টপিক')`,[id,SUBJECTS[Math.min(i,2)],`selection-topic-${i}`]);
  await db.query(`insert into public.routine_plans(id,course_id,title_bn,duration_days,start_date,status) values($1,$2,'প্ল্যান',30,'2032-06-01','published')`,[PLAN,COURSE]);
  for(let i=0;i<3;i++) await db.query(`insert into public.routines(course_id,plan_id,kind,routine_date,title_bn,subject_id,topic_id,status) values($1,$2,'daily',$3,'দিন',$4,$5,'published')`,[COURSE,PLAN,i===2?'2032-06-02':'2032-06-03',SUBJECTS[i],TOPICS[i]]);
  await db.exec(`reset role`);
  for(let section=0;section<3;section++){
    const count=[30,30,40][section],hard=[21,21,28][section];
    for(let n=0;n<count;n++) {
      const id=uuid(11100+section*50+n);
      await db.query(`insert into public.questions(id,course_id,subject_id,topic_id,statement,option_a,option_b,option_c,option_d,correct_option,status,is_verified,fingerprint,source_type) values($1,$2,$3,$4,'Question fixture '||$5,'A','B','C','D',0,'approved',true,$6,'manual')`,[id,COURSE,SUBJECTS[section],TOPICS[section],n,`select-${section}-${n}`]);
      await db.query(`insert into public.exam_builder_question_review(question_id,source_class,difficulty_class,question_version,reviewed_by,reason) select id,'editorial',$2,to_jsonb(q),$3,'fixture review' from public.questions q where id=$1`,[id,n<hard?'hard':'easy',ADMIN]);
    }
  }
});

describe("advanced question selection",()=>{
  it("generates a 100-question automatic preview using today's topics before earlier routine topics",async()=>{
    await actAs(db,ADMIN);
    const p=await scalar<Preview>(db,`select public.jh_preview_advanced_exam($1,$2,'2032-06-03',null)`,[COURSE,PLAN]);
    expect(p.valid).toBe(true); expect(p.items).toHaveLength(100);
    expect(new Set(p.items.map(i=>i.id)).size).toBe(100);
    expect(p.items.filter(i=>i.today)).toHaveLength(60);
    expect(p.items.filter(i=>i.difficulty_class==='hard')).toHaveLength(70);
    expect(p.items.filter(i=>i.difficulty_class==='easy')).toHaveLength(30);
    expect(p.items.every(i=>i.source_class==='editorial')).toBe(true);
    expect(p.items.every(i=>TOPICS.slice(0,3).includes(i.topic_id))).toBe(true);
  });
  it("uses the closest classified automatic difficulty split when 70/30 is impossible without inventing labels",async()=>{
    await actAs(db,ADMIN);
    for(let n=0;n<5;n++) await db.query(`select public.jh_review_exam_builder_question($1,'editorial','easy','reclassified by reviewer')`,[uuid(11100+n)]);
    const p=await scalar<Preview>(db,`select public.jh_preview_advanced_exam($1,$2,'2032-06-03',null)`,[COURSE,PLAN]);
    expect(p.valid).toBe(true); expect(p.items).toHaveLength(100);
    expect(p.items.filter(i=>i.difficulty_class==='hard')).toHaveLength(65);
    expect(p.items.filter(i=>i.difficulty_class==='easy')).toHaveLength(35);
    const manual=await scalar<Preview>(db,`select public.jh_preview_advanced_exam($1,$2,'2032-06-03',$3::jsonb)`,[COURSE,PLAN,JSON.stringify(sections)]);
    expect(manual.valid).toBe(false);
    for(let n=0;n<5;n++) await db.query(`select public.jh_review_exam_builder_question($1,'editorial','hard','review restored')`,[uuid(11100+n)]);
  });
  it("prioritizes the current day's eligible questions over the automatic difficulty target",async()=>{
    await db.exec('reset role');
    for(let n=0;n<15;n++) {
      const id=uuid(11800+n);
      await db.query(`insert into public.questions(id,course_id,subject_id,topic_id,statement,option_a,option_b,option_c,option_d,correct_option,status,is_verified,fingerprint,source_type) values($1,$2,$3,$4,'Priority fixture','A','B','C','D',0,'approved',true,$5,'manual')`,[id,COURSE,SUBJECTS[0],TOPICS[0],`priority-${n}`]);
      await db.query(`insert into public.exam_builder_question_review(question_id,source_class,difficulty_class,question_version,reviewed_by,reason) select id,'editorial','easy',to_jsonb(q),$2,'fixture review' from public.questions q where id=$1`,[id,ADMIN]);
    }
    await actAs(db,ADMIN);
    const p=await scalar<Preview>(db,`select public.jh_preview_advanced_exam($1,$2,'2032-06-03',null)`,[COURSE,PLAN]);
    expect(p.valid).toBe(true); expect(p.items.filter(i=>i.today)).toHaveLength(75);
    expect(p.items.filter(i=>i.difficulty_class==='hard')).toHaveLength(67);
    expect(p.items.filter(i=>i.difficulty_class==='easy')).toHaveLength(33);
    await db.exec('reset role');
    for(let n=0;n<15;n++) { await db.query(`delete from public.exam_builder_question_review where question_id=$1`,[uuid(11800+n)]); await db.query(`delete from public.questions where id=$1`,[uuid(11800+n)]); }
  });
  it("matches all three independent manual section counts and difficulty targets",async()=>{
    await actAs(db,ADMIN);
    const p=await scalar<Preview>(db,`select public.jh_preview_advanced_exam($1,$2,'2032-06-03',$3::jsonb)`,[COURSE,PLAN,JSON.stringify(sections)]);
    expect(p.valid).toBe(true);
    expect(SUBJECTS.map(id=>p.items.filter(i=>i.subject_id===id).length)).toEqual([30,30,40]);
    expect(SUBJECTS.map(id=>p.items.filter(i=>i.subject_id===id && i.difficulty_class==='hard').length)).toEqual([21,21,28]);
    expect(new Set(p.items.map(i=>i.id)).size).toBe(100);
  });
  it("selects at most 60 previous-year questions and fills the rest with editorial",async()=>{
    await actAsService(db);
    for(let section=0;section<3;section++) {
      const hard=[21,21,28][section], easy=[9,9,12][section];
      const convert=[...Array(Math.floor(hard*.6)).keys(), ...Array(Math.floor(easy*.6)).keys()].map((n,i)=>i<Math.floor(hard*.6)?n:hard+n);
      for(const n of convert) {
        const id=uuid(11100+section*50+n);
        await db.query(`insert into public.evidence_records(question_id,exam_name,exam_year,match_kind,verified_by) values($1,'BCS 30',2021,'exact',$2)`,[id,ADMIN]);
        await db.query(`update public.questions set source_type='previous',exam_name='BCS 30' where id=$1`,[id]);
        await actAs(db,ADMIN);
        await db.query(`select public.jh_review_exam_builder_question($1,'previous',$2,'verified')`,[id,n<hard?'hard':'easy']);
        await actAsService(db);
      }
    }
    await actAs(db,ADMIN);
    const p=await scalar<Preview>(db,`select public.jh_preview_advanced_exam($1,$2,'2032-06-03',null)`,[COURSE,PLAN]);
    expect(p.valid).toBe(true);
    expect(p.items.filter(i=>i.source_class==='previous').length).toBeLessThanOrEqual(60);
    expect(p.items.filter(i=>i.source_class==='previous').length).toBeGreaterThan(0);
    expect(p.items.filter(i=>i.source_class==='editorial').length).toBeGreaterThanOrEqual(40);
    expect(p.items.filter(i=>i.difficulty_class==='hard')).toHaveLength(70);
  });
  it("creates a new manual draft with its 100-question paper in one transaction and refuses duplicates",async()=>{
    await actAs(db,STUDENT);
    await expect(db.query(`select public.jh_create_advanced_exam_draft($1,$2,'2032-06-04',$3::jsonb)`,[COURSE,PLAN,JSON.stringify(sections)])).rejects.toThrow(/requires exam.publish/i);
    await actAs(db,ADMIN);
    const result=await scalar<{valid:boolean;created:boolean;schedule_id:string;paper_id:string}>(db,
      `select public.jh_create_advanced_exam_draft($1,$2,'2032-06-04',$3::jsonb)`,[COURSE,PLAN,JSON.stringify(sections)]);
    expect(result).toMatchObject({valid:true,created:true});
    createdSchedule=result.schedule_id; createdPaper=result.paper_id;
    await expect(db.query(`select public.jh_create_advanced_exam_draft($1,$2,'2032-06-04',$3::jsonb)`,[COURSE,PLAN,JSON.stringify(sections)])).rejects.toThrow(/already exists/i);
    await actAsService(db);
    expect(await scalar<number>(db,`select count(*)::int from public.exam_questions where paper_id=$1`,[result.paper_id])).toBe(100);
    expect(await scalar<string>(db,`select status from public.exam_schedules where id=$1`,[result.schedule_id])).toBe('draft');
    await expect(db.query(`insert into public.exam_schedules(course_id,title_en,title_bn,starts_at,ends_at,result_release_at,
      duration_minutes,question_count,total_marks,status,source_plan_id,source_routine_day)
      values($1,'legacy','পুরোনো','2032-06-04T17:00+06','2032-06-04T21:30+06','2032-06-04T22:00+06',60,100,100,'draft',$2,'2032-06-04')`,[COURSE,PLAN])).rejects.toThrow(/already exists/i);
  });
  it("preflights saved manual drafts and fails closed on stale reviews or incomplete papers",async()=>{
    await actAs(db,STUDENT);
    await expect(db.query(`select public.jh_validate_advanced_exam_draft($1)`,[createdSchedule])).rejects.toThrow(/requires exam.publish/i);
    await actAs(db,ADMIN);
    const good=await scalar<{valid:boolean;count:number;publication_enabled:boolean}>(db,`select public.jh_validate_advanced_exam_draft($1)`,[createdSchedule]);
    expect(good).toMatchObject({valid:true,count:100,publication_enabled:false});
    await actAsService(db);
    await db.query(`update public.questions set statement='Stale review example' where id=$1`,[uuid(11120)]);
    await actAs(db,ADMIN);
    let bad=await scalar<{valid:boolean;reasons:string[]}>(db,`select public.jh_validate_advanced_exam_draft($1)`,[createdSchedule]);
    expect(bad.valid).toBe(false); expect(bad.reasons).toContain('review_required');
    await db.query(`select public.jh_review_exam_builder_question($1,'editorial','hard','review restored')`,[uuid(11120)]);
    await actAsService(db);
    await db.query(`update public.evidence_records set verified_by=null where question_id=$1`,[uuid(11100)]);
    await actAs(db,ADMIN);
    bad=await scalar(db,`select public.jh_validate_advanced_exam_draft($1)`,[createdSchedule]);
    expect(bad.valid).toBe(false); expect(bad.reasons).toContain('review_required');
    await actAsService(db);
    await db.query(`update public.evidence_records set verified_by=$2 where question_id=$1`,[uuid(11100),ADMIN]);
    const position=await scalar<number>(db,`select position from public.exam_questions where paper_id=$1 and question_id=$2`,[createdPaper,uuid(11120)]);
    await db.query(`delete from public.exam_questions where paper_id=$1 and question_id=$2`,[createdPaper,uuid(11120)]);
    await actAs(db,ADMIN);
    bad=await scalar(db,`select public.jh_validate_advanced_exam_draft($1)`,[createdSchedule]);
    expect(bad.valid).toBe(false); expect(bad.reasons).toContain('incomplete_or_duplicate');
    await actAsService(db);
    await db.query(`insert into public.exam_questions(paper_id,question_id,position,marks) values($1,$2,$3,1)`,[createdPaper,uuid(11120),position]);
    await actAs(db,ADMIN);
    expect(await scalar(db,`select public.jh_validate_advanced_exam_draft($1)`,[createdSchedule])).toMatchObject({valid:true,count:100});
  });
  it("regenerates with a stable request key and replay cannot overwrite a newer version",async()=>{
    await actAs(db,ADMIN);
    const query=`select public.jh_save_advanced_exam_draft($1,$2::jsonb,$3::uuid)`;
    const args=[createdSchedule,JSON.stringify(sections)];
    const first=await scalar<{valid:boolean;preview:Preview}>(db,query,[...args,uuid(99001)]);
    expect(first.valid).toBe(true); expect(first.preview.items).toHaveLength(100);
    const second=await scalar<{valid:boolean;preview:Preview}>(db,query,[...args,uuid(99002)]);
    expect(second.valid).toBe(true);
    expect(second.preview.items.map(x=>x.id)).not.toEqual(first.preview.items.map(x=>x.id));
    const replay=await scalar<{unchanged:boolean;replayed:boolean;preview:Preview}>(db,query,[...args,uuid(99001)]);
    expect(replay).toMatchObject({unchanged:true,replayed:true});
    expect(replay.preview.items.map(x=>x.id)).toEqual(second.preview.items.map(x=>x.id));
    await actAsService(db);
    expect(await scalar<number>(db,`select count(*)::int from public.exam_paper_versions where schedule_id=$1`,[createdSchedule])).toBe(2);
    expect(await scalar<number>(db,`select count(*)::int from public.exam_questions where paper_id=$1`,[createdPaper])).toBe(100);
  });
  it("creates a complete automatic draft, with routine priority and no duplicate questions",async()=>{
    await actAs(db,ADMIN);
    const result=await scalar<{valid:boolean;paper_id:string;schedule_id:string;preview:Preview}>(db,`select public.jh_create_advanced_exam_draft($1,$2,'2032-06-06',null)`,[COURSE,PLAN]);
    expect(result.valid).toBe(true); expect(result.preview.items).toHaveLength(100);
    expect(new Set(result.preview.items.map(q=>q.id)).size).toBe(100);
    expect(result.preview.items.filter(q=>q.source_class==='previous').length).toBeLessThanOrEqual(60);
    expect(await scalar(db,`select public.jh_validate_advanced_exam_draft($1)`,[result.schedule_id])).toMatchObject({valid:true,count:100});
    await actAsService(db);
    await db.query(`update public.routines set status='draft' where plan_id=$1 and subject_id=$2`,[PLAN,SUBJECTS[2]]);
    await actAs(db,ADMIN);
    expect(await scalar(db,`select public.jh_validate_advanced_exam_draft($1)`,[result.schedule_id])).toMatchObject({valid:false,reasons:['outside_routine_scope']});
    await actAsService(db);
    await db.query(`update public.routines set status='published' where plan_id=$1 and subject_id=$2`,[PLAN,SUBJECTS[2]]);
    await actAs(db,STUDENT);
    await expect(db.query(`select public.jh_get_advanced_exam_draft($1)`,[createdSchedule])).rejects.toThrow(/requires exam.publish/i);
    await expect(db.query(`select public.jh_advanced_replacement_candidates($1,$2)`,[createdSchedule,uuid(11120)])).rejects.toThrow(/requires exam.publish/i);
  });
  it("replaces only an eligible question, preserves version history and locks at the start",async()=>{
    const original=uuid(11120), replacement=uuid(11900);
    await actAsService(db);
    await db.query(`insert into public.questions(id,course_id,subject_id,topic_id,statement,option_a,option_b,option_c,option_d,correct_option,status,is_verified,fingerprint,source_type)
      values($1,$2,$3,$4,'Replacement question text','A','B','C','D',0,'approved',true,'replacement-fixture','manual')`,[replacement,COURSE,SUBJECTS[0],TOPICS[0]]);
    await actAs(db,ADMIN);
    await db.query(`select public.jh_review_exam_builder_question($1,'editorial','hard','reviewed')`,[replacement]);
    const candidates=await scalar<{items:Array<{id:string}>}>(db,`select public.jh_advanced_replacement_candidates($1,$2)`,[createdSchedule,original]);
    expect(candidates.items.map(x=>x.id)).toContain(replacement);
    await expect(db.query(`select public.jh_replace_advanced_draft_question($1,$2,$3)`,[createdSchedule,original,uuid(11121)])).rejects.toThrow(/not eligible/i);
    const result=await scalar<Preview>(db,`select public.jh_replace_advanced_draft_question($1,$2,$3)`,[createdSchedule,original,replacement]);
    expect(result.valid).toBe(true); expect(result.items).toHaveLength(100);
    expect(result.items.map(x=>x.id)).toContain(replacement);
    expect(result.items.map(x=>x.id)).not.toContain(original);
    expect(result.items.filter(x=>x.difficulty_class==='hard')).toHaveLength(70);
    await actAsService(db);
    expect(await scalar<number>(db,`select count(*)::int from public.exam_paper_versions where schedule_id=$1`,[createdSchedule])).toBe(3);
    expect(await scalar<number>(db,`select count(*)::int from public.audit_logs where action='exam_builder.question_replace' and entity_id=$1`,[createdSchedule])).toBe(1);
    await db.exec(`reset role; select set_config('jh.exam_freeze_bypass','on',false)`);
    await db.query(`update public.exam_schedules set starts_at=clock_timestamp()-interval '1 second' where id=$1`,[createdSchedule]);
    await db.exec(`select set_config('jh.exam_freeze_bypass','off',false)`);
    await actAs(db,ADMIN);
    await expect(db.query(`select public.jh_replace_advanced_draft_question($1,$2,$3)`,[createdSchedule,replacement,original])).rejects.toThrow(/locked/i);
    await actAsService(db);
    expect(await scalar<number>(db,`select count(*)::int from public.exam_questions where paper_id=$1`,[createdPaper])).toBe(100);
  });
  it("saves one complete V2 draft atomically, is idempotent, and blocks early publication",async()=>{
    await actAsService(db);
    const schedule=await scalar<string>(db, `insert into public.exam_schedules
      (course_id,title_en,title_bn,starts_at,ends_at,result_release_at,duration_minutes,question_count,total_marks,
       status,lifecycle_version,source_plan_id,source_routine_day)
      values($1,'Advanced','পরীক্ষা',clock_timestamp()+interval '1 day',clock_timestamp()+interval '1 day 2 hours',
       clock_timestamp()+interval '1 day 4 hours',60,100,100,'draft',2,$2,'2032-06-03') returning id`,[COURSE,PLAN]);
    await actAs(db,STUDENT);
    await expect(db.query(`select public.jh_save_advanced_exam_draft($1,null)`,[schedule])).rejects.toThrow(/requires exam.publish/i);
    await actAs(db,ADMIN);
    const saved=await scalar<{valid:boolean;paper_id:string;unchanged:boolean}>(db,`select public.jh_save_advanced_exam_draft($1,null)`,[schedule]);
    expect(saved.valid).toBe(true); expect(saved.unchanged).toBe(false);
    const again=await scalar<{paper_id:string;unchanged:boolean}>(db,`select public.jh_save_advanced_exam_draft($1,null)`,[schedule]);
    expect(again).toMatchObject({paper_id:saved.paper_id,unchanged:true});
    await expect(db.query(`update public.exam_schedules set status='published' where id=$1`,[schedule])).rejects.toThrow(/publication is not enabled/i);
    const pub=await scalar<{valid:boolean;published:boolean;status:string}>(db,`select public.jh_publish_advanced_exam_draft($1)`,[schedule]);
    expect(pub).toMatchObject({valid:true,published:true,status:'published'});
    await actAsService(db);
    expect(await scalar<string>(db,`select status from public.exam_schedules where id=$1`,[schedule])).toBe('published');
    expect(await scalar<number>(db,`select count(*)::int from public.exam_questions where paper_id=$1`,[saved.paper_id])).toBe(100);
    expect(await scalar<number>(db,`select count(*)::int from public.exam_papers where schedule_id=$1`,[schedule])).toBe(1);
  });
  it("reports insufficient reviewed questions and refuses student access",async()=>{
    await actAsService(db);
    await db.query(`delete from public.exam_builder_question_review where question_id=any($1::uuid[])`,[[uuid(11100),uuid(11900)]]).catch(async()=>{
      await db.exec('reset role'); await db.query(`delete from public.exam_builder_question_review where question_id=any($1::uuid[])`,[[uuid(11100),uuid(11900)]]);
    });
    await actAs(db,ADMIN);
    const p=await scalar<Preview>(db,`select public.jh_preview_advanced_exam($1,$2,'2032-06-03',null)`,[COURSE,PLAN]);
    expect(p.valid).toBe(false); expect(p.reviewed_available).toBe(99); expect(p.items).toBeUndefined();
    const failed=await scalar<{valid:boolean}>(db,`select public.jh_create_advanced_exam_draft($1,$2,'2032-06-05',null)`,[COURSE,PLAN]);
    expect(failed.valid).toBe(false);
    await actAsService(db);
    expect(await scalar<number>(db,`select count(*)::int from public.exam_schedules where course_id=$1 and source_routine_day='2032-06-05'`,[COURSE])).toBe(0);
    await actAs(db,STUDENT);
    await expect(db.query(`select public.jh_preview_advanced_exam($1,$2,'2032-06-03',null)`,[COURSE,PLAN])).rejects.toThrow(/requires exam.publish/i);
  });
});
