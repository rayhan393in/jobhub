-- ============================================================================
-- JobHub — BCS Preliminary ৯০ দিনের পূর্ণাঙ্গ রুটিন (V4)
--        P3 অথবা P4 · প্রতিদিন কোনো একটি, কখনো দুটো একসঙ্গে নয়
-- ============================================================================
-- দিন ১ = 2026-12-01 (মঙ্গলবার) · দিন 90 = 2027-02-28
--
-- দৈনিক সময়: P1 ২ ঘণ্টা + P2 ১ ঘণ্টা + P3 অথবা P4 ৪৫ মিনিট = ৩ ঘণ্টা ৪৫ মিনিট।
-- MCQ/Revision কলাম নেই — তাই প্রতিদিন তিনটি স্লট, MCQ সারি আর তৈরি হয় না।
--
-- প্রথম ৬১ দিন P3, পরের ২৯ দিন P4। P4-এর ৫৫টি Topic ২৯ দিনে শেষ করতে
-- দিন ৬২–৮৭-এ একই P4 ব্লকে দুটি করে Topic (২৬ × ২ = ৫২) এবং দিন ৮৮–৯০-এ
-- একটি করে (৩) = ৫৫। দুটিই P4-এর, P3 নয়; কোনো দিন P3 ও P4 একসঙ্গে নেই।
--
-- পুরোনো রুটিন ডিলিট হয় না (পরীক্ষা বা progress থেকে রেফারেন্স থাকলে
-- আর্কাইভ, নাহলে মুছে ফেলা হয়), ঠিক যেমন bcs-routine-60day.sql করে।
--
-- ROLLBACK: পুরোনো রুটিন আর্কাইভ করা আছে (status='archived'); ফেরাতে
--   update public.routines set status='published', archived_at=null
--    where course_id = <bcs> and status='archived';
-- ============================================================================

begin;

-- পুরোনো সক্রিয় BCS রুটিন সরানো। আগে আর্কাইভ, পরে (রেফারেন্সহীন) সারি মুছে
-- ফেলা — ৬০ দিনের ফাইলে অর্ডারটা উল্টো ছিল, ফলে delete-এর guard কখনোই
-- কাজ করত না: update ঠিক তার আগেই সব সারি archived করে দিত।
update public.routines r
   set archived_at = now(), status = 'archived', updated_at = now()
  from public.courses c
 where c.id = r.course_id and c.slug = 'bcs'
   and r.status = 'published';

delete from public.routines r
using public.courses c
where c.id = r.course_id and c.slug = 'bcs'
  and r.status = 'archived'
  and not exists (select 1 from public.exam_schedules es
                   where es.routine_id = r.id
                      or r.id = any (coalesce(es.routine_ids, '{}'::uuid[])))
  and not exists (select 1 from public.study_plan_assignments a where a.routine_id = r.id)
  and not exists (select 1 from public.routine_progress rp where rp.routine_id = r.id);

commit;

-- Scratch table for the day rows. The same DDL is used by the chunked apply
-- script, which stages the days in several small calls because the whole plan
-- is larger than one Supabase SQL-editor request.
create table if not exists public.jh_r90_stage (
  day_no        smallint not null,
  band          text not null,
  ordinal       smallint not null,   -- 1 = first topic of the slot, 2 = the second P4 topic
  routine_date  date not null,
  phase         text not null,
  week_index    smallint not null,
  subject_id    uuid,
  topic_bn      text not null,
  subtopic_bns  text[] not null default '{}',
  minutes       smallint not null,
  slot_label    text not null,
  task_kind     text not null,
  primary key (day_no, band, ordinal)
);

-- ── দিন 1–5 ──
with bcs as (select id as course_id from public.courses where slug = 'bcs'),
seed(day_no, band, ordinal, subject_slug, topic_bn, subtopic_bns, minutes, slot_label) as (
  values
  (1, 'p1', 1, 'bangla', 'বাংলা ব্যাকরণ', array['ধ্বনি ও বর্ণ']::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (1, 'p2', 1, 'science', 'পদার্থের অবস্থা ও ধর্ম', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (1, 'p3', 1, 'english', 'Clauses & Phrases', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (2, 'p1', 1, 'bangla', 'বাংলা ব্যাকরণ', array['শব্দ ও পদ']::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (2, 'p2', 1, 'english', 'Voice', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (2, 'p3', 1, 'bd', 'বাংলাদেশের অর্থনীতি', array['GDP', 'GNI', 'মাথাপিছু আয়', 'প্রবৃদ্ধি']::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (3, 'p1', 1, 'bangla', 'বাংলা ব্যাকরণ', array['সন্ধি']::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (3, 'p2', 1, 'math', 'বীজগণিত', array['সূত্র', 'উৎপাদক', 'রাশি']::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (3, 'p3', 1, 'international', 'আন্তর্জাতিক বাণিজ্য', array['WTO', 'বাণিজ্য চুক্তি']::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (4, 'p1', 1, 'bangla', 'বাংলা ব্যাকরণ', array['সমাস']::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (4, 'p2', 1, 'english', 'Narration', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (4, 'p3', 1, 'mental', 'Statement & Conclusion', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (5, 'p1', 1, 'bangla', 'রবীন্দ্রনাথ', array['জীবনী', 'কাব্যগ্রন্থ', 'উপন্যাস', 'নাটক', 'ছোটগল্প']::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (5, 'p2', 1, 'mental', 'Coding-Decoding', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (5, 'p3', 1, 'english', 'Modifiers', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট')
),
built as (
  select b.course_id,
         s.day_no,
         s.ordinal,
         date '2026-12-01' + (s.day_no - 1) as routine_date,
         ((s.day_no - 1) / 7) + 1 as week_index,
         s.band, s.topic_bn, s.subtopic_bns, s.minutes, s.slot_label,
         case
           when day_no <= 30 then 'ফেজ ১'
           when day_no <= 60 then 'ফেজ ২'
           when day_no <= 90 then 'ফেজ ৩'
         end as phase,
         (select su.id from public.subjects su
           where su.course_id = b.course_id and su.slug = s.subject_slug limit 1) as subject_id
    from seed s cross join bcs b
)
insert into public.jh_r90_stage
  (day_no, band, ordinal, routine_date, phase, week_index, subject_id, topic_bn,
   subtopic_bns, minutes, slot_label, task_kind)
select day_no, band, ordinal, routine_date, phase, week_index, subject_id, topic_bn,
       subtopic_bns, minutes, slot_label,
       case when band = 'p3' and (topic_bn like '%Revision%' or topic_bn like '%previous BCS%')
            then 'revision' else 'study' end
  from built;

-- ── দিন 6–10 ──
with bcs as (select id as course_id from public.courses where slug = 'bcs'),
seed(day_no, band, ordinal, subject_slug, topic_bn, subtopic_bns, minutes, slot_label) as (
  values
  (6, 'p1', 1, 'bangla', 'কাজী নজরুল ইসলাম', array['জীবনী', 'কাব্যগ্রন্থ', 'কবিতা', 'গান']::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (6, 'p2', 1, 'science', 'পরমাণু ও অণু', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (6, 'p3', 1, 'bd', 'বাজেট ও রাজস্ব', array['জাতীয় বাজেট', 'কর', 'উন্নয়ন ব্যয়']::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (7, 'p1', 1, 'bangla', 'প্রাচীন ও মধ্যযুগ', array['চর্যাপদ', 'মঙ্গলকাব্য', 'বৈষ্ণব পদাবলি']::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (7, 'p2', 1, 'math', 'সূচক ও লগারিদম', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (7, 'p3', 1, 'geography', 'জলবায়ু', array['মৌসুমি বায়ু', 'বৃষ্টিপাত', 'ঋতু']::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (8, 'p1', 1, 'bangla', 'অন্যান্য সাহিত্যিক', array['মাইকেল', 'বঙ্কিমচন্দ্র', 'শরৎচন্দ্র', 'বেগম রোকেয়া']::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (8, 'p2', 1, 'mental', 'Direction Sense', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (8, 'p3', 1, 'ict', 'Database ও DBMS', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (9, 'p1', 1, 'english', 'Parts of Speech', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (9, 'p2', 1, 'bangla', 'কারক ও বিভক্তি', array['কর্তৃ', 'কর্ম', 'করণ', 'সম্প্রদান', 'অপাদান', 'অধিকরণ']::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (9, 'p3', 1, 'international', 'আন্তর্জাতিক মানবাধিকার', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (10, 'p1', 1, 'english', 'Tense', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (10, 'p2', 1, 'bd', 'সংবিধান', array['প্রস্তাবনা', 'মূলনীতি', 'সংশোধনী', 'তফসিল']::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (10, 'p3', 1, 'mental', 'Syllogism', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট')
),
built as (
  select b.course_id,
         s.day_no,
         s.ordinal,
         date '2026-12-01' + (s.day_no - 1) as routine_date,
         ((s.day_no - 1) / 7) + 1 as week_index,
         s.band, s.topic_bn, s.subtopic_bns, s.minutes, s.slot_label,
         case
           when day_no <= 30 then 'ফেজ ১'
           when day_no <= 60 then 'ফেজ ২'
           when day_no <= 90 then 'ফেজ ৩'
         end as phase,
         (select su.id from public.subjects su
           where su.course_id = b.course_id and su.slug = s.subject_slug limit 1) as subject_id
    from seed s cross join bcs b
)
insert into public.jh_r90_stage
  (day_no, band, ordinal, routine_date, phase, week_index, subject_id, topic_bn,
   subtopic_bns, minutes, slot_label, task_kind)
select day_no, band, ordinal, routine_date, phase, week_index, subject_id, topic_bn,
       subtopic_bns, minutes, slot_label,
       case when band = 'p3' and (topic_bn like '%Revision%' or topic_bn like '%previous BCS%')
            then 'revision' else 'study' end
  from built;

-- ── দিন 11–15 ──
with bcs as (select id as course_id from public.courses where slug = 'bcs'),
seed(day_no, band, ordinal, subject_slug, topic_bn, subtopic_bns, minutes, slot_label) as (
  values
  (11, 'p1', 1, 'english', 'Subject-Verb Agreement', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (11, 'p2', 1, 'international', 'বিশ্বযুদ্ধ', array['প্রথম ও দ্বিতীয় বিশ্বযুদ্ধ']::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (11, 'p3', 1, 'bd', 'কৃষি ও শিল্প', array['কৃষি উৎপাদন', 'RMG', 'রপ্তানি']::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (12, 'p1', 1, 'english', 'Articles', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (12, 'p2', 1, 'ict', 'Number System', array['Binary', 'Decimal', 'Octal', 'Hexadecimal']::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (12, 'p3', 1, 'bangla', 'পারিভাষিক শব্দ', array['বাংলা পরিভাষা', 'ইংরেজি পরিভাষা']::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (13, 'p1', 1, 'english', 'Prepositions', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (13, 'p2', 1, 'ethics', 'আইনের শাসন', array['Rule of Law']::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (13, 'p3', 1, 'math', 'সেট ও ফাংশন', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (14, 'p1', 1, 'english', 'Idioms & Phrases', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (14, 'p2', 1, 'science', 'রাসায়নিক বিক্রিয়া', array['অম্ল', 'ক্ষার', 'লবণ', 'pH']::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (14, 'p3', 1, 'ethics', 'মানবাধিকার ও মৌলিক স্বাধীনতা', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (15, 'p1', 1, 'english', 'Spelling', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (15, 'p2', 1, 'math', 'সরল ও দ্বিঘাত সমীকরণ', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (15, 'p3', 1, 'geography', 'বায়ুমণ্ডল ও বায়ুপ্রবাহ', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট')
),
built as (
  select b.course_id,
         s.day_no,
         s.ordinal,
         date '2026-12-01' + (s.day_no - 1) as routine_date,
         ((s.day_no - 1) / 7) + 1 as week_index,
         s.band, s.topic_bn, s.subtopic_bns, s.minutes, s.slot_label,
         case
           when day_no <= 30 then 'ফেজ ১'
           when day_no <= 60 then 'ফেজ ২'
           when day_no <= 90 then 'ফেজ ৩'
         end as phase,
         (select su.id from public.subjects su
           where su.course_id = b.course_id and su.slug = s.subject_slug limit 1) as subject_id
    from seed s cross join bcs b
)
insert into public.jh_r90_stage
  (day_no, band, ordinal, routine_date, phase, week_index, subject_id, topic_bn,
   subtopic_bns, minutes, slot_label, task_kind)
select day_no, band, ordinal, routine_date, phase, week_index, subject_id, topic_bn,
       subtopic_bns, minutes, slot_label,
       case when band = 'p3' and (topic_bn like '%Revision%' or topic_bn like '%previous BCS%')
            then 'revision' else 'study' end
  from built;

-- ── দিন 16–20 ──
with bcs as (select id as course_id from public.courses where slug = 'bcs'),
seed(day_no, band, ordinal, subject_slug, topic_bn, subtopic_bns, minutes, slot_label) as (
  values
  (16, 'p1', 1, 'bd', 'ভাষা আন্দোলন', array['১৯৫২', 'রাষ্ট্রভাষা আন্দোলন', 'শহিদ']::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (16, 'p2', 1, 'mental', 'Blood Relation', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (16, 'p3', 1, 'english', 'Gerund, Infinitive & Participle', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (17, 'p1', 1, 'bd', 'মুক্তিযুদ্ধ', array['পটভূমি', 'সেক্টর', 'কমান্ডার', 'মুজিবনগর সরকার', 'অভিযান', 'বিজয়']::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (17, 'p2', 1, 'english', 'Transformation of Sentences', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (17, 'p3', 1, 'ict', 'Programming Language', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (18, 'p1', 1, 'bd', 'বঙ্গবন্ধু ও স্বাধীনতা', array['স্বাধীনতার ঘোষণা', 'ঐতিহাসিক ভাষণ']::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (18, 'p2', 1, 'geography', 'বিশ্ব ভূগোল', array['মহাদেশ', 'মহাসাগর', 'দেশ', 'রাজধানী']::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (18, 'p3', 1, 'international', 'শরণার্থী ও অভিবাসন', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (19, 'p1', 1, 'bd', 'বাংলাদেশের সংবিধান ও রাষ্ট্রব্যবস্থা', array['রাষ্ট্রপতি', 'প্রধানমন্ত্রী', 'সংসদ', 'বিচার বিভাগ']::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (19, 'p2', 1, 'bangla', 'উপসর্গ ও প্রত্যয়', array['বাংলা ও সংস্কৃত উপসর্গ', 'কৃৎ ও তদ্ধিত প্রত্যয়']::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (19, 'p3', 1, 'mental', 'Cause & Effect', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (20, 'p1', 1, 'bd', 'মুক্তিযুদ্ধের আন্তর্জাতিক প্রেক্ষাপট', array['বিশ্বশক্তি', 'স্বীকৃতি', 'আন্তর্জাতিক সহায়তা']::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (20, 'p2', 1, 'international', 'স্নায়ুযুদ্ধ', array['Cold War', 'দ্বিমেরু বিশ্ব']::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (20, 'p3', 1, 'english', 'Sentence Completion', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট')
),
built as (
  select b.course_id,
         s.day_no,
         s.ordinal,
         date '2026-12-01' + (s.day_no - 1) as routine_date,
         ((s.day_no - 1) / 7) + 1 as week_index,
         s.band, s.topic_bn, s.subtopic_bns, s.minutes, s.slot_label,
         case
           when day_no <= 30 then 'ফেজ ১'
           when day_no <= 60 then 'ফেজ ২'
           when day_no <= 90 then 'ফেজ ৩'
         end as phase,
         (select su.id from public.subjects su
           where su.course_id = b.course_id and su.slug = s.subject_slug limit 1) as subject_id
    from seed s cross join bcs b
)
insert into public.jh_r90_stage
  (day_no, band, ordinal, routine_date, phase, week_index, subject_id, topic_bn,
   subtopic_bns, minutes, slot_label, task_kind)
select day_no, band, ordinal, routine_date, phase, week_index, subject_id, topic_bn,
       subtopic_bns, minutes, slot_label,
       case when band = 'p3' and (topic_bn like '%Revision%' or topic_bn like '%previous BCS%')
            then 'revision' else 'study' end
  from built;

-- ── দিন 21–25 ──
with bcs as (select id as course_id from public.courses where slug = 'bcs'),
seed(day_no, band, ordinal, subject_slug, topic_bn, subtopic_bns, minutes, slot_label) as (
  values
  (21, 'p1', 1, 'international', 'জাতিসংঘ', array['UNGA', 'Security Council', 'ICJ', 'Secretariat']::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (21, 'p2', 1, 'ict', 'Operating System', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (21, 'p3', 1, 'bd', 'ব্যাংকিং ও আর্থিক ব্যবস্থা', array['বাংলাদেশ ব্যাংক', 'বাণিজ্যিক ব্যাংক']::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (22, 'p1', 1, 'international', 'আন্তর্জাতিক সংস্থা', array['WHO', 'UNESCO', 'UNICEF', 'ILO', 'FAO']::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (22, 'p2', 1, 'bd', 'ছয় দফা ও গণঅভ্যুত্থান', array['১৯৬৬', '১৯৬৯']::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (22, 'p3', 1, 'science', 'উদ্ভিদবিজ্ঞান', array['সালোকসংশ্লেষণ', 'উদ্ভিদ কোষ']::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (23, 'p1', 1, 'international', 'আঞ্চলিক সংস্থা', array['SAARC', 'ASEAN', 'EU', 'OIC']::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (23, 'p2', 1, 'ethics', 'গণতন্ত্র ও নাগরিকত্ব', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (23, 'p3', 1, 'bangla', 'শব্দার্থ', array['সমার্থক', 'বিপরীতার্থক', 'এক কথায় প্রকাশ']::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (24, 'p1', 1, 'international', 'আন্তর্জাতিক চুক্তি', array['Paris Agreement', 'জলবায়ু চুক্তি']::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (24, 'p2', 1, 'english', 'Right Form of Verbs', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (24, 'p3', 1, 'math', 'ধারার যোগফল', array['Sequence & Series']::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (25, 'p1', 1, 'geography', 'বাংলাদেশের ভূগোল', array['অবস্থান', 'সীমানা', 'আয়তন', 'বিভাগ', 'জেলা']::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (25, 'p2', 1, 'science', 'মৌল ও পর্যায় সারণি', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (25, 'p3', 1, 'ethics', 'সামাজিক ন্যায়বিচার', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট')
),
built as (
  select b.course_id,
         s.day_no,
         s.ordinal,
         date '2026-12-01' + (s.day_no - 1) as routine_date,
         ((s.day_no - 1) / 7) + 1 as week_index,
         s.band, s.topic_bn, s.subtopic_bns, s.minutes, s.slot_label,
         case
           when day_no <= 30 then 'ফেজ ১'
           when day_no <= 60 then 'ফেজ ২'
           when day_no <= 90 then 'ফেজ ৩'
         end as phase,
         (select su.id from public.subjects su
           where su.course_id = b.course_id and su.slug = s.subject_slug limit 1) as subject_id
    from seed s cross join bcs b
)
insert into public.jh_r90_stage
  (day_no, band, ordinal, routine_date, phase, week_index, subject_id, topic_bn,
   subtopic_bns, minutes, slot_label, task_kind)
select day_no, band, ordinal, routine_date, phase, week_index, subject_id, topic_bn,
       subtopic_bns, minutes, slot_label,
       case when band = 'p3' and (topic_bn like '%Revision%' or topic_bn like '%previous BCS%')
            then 'revision' else 'study' end
  from built;

-- ── দিন 26–30 ──
with bcs as (select id as course_id from public.courses where slug = 'bcs'),
seed(day_no, band, ordinal, subject_slug, topic_bn, subtopic_bns, minutes, slot_label) as (
  values
  (26, 'p1', 1, 'geography', 'বাংলাদেশের নদ-নদী', array['প্রধান নদী', 'উপনদী', 'শাখানদী']::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (26, 'p2', 1, 'math', 'জ্যামিতি', array['ত্রিভুজ', 'চতুর্ভুজ', 'বৃত্ত']::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (26, 'p3', 1, 'ict', 'Algorithm ও Flowchart', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (27, 'p1', 1, 'geography', 'পরিবেশ দূষণ', array['বায়ু', 'পানি', 'মাটি', 'শব্দ']::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (27, 'p2', 1, 'mental', 'Ranking & Arrangement', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (27, 'p3', 1, 'international', 'নিরস্ত্রীকরণ ও পারমাণবিক চুক্তি', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (28, 'p1', 1, 'geography', 'জলবায়ু পরিবর্তন', array['Global Warming', 'Greenhouse Effect']::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (28, 'p2', 1, 'bangla', 'বাক্যতত্ত্ব', array['বাক্যের শ্রেণিবিভাগ', 'গঠন', 'রূপান্তর']::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (28, 'p3', 1, 'mental', 'Logical Deduction', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (29, 'p1', 1, 'geography', 'প্রাকৃতিক দুর্যোগ', array['বন্যা', 'ঘূর্ণিঝড়', 'জলোচ্ছ্বাস', 'ভূমিকম্প']::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (29, 'p2', 1, 'bd', '১৯৭০ সালের নির্বাচন', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (29, 'p3', 1, 'english', 'Pronoun Reference', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (30, 'p1', 1, 'science', 'মানবদেহ', array['রক্ত', 'হৃদপিণ্ড', 'শ্বাসতন্ত্র', 'পরিপাকতন্ত্র']::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (30, 'p2', 1, 'international', 'IMF ও World Bank', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (30, 'p3', 1, 'geography', 'জীববৈচিত্র্য ও বাস্তুতন্ত্র', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট')
),
built as (
  select b.course_id,
         s.day_no,
         s.ordinal,
         date '2026-12-01' + (s.day_no - 1) as routine_date,
         ((s.day_no - 1) / 7) + 1 as week_index,
         s.band, s.topic_bn, s.subtopic_bns, s.minutes, s.slot_label,
         case
           when day_no <= 30 then 'ফেজ ১'
           when day_no <= 60 then 'ফেজ ২'
           when day_no <= 90 then 'ফেজ ৩'
         end as phase,
         (select su.id from public.subjects su
           where su.course_id = b.course_id and su.slug = s.subject_slug limit 1) as subject_id
    from seed s cross join bcs b
)
insert into public.jh_r90_stage
  (day_no, band, ordinal, routine_date, phase, week_index, subject_id, topic_bn,
   subtopic_bns, minutes, slot_label, task_kind)
select day_no, band, ordinal, routine_date, phase, week_index, subject_id, topic_bn,
       subtopic_bns, minutes, slot_label,
       case when band = 'p3' and (topic_bn like '%Revision%' or topic_bn like '%previous BCS%')
            then 'revision' else 'study' end
  from built;

-- ── দিন 31–35 ──
with bcs as (select id as course_id from public.courses where slug = 'bcs'),
seed(day_no, band, ordinal, subject_slug, topic_bn, subtopic_bns, minutes, slot_label) as (
  values
  (31, 'p1', 1, 'science', 'রোগ ও স্বাস্থ্য', array['সংক্রামক রোগ', 'রোগজীবাণু', 'টিকা', 'রোগ প্রতিরোধ']::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (31, 'p2', 1, 'geography', 'পাহাড়, পর্বত ও মালভূমি', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (31, 'p3', 1, 'bd', 'জনসংখ্যা ও মানবসম্পদ', array['শিক্ষা', 'স্বাস্থ্য', 'জনসংখ্যা']::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (32, 'p1', 1, 'science', 'ভিটামিন ও পুষ্টি', array['ভিটামিন', 'খনিজ', 'অভাবজনিত রোগ']::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (32, 'p2', 1, 'ict', 'Input ও Output Devices', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (32, 'p3', 1, 'bangla', 'বাগধারা ও প্রবাদ-প্রবচন', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (33, 'p1', 1, 'science', 'বিদ্যুৎ ও চুম্বকত্ব', array['কারেন্ট', 'ভোল্টেজ', 'রোধ', 'চৌম্বকত্ব']::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (33, 'p2', 1, 'ethics', 'দুর্নীতি', array['কারণ', 'প্রভাব', 'প্রতিরোধ']::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (33, 'p3', 1, 'math', 'পরিসংখ্যান', array['গড়', 'মধ্যক', 'প্রচুরক']::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (34, 'p1', 1, 'science', 'আলো ও শব্দ', array['প্রতিফলন', 'প্রতিসরণ', 'তরঙ্গ']::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (34, 'p2', 1, 'english', 'Synonyms & Antonyms', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (34, 'p3', 1, 'ethics', 'নারী ও পুরুষের সমতা', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (35, 'p1', 1, 'ict', 'কম্পিউটার মৌলিক ধারণা', array['Hardware', 'Software', 'CPU']::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (35, 'p2', 1, 'math', 'পরিমিতি', array['ক্ষেত্রফল', 'পরিসীমা', 'আয়তন']::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (35, 'p3', 1, 'science', 'জেনেটিক্স', array['DNA', 'RNA', 'বংশগতি']::text[], 45, 'P3/P4 Third · ৪৫ মিনিট')
),
built as (
  select b.course_id,
         s.day_no,
         s.ordinal,
         date '2026-12-01' + (s.day_no - 1) as routine_date,
         ((s.day_no - 1) / 7) + 1 as week_index,
         s.band, s.topic_bn, s.subtopic_bns, s.minutes, s.slot_label,
         case
           when day_no <= 30 then 'ফেজ ১'
           when day_no <= 60 then 'ফেজ ২'
           when day_no <= 90 then 'ফেজ ৩'
         end as phase,
         (select su.id from public.subjects su
           where su.course_id = b.course_id and su.slug = s.subject_slug limit 1) as subject_id
    from seed s cross join bcs b
)
insert into public.jh_r90_stage
  (day_no, band, ordinal, routine_date, phase, week_index, subject_id, topic_bn,
   subtopic_bns, minutes, slot_label, task_kind)
select day_no, band, ordinal, routine_date, phase, week_index, subject_id, topic_bn,
       subtopic_bns, minutes, slot_label,
       case when band = 'p3' and (topic_bn like '%Revision%' or topic_bn like '%previous BCS%')
            then 'revision' else 'study' end
  from built;

-- ── দিন 36–40 ──
with bcs as (select id as course_id from public.courses where slug = 'bcs'),
seed(day_no, band, ordinal, subject_slug, topic_bn, subtopic_bns, minutes, slot_label) as (
  values
  (36, 'p1', 1, 'ict', 'কম্পিউটার মেমোরি', array['RAM', 'ROM', 'Cache', 'Storage']::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (36, 'p2', 1, 'science', 'বল, গতি ও নিউটনের সূত্র', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (36, 'p3', 1, 'geography', 'দুর্যোগ ব্যবস্থাপনা', array['প্রস্তুতি', 'সতর্কীকরণ', 'পুনর্বাসন']::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (37, 'p1', 1, 'ict', 'Internet ও Networking', array['LAN', 'MAN', 'WAN', 'IP', 'DNS']::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (37, 'p2', 1, 'mental', 'Letter Series', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (37, 'p3', 1, 'international', 'আন্তর্জাতিক সংঘাত ও চলমান ঘটনা', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (38, 'p1', 1, 'ict', 'Cyber Security', array['Virus', 'Malware', 'Phishing', 'Encryption']::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (38, 'p2', 1, 'geography', 'বাংলাদেশের বন ও প্রাকৃতিক সম্পদ', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (38, 'p3', 1, 'mental', 'Statement & Assumption', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (39, 'p1', 1, 'ict', 'Web Technology', array['WWW', 'Browser', 'Search Engine', 'URL']::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (39, 'p2', 1, 'bangla', 'শুদ্ধ বানান ও বাক্য শুদ্ধিকরণ', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (39, 'p3', 1, 'english', 'Conjunctions', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (40, 'p1', 1, 'math', 'শতকরা', array['শতকরা নির্ণয়', 'বৃদ্ধি', 'হ্রাস']::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (40, 'p2', 1, 'bd', 'প্রশাসন ও স্থানীয় সরকার', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (40, 'p3', 1, 'ict', 'AI ও Machine Learning', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট')
),
built as (
  select b.course_id,
         s.day_no,
         s.ordinal,
         date '2026-12-01' + (s.day_no - 1) as routine_date,
         ((s.day_no - 1) / 7) + 1 as week_index,
         s.band, s.topic_bn, s.subtopic_bns, s.minutes, s.slot_label,
         case
           when day_no <= 30 then 'ফেজ ১'
           when day_no <= 60 then 'ফেজ ২'
           when day_no <= 90 then 'ফেজ ৩'
         end as phase,
         (select su.id from public.subjects su
           where su.course_id = b.course_id and su.slug = s.subject_slug limit 1) as subject_id
    from seed s cross join bcs b
)
insert into public.jh_r90_stage
  (day_no, band, ordinal, routine_date, phase, week_index, subject_id, topic_bn,
   subtopic_bns, minutes, slot_label, task_kind)
select day_no, band, ordinal, routine_date, phase, week_index, subject_id, topic_bn,
       subtopic_bns, minutes, slot_label,
       case when band = 'p3' and (topic_bn like '%Revision%' or topic_bn like '%previous BCS%')
            then 'revision' else 'study' end
  from built;

-- ── দিন 41–45 ──
with bcs as (select id as course_id from public.courses where slug = 'bcs'),
seed(day_no, band, ordinal, subject_slug, topic_bn, subtopic_bns, minutes, slot_label) as (
  values
  (41, 'p1', 1, 'math', 'অনুপাত ও সমানুপাত', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (41, 'p2', 1, 'international', 'NATO ও সামরিক জোট', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (41, 'p3', 1, 'bd', 'জ্বালানি ও প্রাকৃতিক সম্পদ', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (42, 'p1', 1, 'math', 'লাভ-ক্ষতি ও ছাড়', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (42, 'p2', 1, 'ict', 'Logic Gates ও Boolean Algebra', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (42, 'p3', 1, 'science', 'পরিবেশবিজ্ঞান ও বাস্তুতন্ত্র', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (43, 'p1', 1, 'math', 'গড় ও বয়স', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (43, 'p2', 1, 'ethics', 'নাগরিক সনদ', array['Citizen Charter']::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (43, 'p3', 1, 'bangla', 'সাহিত্যিক পরিচিতি', array['ছদ্মনাম', 'উপাধি', 'সাহিত্য পুরস্কার']::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (44, 'p1', 1, 'math', 'সময় ও কাজ', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (44, 'p2', 1, 'english', 'Error Correction', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (44, 'p3', 1, 'ethics', 'অন্তর্ভুক্তিমূলক উন্নয়ন', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (45, 'p1', 1, 'math', 'সময়, দূরত্ব ও গতি', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (45, 'p2', 1, 'science', 'কাজ, শক্তি ও ক্ষমতা', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (45, 'p3', 1, 'geography', 'ভূমিধস, খরা ও নদীভাঙন', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট')
),
built as (
  select b.course_id,
         s.day_no,
         s.ordinal,
         date '2026-12-01' + (s.day_no - 1) as routine_date,
         ((s.day_no - 1) / 7) + 1 as week_index,
         s.band, s.topic_bn, s.subtopic_bns, s.minutes, s.slot_label,
         case
           when day_no <= 30 then 'ফেজ ১'
           when day_no <= 60 then 'ফেজ ২'
           when day_no <= 90 then 'ফেজ ৩'
         end as phase,
         (select su.id from public.subjects su
           where su.course_id = b.course_id and su.slug = s.subject_slug limit 1) as subject_id
    from seed s cross join bcs b
)
insert into public.jh_r90_stage
  (day_no, band, ordinal, routine_date, phase, week_index, subject_id, topic_bn,
   subtopic_bns, minutes, slot_label, task_kind)
select day_no, band, ordinal, routine_date, phase, week_index, subject_id, topic_bn,
       subtopic_bns, minutes, slot_label,
       case when band = 'p3' and (topic_bn like '%Revision%' or topic_bn like '%previous BCS%')
            then 'revision' else 'study' end
  from built;

-- ── দিন 46–50 ──
with bcs as (select id as course_id from public.courses where slug = 'bcs'),
seed(day_no, band, ordinal, subject_slug, topic_bn, subtopic_bns, minutes, slot_label) as (
  values
  (46, 'p1', 1, 'math', 'ভগ্নাংশ ও সরলীকরণ', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (46, 'p2', 1, 'mental', 'Mathematical Operations', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (46, 'p3', 1, 'ict', 'IoT', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (47, 'p1', 1, 'mental', 'Number Series', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (47, 'p2', 1, 'geography', 'উপকূলীয় অঞ্চল ও সুন্দরবন', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (47, 'p3', 1, 'math', 'সম্ভাবনা', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (48, 'p1', 1, 'mental', 'Analogy', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (48, 'p2', 1, 'math', 'ল.সা.গু ও গ.সা.গু', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (48, 'p3', 1, 'international', 'আন্তর্জাতিক সম্মেলন ও সামিট', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (49, 'p1', 1, 'mental', 'Classification', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (49, 'p2', 1, 'bangla', 'লিঙ্গ ও বচন', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (49, 'p3', 1, 'english', 'Poetry & Poets', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (50, 'p1', 1, 'mental', 'Missing Number', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (50, 'p2', 1, 'international', 'বিপ্লব ও রাজনৈতিক পরিবর্তন', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (50, 'p3', 1, 'bd', 'বৈদেশিক সম্পর্ক ও উন্নয়ন পরিকল্পনা', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট')
),
built as (
  select b.course_id,
         s.day_no,
         s.ordinal,
         date '2026-12-01' + (s.day_no - 1) as routine_date,
         ((s.day_no - 1) / 7) + 1 as week_index,
         s.band, s.topic_bn, s.subtopic_bns, s.minutes, s.slot_label,
         case
           when day_no <= 30 then 'ফেজ ১'
           when day_no <= 60 then 'ফেজ ২'
           when day_no <= 90 then 'ফেজ ৩'
         end as phase,
         (select su.id from public.subjects su
           where su.course_id = b.course_id and su.slug = s.subject_slug limit 1) as subject_id
    from seed s cross join bcs b
)
insert into public.jh_r90_stage
  (day_no, band, ordinal, routine_date, phase, week_index, subject_id, topic_bn,
   subtopic_bns, minutes, slot_label, task_kind)
select day_no, band, ordinal, routine_date, phase, week_index, subject_id, topic_bn,
       subtopic_bns, minutes, slot_label,
       case when band = 'p3' and (topic_bn like '%Revision%' or topic_bn like '%previous BCS%')
            then 'revision' else 'study' end
  from built;

-- ── দিন 51–55 ──
with bcs as (select id as course_id from public.courses where slug = 'bcs'),
seed(day_no, band, ordinal, subject_slug, topic_bn, subtopic_bns, minutes, slot_label) as (
  values
  (51, 'p1', 1, 'ethics', 'সুশাসন', array['সংজ্ঞা', 'বৈশিষ্ট্য', 'মূলনীতি']::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (51, 'p2', 1, 'bd', 'নির্বাচন ব্যবস্থা ও সাংবিধানিক প্রতিষ্ঠান', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (51, 'p3', 1, 'mental', 'Course of Action', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (52, 'p1', 1, 'ethics', 'স্বচ্ছতা ও জবাবদিহিতা', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (52, 'p2', 1, 'ict', 'Computer Software', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (52, 'p3', 1, 'science', 'ধাতু, অধাতু ও সংকর ধাতু', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (53, 'p1', 1, 'ethics', 'নৈতিকতা', array['সংজ্ঞা', 'প্রকৃতি', 'নৈতিক মূল্যবোধ']::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (53, 'p2', 1, 'english', 'Analogy', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (53, 'p3', 1, 'bangla', 'ছোটগল্প ও নাট্যসাহিত্য', array['গল্পকার', 'নাট্যকার', 'বিখ্যাত রচনা']::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (54, 'p1', 1, 'ethics', 'জনসেবা ও পেশাগত নৈতিকতা', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (54, 'p2', 1, 'science', 'তাপ ও তাপগতিবিদ্যা', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (54, 'p3', 1, 'math', 'করণী', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (55, 'p1', 1, 'ethics', 'সততা ও নিরপেক্ষতা', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (55, 'p2', 1, 'math', 'মিশ্রণ ও ঐকিক নিয়ম', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (55, 'p3', 1, 'geography', 'দুর্যোগ ঝুঁকি হ্রাস', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট')
),
built as (
  select b.course_id,
         s.day_no,
         s.ordinal,
         date '2026-12-01' + (s.day_no - 1) as routine_date,
         ((s.day_no - 1) / 7) + 1 as week_index,
         s.band, s.topic_bn, s.subtopic_bns, s.minutes, s.slot_label,
         case
           when day_no <= 30 then 'ফেজ ১'
           when day_no <= 60 then 'ফেজ ২'
           when day_no <= 90 then 'ফেজ ৩'
         end as phase,
         (select su.id from public.subjects su
           where su.course_id = b.course_id and su.slug = s.subject_slug limit 1) as subject_id
    from seed s cross join bcs b
)
insert into public.jh_r90_stage
  (day_no, band, ordinal, routine_date, phase, week_index, subject_id, topic_bn,
   subtopic_bns, minutes, slot_label, task_kind)
select day_no, band, ordinal, routine_date, phase, week_index, subject_id, topic_bn,
       subtopic_bns, minutes, slot_label,
       case when band = 'p3' and (topic_bn like '%Revision%' or topic_bn like '%previous BCS%')
            then 'revision' else 'study' end
  from built;

-- ── দিন 56–60 ──
with bcs as (select id as course_id from public.courses where slug = 'bcs'),
seed(day_no, band, ordinal, subject_slug, topic_bn, subtopic_bns, minutes, slot_label) as (
  values
  (56, 'p1', 1, 'bangla', 'Revision + previous BCS questions', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (56, 'p2', 1, 'mental', 'Puzzle & Seating Arrangement', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (56, 'p3', 1, 'ethics', 'সরকারি নীতি ও প্রশাসন', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (57, 'p1', 1, 'english', 'Revision + previous BCS questions', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (57, 'p2', 1, 'ethics', 'অংশগ্রহণমূলক শাসন', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (57, 'p3', 1, 'ict', 'E-governance ও ডিজিটাল সেবা', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (58, 'p1', 1, 'international', 'Revision + previous BCS questions', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (58, 'p2', 1, 'geography', 'Revision of P2 topics', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (58, 'p3', 1, 'mental', 'Word Formation', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (59, 'p1', 1, 'science', 'Revision + previous BCS questions', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (59, 'p2', 1, 'bangla', 'Revision of P2 topics', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (59, 'p3', 1, 'international', 'আফ্রিকান ইউনিয়ন ও অন্যান্য সংস্থা', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (60, 'p1', 1, 'math', 'Revision + previous BCS questions', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (60, 'p2', 1, 'bd', 'Revision of P2 topics', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (60, 'p3', 1, 'english', 'Novelists & Novels', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট')
),
built as (
  select b.course_id,
         s.day_no,
         s.ordinal,
         date '2026-12-01' + (s.day_no - 1) as routine_date,
         ((s.day_no - 1) / 7) + 1 as week_index,
         s.band, s.topic_bn, s.subtopic_bns, s.minutes, s.slot_label,
         case
           when day_no <= 30 then 'ফেজ ১'
           when day_no <= 60 then 'ফেজ ২'
           when day_no <= 90 then 'ফেজ ৩'
         end as phase,
         (select su.id from public.subjects su
           where su.course_id = b.course_id and su.slug = s.subject_slug limit 1) as subject_id
    from seed s cross join bcs b
)
insert into public.jh_r90_stage
  (day_no, band, ordinal, routine_date, phase, week_index, subject_id, topic_bn,
   subtopic_bns, minutes, slot_label, task_kind)
select day_no, band, ordinal, routine_date, phase, week_index, subject_id, topic_bn,
       subtopic_bns, minutes, slot_label,
       case when band = 'p3' and (topic_bn like '%Revision%' or topic_bn like '%previous BCS%')
            then 'revision' else 'study' end
  from built;

-- ── দিন 61–65 ──
with bcs as (select id as course_id from public.courses where slug = 'bcs'),
seed(day_no, band, ordinal, subject_slug, topic_bn, subtopic_bns, minutes, slot_label) as (
  values
  (61, 'p1', 1, 'ethics', 'Revision + previous BCS questions', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (61, 'p2', 1, 'international', 'Revision of P2 topics', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (61, 'p3', 1, 'bd', 'মেগা প্রকল্প', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (62, 'p1', 1, 'english', 'Revision + previous BCS questions', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (62, 'p2', 1, 'ict', 'Revision of P2 topics', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (62, 'p3', 1, 'geography', 'মানচিত্র ও সময় অঞ্চল', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (62, 'p3', 2, 'bd', 'প্রাচীন ও মধ্যযুগের বাংলা', array['রাজবংশ', 'শাসনব্যবস্থা']::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (63, 'p1', 1, 'international', 'Revision + previous BCS questions', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (63, 'p2', 1, 'geography', 'Revision of P2 topics', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (63, 'p3', 1, 'english', 'Literary Movements', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (63, 'p3', 2, 'science', 'জৈবপ্রযুক্তি', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (64, 'p1', 1, 'science', 'Revision + previous BCS questions', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (64, 'p2', 1, 'ethics', 'Revision of P2 topics', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (64, 'p3', 1, 'english', 'Literary Terms', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (64, 'p3', 2, 'ict', 'Cloud Computing', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (65, 'p1', 1, 'math', 'Revision + previous BCS questions', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (65, 'p2', 1, 'bangla', 'Revision of P2 topics', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (65, 'p3', 1, 'mental', 'Paper Folding & Cutting', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (65, 'p3', 2, 'geography', 'অক্ষাংশ ও দ্রাঘিমাংশ', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)')
),
built as (
  select b.course_id,
         s.day_no,
         s.ordinal,
         date '2026-12-01' + (s.day_no - 1) as routine_date,
         ((s.day_no - 1) / 7) + 1 as week_index,
         s.band, s.topic_bn, s.subtopic_bns, s.minutes, s.slot_label,
         case
           when day_no <= 30 then 'ফেজ ১'
           when day_no <= 60 then 'ফেজ ২'
           when day_no <= 90 then 'ফেজ ৩'
         end as phase,
         (select su.id from public.subjects su
           where su.course_id = b.course_id and su.slug = s.subject_slug limit 1) as subject_id
    from seed s cross join bcs b
)
insert into public.jh_r90_stage
  (day_no, band, ordinal, routine_date, phase, week_index, subject_id, topic_bn,
   subtopic_bns, minutes, slot_label, task_kind)
select day_no, band, ordinal, routine_date, phase, week_index, subject_id, topic_bn,
       subtopic_bns, minutes, slot_label,
       case when band = 'p3' and (topic_bn like '%Revision%' or topic_bn like '%previous BCS%')
            then 'revision' else 'study' end
  from built;

-- ── দিন 66–70 ──
with bcs as (select id as course_id from public.courses where slug = 'bcs'),
seed(day_no, band, ordinal, subject_slug, topic_bn, subtopic_bns, minutes, slot_label) as (
  values
  (66, 'p1', 1, 'ethics', 'Revision + previous BCS questions', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (66, 'p2', 1, 'bd', 'Revision of P2 topics', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (66, 'p3', 1, 'english', 'Literary Quotations', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (66, 'p3', 2, 'bangla', 'ভাষার ইতিহাস', array['বাংলা ভাষার উৎপত্তি ও ক্রমবিকাশ']::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (67, 'p1', 1, 'english', 'Revision + previous BCS questions', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (67, 'p2', 1, 'international', 'Revision of P2 topics', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (67, 'p3', 1, 'bd', 'ব্রিটিশ শাসন', array['পলাশীর যুদ্ধ', 'স্থায়ী বন্দোবস্ত']::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (67, 'p3', 2, 'science', 'বিবর্তন', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (68, 'p1', 1, 'international', 'Revision + previous BCS questions', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (68, 'p2', 1, 'geography', 'Revision of P2 topics', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (68, 'p3', 1, 'ict', 'Blockchain', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (68, 'p3', 2, 'mental', 'Mirror & Water Image', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (69, 'p1', 1, 'science', 'Revision + previous BCS questions', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (69, 'p2', 1, 'ict', 'Revision of P2 topics', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (69, 'p3', 1, 'geography', 'সমুদ্র, প্রণালি ও দ্বীপ', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (69, 'p3', 2, 'english', 'Literary Awards', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (70, 'p1', 1, 'math', 'Revision + previous BCS questions', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (70, 'p2', 1, 'english', 'Revision of P2 topics', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (70, 'p3', 1, 'ethics', 'আন্তর্জাতিক নৈতিক মানদণ্ড', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (70, 'p3', 2, 'bangla', 'ভাষা ও উপভাষা', array['আঞ্চলিক ভাষা', 'সাধু ও চলিত রীতি']::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)')
),
built as (
  select b.course_id,
         s.day_no,
         s.ordinal,
         date '2026-12-01' + (s.day_no - 1) as routine_date,
         ((s.day_no - 1) / 7) + 1 as week_index,
         s.band, s.topic_bn, s.subtopic_bns, s.minutes, s.slot_label,
         case
           when day_no <= 30 then 'ফেজ ১'
           when day_no <= 60 then 'ফেজ ২'
           when day_no <= 90 then 'ফেজ ৩'
         end as phase,
         (select su.id from public.subjects su
           where su.course_id = b.course_id and su.slug = s.subject_slug limit 1) as subject_id
    from seed s cross join bcs b
)
insert into public.jh_r90_stage
  (day_no, band, ordinal, routine_date, phase, week_index, subject_id, topic_bn,
   subtopic_bns, minutes, slot_label, task_kind)
select day_no, band, ordinal, routine_date, phase, week_index, subject_id, topic_bn,
       subtopic_bns, minutes, slot_label,
       case when band = 'p3' and (topic_bn like '%Revision%' or topic_bn like '%previous BCS%')
            then 'revision' else 'study' end
  from built;

-- ── দিন 71–75 ──
with bcs as (select id as course_id from public.courses where slug = 'bcs'),
seed(day_no, band, ordinal, subject_slug, topic_bn, subtopic_bns, minutes, slot_label) as (
  values
  (71, 'p1', 1, 'ethics', 'Revision + previous BCS questions', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (71, 'p2', 1, 'bangla', 'Revision of P2 topics', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (71, 'p3', 1, 'math', 'স্থানাঙ্ক জ্যামিতি', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (71, 'p3', 2, 'bd', 'বঙ্গভঙ্গ ও নবজাগরণ', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (72, 'p1', 1, 'english', 'Revision + previous BCS questions', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (72, 'p2', 1, 'ethics', 'Revision of P2 topics', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (72, 'p3', 1, 'science', 'শিল্প রসায়ন', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (72, 'p3', 2, 'ict', 'Big Data', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (73, 'p1', 1, 'international', 'Revision + previous BCS questions', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (73, 'p2', 1, 'bd', 'Revision of P2 topics', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (73, 'p3', 1, 'mental', 'Embedded Figures', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (73, 'p3', 2, 'geography', 'মরুভূমি ও তৃণভূমি', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (74, 'p1', 1, 'science', 'Revision + previous BCS questions', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (74, 'p2', 1, 'geography', 'Revision of P2 topics', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (74, 'p3', 1, 'english', 'Literary Periods', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (74, 'p3', 2, 'international', 'উপনিবেশবাদ ও স্বাধীনতা আন্দোলন', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (75, 'p1', 1, 'math', 'Revision + previous BCS questions', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (75, 'p2', 1, 'international', 'Revision of P2 topics', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (75, 'p3', 1, 'ethics', 'টেকসই উন্নয়ন', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (75, 'p3', 2, 'bangla', 'অনুবাদ', array['বাংলা থেকে ইংরেজি', 'ইংরেজি থেকে বাংলা']::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)')
),
built as (
  select b.course_id,
         s.day_no,
         s.ordinal,
         date '2026-12-01' + (s.day_no - 1) as routine_date,
         ((s.day_no - 1) / 7) + 1 as week_index,
         s.band, s.topic_bn, s.subtopic_bns, s.minutes, s.slot_label,
         case
           when day_no <= 30 then 'ফেজ ১'
           when day_no <= 60 then 'ফেজ ২'
           when day_no <= 90 then 'ফেজ ৩'
         end as phase,
         (select su.id from public.subjects su
           where su.course_id = b.course_id and su.slug = s.subject_slug limit 1) as subject_id
    from seed s cross join bcs b
)
insert into public.jh_r90_stage
  (day_no, band, ordinal, routine_date, phase, week_index, subject_id, topic_bn,
   subtopic_bns, minutes, slot_label, task_kind)
select day_no, band, ordinal, routine_date, phase, week_index, subject_id, topic_bn,
       subtopic_bns, minutes, slot_label,
       case when band = 'p3' and (topic_bn like '%Revision%' or topic_bn like '%previous BCS%')
            then 'revision' else 'study' end
  from built;

-- ── দিন 76–80 ──
with bcs as (select id as course_id from public.courses where slug = 'bcs'),
seed(day_no, band, ordinal, subject_slug, topic_bn, subtopic_bns, minutes, slot_label) as (
  values
  (76, 'p1', 1, 'ethics', 'Revision + previous BCS questions', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (76, 'p2', 1, 'science', 'Revision of P2 topics', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (76, 'p3', 1, 'math', 'অসমতা', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (76, 'p3', 2, 'bd', 'জাতীয় প্রতীক ও দিবস', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (77, 'p1', 1, 'english', 'Revision + previous BCS questions', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (77, 'p2', 1, 'math', 'Revision of P2 topics', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (77, 'p3', 1, 'science', 'পলিমার ও দৈনন্দিন রসায়ন', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (77, 'p3', 2, 'ict', 'Robotics', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (78, 'p1', 1, 'international', 'Revision + previous BCS questions', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (78, 'p2', 1, 'ict', 'Revision of P2 topics', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (78, 'p3', 1, 'mental', 'Cube & Dice', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (78, 'p3', 2, 'geography', 'আন্তর্জাতিক পরিবেশ সংস্থা', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (79, 'p1', 1, 'science', 'Revision + previous BCS questions', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (79, 'p2', 1, 'mental', 'Revision of P2 topics', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (79, 'p3', 1, 'english', 'Major Literary Works', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (79, 'p3', 2, 'international', 'বিশ্ব ভূরাজনীতি', array['Geopolitics']::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (80, 'p1', 1, 'math', 'Revision + previous BCS questions', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (80, 'p2', 1, 'english', 'Revision of P2 topics', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (80, 'p3', 1, 'ethics', 'নৈতিক দর্শন', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (80, 'p3', 2, 'bangla', 'সাময়িকী ও পত্রিকা', array['সম্পাদক', 'প্রকাশকাল']::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)')
),
built as (
  select b.course_id,
         s.day_no,
         s.ordinal,
         date '2026-12-01' + (s.day_no - 1) as routine_date,
         ((s.day_no - 1) / 7) + 1 as week_index,
         s.band, s.topic_bn, s.subtopic_bns, s.minutes, s.slot_label,
         case
           when day_no <= 30 then 'ফেজ ১'
           when day_no <= 60 then 'ফেজ ২'
           when day_no <= 90 then 'ফেজ ৩'
         end as phase,
         (select su.id from public.subjects su
           where su.course_id = b.course_id and su.slug = s.subject_slug limit 1) as subject_id
    from seed s cross join bcs b
)
insert into public.jh_r90_stage
  (day_no, band, ordinal, routine_date, phase, week_index, subject_id, topic_bn,
   subtopic_bns, minutes, slot_label, task_kind)
select day_no, band, ordinal, routine_date, phase, week_index, subject_id, topic_bn,
       subtopic_bns, minutes, slot_label,
       case when band = 'p3' and (topic_bn like '%Revision%' or topic_bn like '%previous BCS%')
            then 'revision' else 'study' end
  from built;

-- ── দিন 81–85 ──
with bcs as (select id as course_id from public.courses where slug = 'bcs'),
seed(day_no, band, ordinal, subject_slug, topic_bn, subtopic_bns, minutes, slot_label) as (
  values
  (81, 'p1', 1, 'ethics', 'Revision + previous BCS questions', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (81, 'p2', 1, 'bangla', 'Revision of P2 topics', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (81, 'p3', 1, 'math', 'বিন্যাস ও সমাবেশ', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (81, 'p3', 2, 'bd', 'সংস্কৃতি ও ঐতিহ্য', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (82, 'p1', 1, 'english', 'Revision + previous BCS questions', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (82, 'p2', 1, 'ethics', 'Revision of P2 topics', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (82, 'p3', 1, 'science', 'পারমাণবিক শক্তি', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (82, 'p3', 2, 'ict', 'বাংলাদেশের ICT নীতি', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (83, 'p1', 1, 'international', 'Revision + previous BCS questions', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (83, 'p2', 1, 'bd', 'Revision of P2 topics', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (83, 'p3', 1, 'mental', 'Figure Rotation', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (83, 'p3', 2, 'geography', 'পরিবেশ সংরক্ষণ আইন', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (84, 'p1', 1, 'science', 'Revision + previous BCS questions', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (84, 'p2', 1, 'geography', 'Revision of P2 topics', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (84, 'p3', 1, 'english', 'Drama & Dramatists', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (84, 'p3', 2, 'international', 'সমুদ্রপথ ও কৌশলগত অঞ্চল', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (85, 'p1', 1, 'math', 'Revision + previous BCS questions', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (85, 'p2', 1, 'international', 'Revision of P2 topics', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (85, 'p3', 1, 'ethics', 'সামাজিক দায়িত্ব', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (85, 'p3', 2, 'bangla', 'সাহিত্য আন্দোলন', array['নবজাগরণ', 'আধুনিক সাহিত্য আন্দোলন']::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)')
),
built as (
  select b.course_id,
         s.day_no,
         s.ordinal,
         date '2026-12-01' + (s.day_no - 1) as routine_date,
         ((s.day_no - 1) / 7) + 1 as week_index,
         s.band, s.topic_bn, s.subtopic_bns, s.minutes, s.slot_label,
         case
           when day_no <= 30 then 'ফেজ ১'
           when day_no <= 60 then 'ফেজ ২'
           when day_no <= 90 then 'ফেজ ৩'
         end as phase,
         (select su.id from public.subjects su
           where su.course_id = b.course_id and su.slug = s.subject_slug limit 1) as subject_id
    from seed s cross join bcs b
)
insert into public.jh_r90_stage
  (day_no, band, ordinal, routine_date, phase, week_index, subject_id, topic_bn,
   subtopic_bns, minutes, slot_label, task_kind)
select day_no, band, ordinal, routine_date, phase, week_index, subject_id, topic_bn,
       subtopic_bns, minutes, slot_label,
       case when band = 'p3' and (topic_bn like '%Revision%' or topic_bn like '%previous BCS%')
            then 'revision' else 'study' end
  from built;

-- ── দিন 86–90 ──
with bcs as (select id as course_id from public.courses where slug = 'bcs'),
seed(day_no, band, ordinal, subject_slug, topic_bn, subtopic_bns, minutes, slot_label) as (
  values
  (86, 'p1', 1, 'ethics', 'Revision + previous BCS questions', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (86, 'p2', 1, 'science', 'Revision of P2 topics', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (86, 'p3', 1, 'math', 'তথ্য বিশ্লেষণ', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (86, 'p3', 2, 'bd', 'পরিবহন ও যোগাযোগ', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (87, 'p1', 1, 'english', 'Revision + previous BCS questions', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (87, 'p2', 1, 'math', 'Revision of P2 topics', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (87, 'p3', 1, 'science', 'জ্বালানি ও পেট্রোকেমিক্যাল', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (87, 'p3', 2, 'ict', 'Cyber Law', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)'),
  (88, 'p1', 1, 'international', 'Revision + previous BCS questions', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (88, 'p2', 1, 'ict', 'Revision of P2 topics', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (88, 'p3', 1, 'mental', 'Spatial Reasoning', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (89, 'p1', 1, 'science', 'Revision + previous BCS questions', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (89, 'p2', 1, 'mental', 'Revision of P2 topics', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (89, 'p3', 1, 'geography', 'SDGs ও পরিবেশ', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট'),
  (90, 'p1', 1, 'math', 'Revision + previous BCS questions', array[]::text[], 120, 'P1 Main · ২ ঘণ্টা'),
  (90, 'p2', 1, 'ethics', 'Revision of P2 topics', array[]::text[], 60, 'P2 Second · ১ ঘণ্টা'),
  (90, 'p3', 1, 'english', 'Major Authors', array[]::text[], 45, 'P3/P4 Third · ৪৫ মিনিট')
),
built as (
  select b.course_id,
         s.day_no,
         s.ordinal,
         date '2026-12-01' + (s.day_no - 1) as routine_date,
         ((s.day_no - 1) / 7) + 1 as week_index,
         s.band, s.topic_bn, s.subtopic_bns, s.minutes, s.slot_label,
         case
           when day_no <= 30 then 'ফেজ ১'
           when day_no <= 60 then 'ফেজ ২'
           when day_no <= 90 then 'ফেজ ৩'
         end as phase,
         (select su.id from public.subjects su
           where su.course_id = b.course_id and su.slug = s.subject_slug limit 1) as subject_id
    from seed s cross join bcs b
)
insert into public.jh_r90_stage
  (day_no, band, ordinal, routine_date, phase, week_index, subject_id, topic_bn,
   subtopic_bns, minutes, slot_label, task_kind)
select day_no, band, ordinal, routine_date, phase, week_index, subject_id, topic_bn,
       subtopic_bns, minutes, slot_label,
       case when band = 'p3' and (topic_bn like '%Revision%' or topic_bn like '%previous BCS%')
            then 'revision' else 'study' end
  from built;

with bcs as (select id as course_id from public.courses where slug = 'bcs'),
r as (
  select g.*,
         -- A shared 45-minute block is written as two subject rows. Storing 45
         -- on each would make the day claim 90 minutes, so the block's duration
         -- is shared out across its topics, remainder first: 45 becomes 23 + 22
         -- rather than 22 + 22, so the day still totals exactly 45.
         (g.minutes / count(*) over (partition by g.day_no, g.band)
          + case when g.ordinal <= g.minutes % count(*) over (partition by g.day_no, g.band)
                 then 1 else 0 end)::smallint as block_minutes,
         case g.band
           when 'p1' then 'P1 Main'
           when 'p2' then 'P2 Second'
           else 'P3/P4 Third'
         end as slot_name,
         case g.band
           when 'p1' then 'P1 Main'
           when 'p2' then 'P2 Second'
           else 'P3/P4 Third'
         end
         || ' — ' || case
              when array_length(g.subtopic_bns, 1) is not null
                then g.topic_bn || ' (' || array_to_string(g.subtopic_bns, ', ') || ')'
              else g.topic_bn
            end as slot_title,
         case
           when array_length(g.subtopic_bns, 1) is not null
             then g.topic_bn || ' — ' || array_to_string(g.subtopic_bns, ', ')
           else g.topic_bn
         end as focus_bn
    from public.jh_r90_stage g
)
insert into public.routines
  (course_id, kind, routine_date, title_en, title_bn, subject_id, minutes,
   focus_note_bn, slot_label, target_bn, task_kind, week_index, status, created_by)
select b.course_id, 'daily', r.routine_date,
       'দিন ' || r.day_no || ' · ' || r.phase || ' · ' || r.slot_title,
       'দিন ' || r.day_no || ' · ' || r.phase || ' · ' || r.slot_title,
       r.subject_id, r.block_minutes,
       r.focus_bn, r.slot_label, null, r.task_kind, r.week_index, 'published', null
  from r cross join bcs b
on conflict (course_id, kind, routine_date, subject_id, topic_id, slot_label) do update
  set title_bn = excluded.title_bn,
      title_en = excluded.title_en,
      minutes = excluded.minutes,
      focus_note_bn = excluded.focus_note_bn,
      task_kind = excluded.task_kind,
      week_index = excluded.week_index,
      status = 'published',
      archived_at = null,
      updated_at = now();

-- ---------------------------------------------------------------------------
-- Bind the freshly written days to the course's routine plan.
--
-- Importing the rows alone is not enough: the student planner reads a PLAN,
-- not loose sessions. Without this step the plan keeps `start_date NULL` and
-- zero linked sessions, so the page computes "Day ০ / ৯০" and "০%" while the
-- admin manager happily counts 90 days of imported rows — the exact split that
-- made the two views disagree.
--
-- Dates and duration are DERIVED from the rows just inserted, never typed, so a
-- re-import of a changed plan moves the plan's span with it.
-- ---------------------------------------------------------------------------
do $$
declare
  v_plan_id uuid;
  v_course_id uuid;
  v_first date;
  v_last date;
  v_days integer;
begin
  select id into v_course_id from public.courses where slug = 'bcs';
  if v_course_id is null then
    return;
  end if;

  select p.id into v_plan_id
    from public.routine_plans p
   where p.course_id = v_course_id
   order by p.created_at
   limit 1;

  -- A course can legitimately have no plan row yet; create one rather than
  -- silently leaving the imported days unbound.
  if v_plan_id is null then
    insert into public.routine_plans
      (course_id, title_bn, title_en, description_bn, duration_days, level, status)
    values
      (v_course_id, 'BCS প্রিলিমিনারি ৯০ দিনের রুটিন', 'BCS Preliminary 90-day routine',
       'P1 + P2 + P3 অথবা P4 — প্রতিদিন তিনটি স্লট, ৩ ঘণ্টা ৪৫ মিনিট।',
       90, 'standard', 'draft')
    returning id into v_plan_id;
  end if;

  update public.routines r
     set plan_id = v_plan_id
   where r.course_id = v_course_id
     and r.status = 'published'
     and r.plan_id is null;

  select min(r.routine_date), max(r.routine_date), count(distinct r.routine_date)
    into v_first, v_last, v_days
    from public.routines r
   where r.plan_id = v_plan_id;

  if v_first is null then
    return;
  end if;

  update public.routine_plans p
     set start_date = v_first,
         end_date = v_last,
         duration_days = case when v_days between 1 and 400 then v_days else p.duration_days end,
         status = 'published',
         published_at = coalesce(p.published_at, now())
   where p.id = v_plan_id;
end $$;

drop table if exists public.jh_r90_stage;
