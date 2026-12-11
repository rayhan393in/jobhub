# Live Exam — Supabase SQL Editor দিয়ে কাজ করার গাইড

সব কমান্ড এখানে **Supabase Dashboard → SQL Editor**-এ চালাতে হবে। UI লাগবে না।

প্রতিটা ফাংশনের আগে **একবার** নিচের ২ লাইন চালান — এতে `auth.uid()` আপনার
super_admin অ্যাকাউন্ট হয়, যা ফাংশনগুলো নিজেরাই যাচাই করে।

```sql
-- ===== প্রতিবার শুরুতেই এটা (একবার চালালেই হবে) =====
select set_config(
  'request.jwt.claims',
  '{"sub":"b0d40cca-e34b-42fe-bc19-dae3627b7a48","role":"authenticated"}',
  false      -- false = এই সেশনের জন্য থাকবে
);
```

> **কেন দরকার:** `jh_publish_one`, `jh_edit_exam` ইত্যাদি `jh_has_permission('exam.publish')`
> দিয়ে চেক করে, যেটা `auth.uid()` থেকে রোল পড়ে। SQL Editor-এ auth.uid() ফাঁকা, তাই এই
> লাইনটা ছাড়া "প্রকাশের অনুমতি নেই।" আসবে।

---

## ধাপ ১ — সব Live Exam দেখা

```sql
select
  e.id,
  e.title_bn                                          as নাম,
  e.status                                            as অবস্থা,
  (e.starts_at at time zone 'Asia/Dhaka')             as শুরু_ঢাকা,
  (e.ends_at   at time zone 'Asia/Dhaka')             as শেষ_ঢাকা,
  e.duration_minutes                                  as মিনিট,
  e.question_count                                    as প্রশ্ন,
  (select count(*) from public.exam_papers p where p.schedule_id = e.id) as paper,
  (select count(*) from public.exam_questions q
     join public.exam_papers p on p.id = q.paper_id
    where p.schedule_id = e.id)                       as paper_প্রশ্ন,
  (select count(*) from public.exam_attempts a where a.schedule_id = e.id) as অ্যাটেম্পট
from public.exam_schedules e
where e.course_id = (select id from public.courses where slug = 'bcs')
order by e.starts_at;
```

`paper_প্রশ্ন` যদি `প্রশ্ন`-এর সমান না হয়, ওই পরীক্ষায় সমস্যা আছে (ধাপ ৯ দেখুন)।

শুধু ড্রাফট:

```sql
select e.id, e.title_bn, (e.starts_at at time zone 'Asia/Dhaka') as শুরু_ঢাকা
from public.exam_schedules e
where e.course_id = (select id from public.courses where slug = 'bcs')
  and e.status = 'draft'
order by e.starts_at;
```

---

## ধাপ ২ — নতুন ড্রাফট তৈরি

⏰ **সময়ের ফাঁদ:** `'2027-01-15 21:00'` লিখলে সেটা UTC ধরা হয় → ঢাকায় রাত ৩টা।
তাই নিচের মতো **ঢাকার তারিখ + সময় → `at time zone 'Asia/Dhaka'`** রূপ ব্যবহার করুন।

```sql
-- নিচের ৪টা মান বদলান
--   +120 দিন  → কত দিন পরে
--   21:00     → ঢাকার সময়
--   100       → প্রশ্নসংখ্যা
--   60        → সময়কাল (মিনিট)

insert into public.exam_schedules (
  course_id, kind, exam_kind,
  title_bn, title_en,
  starts_at, ends_at, result_release_at,
  duration_minutes, question_count, total_marks,
  positive_marks, negative_marks,
  status, created_by, settings
)
select
  (select id from public.courses where slug = 'bcs'),
  'daily_live', 'daily',
  'নতুন লাইভ পরীক্ষা', 'New live exam',
  w.s,                                                   -- শুরু
  w.s + interval '60 minutes',                           -- শেষ
  w.s + interval '90 minutes',                           -- ফল প্রকাশ (শেষের ৩০ মিনিট পরে)
  60,                                                    -- duration
  100,                                                   -- question_count
  100,                                                   -- total = প্রশ্ন × positive
  1, 0.25,                                               -- সঠিক / ভুলের নম্বর
  'draft', 'b0d40cca-e34b-42fe-bc19-dae3627b7a48',
  '{"source":"sql_editor"}'::jsonb
from (
  select (((now() at time zone 'Asia/Dhaka')::date + 120) + time '21:00')
           at time zone 'Asia/Dhaka' as s
) w
returning id, status, (starts_at at time zone 'Asia/Dhaka') as শুরু_ঢাকা;
```

`id` লিখে রাখুন — পরের ধাপে লাগবে।

**নম্বর মিলছে কিনা:**

```sql
select (total_marks = question_count * positive_marks) as নম্বর_মিলছে
from public.exam_schedules where id = 'এখানে-id';
```

---

## ধাপ ৩ — প্রশ্নব্যাংক যথেষ্ট কিনা দেখা

```sql
select public.jh_question_availability(
  (select id from public.courses where slug = 'bcs'),
  null, null, null
) as যাচাইকৃত_প্রশ্ন;
```

এটা **প্রকাশের আগে** দেখে নিন। `প্রশ্নসংখ্যা`-এর চেয়ে কম হলে প্রকাশ ব্যর্থ হবে।

বিষয়ভিত্তিক ভাগ দেখতে:

```sql
select s.name_bn as বিষয়,
       public.jh_question_availability(
         (select id from public.courses where slug='bcs'), s.id, null, null) as যাচাইকৃত
from public.subjects s
where s.course_id = (select id from public.courses where slug='bcs')
order by যাচাইকৃত desc;
```

---

## ধাপ ৪ — প্রত্নতাত্ত্বিক composition (৭০/২০/১০ ধরনের ভাগ)

রুটিনের পরীক্ষাগুলোতে `settings.composition` ফিক্সড থাকে। নিজে বানাতে চাইলে:

```sql
update public.exam_schedules
set settings = jsonb_build_object('composition', jsonb_build_object('items', jsonb_build_array(
      jsonb_build_object('subject_id',
        (select id from public.subjects where course_id = (select id from public.courses where slug='bcs')
           and name_bn like '%বাংলা%' limit 1),
        'topic_id', null, 'subtopic_id', null, 'count', 70),
      jsonb_build_object('subject_id',
        (select id from public.subjects where course_id = (select id from public.courses where slug='bcs')
           and name_bn like '%সাধারণ বিজ্ঞান%' limit 1),
        'topic_id', null, 'subtopic_id', null, 'count', 20),
      jsonb_build_object('subject_id',
        (select id from public.subjects where course_id = (select id from public.courses where slug='bcs')
           and name_bn like '%English%' limit 1),
        'topic_id', null, 'subtopic_id', null, 'count', 10)
    )))
where id = 'এখানে-id';
```

অনুপাত ঠিক রেখে অন্য মোটে নামাতে (যেমন ৫০ প্রশ্ন):

```sql
select public.jh_scale_composition(
  (select settings->'composition' from public.exam_schedules where id = 'এখানে-id'),
  50
) as নতুন_composition;
```

---

## ধাপ ৫ — এক পরীক্ষা প্রকাশ (প্রশ্নপত্র তৈরি হয়)

```sql
select public.jh_publish_one('এখানে-id') as ফলাফল;
```

সফল হলে:

```json
{"id":"…","published":true,"already":false,"paper_id":"…"}
```

আগেই প্রকাশিত হলে: `"already": true` (কিছুই বদলায় না)।
ব্যর্থ হলে `"published": false` আর বাংলায় `error` — যেমন
`"ব্যাংকে মাত্র ৩২০টি যাচাইকৃত প্রশ্ন আছে — প্রয়োজন ৫০০টি"`।

**এটা কি চেক করে:** শুরুর সময় ভবিষ্যতে? কোর্স প্রকাশিত? ব্যাংকে যথেষ্ট প্রশ্ন?
তারপর immutable paper + প্রশ্ন লিংক বানায়, `published_at` বসায়, audit লেখে।

পেপার ঠিক আছে কিনা:

```sql
select p.id as paper, p.question_count as paper_প্রশ্ন, count(q.id) as লিংকড
from public.exam_papers p left join public.exam_questions q on q.paper_id = p.id
where p.schedule_id = 'এখানে-id'
group by p.id, p.question_count;
```

> `jh_publish_one` **ব্যর্থতায় exception ছোড়ে না** (নেই-ই বা অনুমতি নেই — ওই দুটোয় ছোড়ে)।
> তাই batch-এ একটার ব্যর্থতায় বাকিগুলো থামে না।

---

## ধাপ ৬ — সব একসাথে প্রকাশ (রুটিনের ৯০ দিন)

একবারে সর্বোচ্চ **২০০টি**, এক ট্রানজেকশনে, তারিখের ক্রমে:

```sql
-- সব ড্রাফট
select public.jh_publish_schedules(
  (select id from public.courses where slug = 'bcs'),
  (select array_agg(e.id order by e.starts_at)
     from public.exam_schedules e
    where e.course_id = (select id from public.courses where slug='bcs')
      and e.status = 'draft')
) as ফলাফল;
```

ফলাফল:

```json
{"requested":89,"published":89,"failed":0,"already":0,"repaired":0,
 "results":[{"id":"…","published":true,"paper_id":"…"}, …]}
```

শুধু নির্দিষ্ট তারিখের সীমায় (যেমন প্রথম ১০ দিন):

```sql
select public.jh_publish_schedules(
  (select id from public.courses where slug='bcs'),
  (select array_agg(e.id order by e.starts_at)
     from public.exam_schedules e
    where e.course_id = (select id from public.courses where slug='bcs')
      and e.status = 'draft'
      and e.starts_at < now() + interval '10 days')
) as ফলাফল;
```

**ব্যর্থগুলো আলাদা করে দেখা:**

```sql
select r->>'id' as id, r->>'error' as কারণ
from jsonb_array_elements(
  (select public.jh_publish_schedules(
     (select id from public.courses where slug='bcs'),
     (select array_agg(e.id) from public.exam_schedules e
       where e.course_id=(select id from public.courses where slug='bcs') and e.status='draft')
   )->'results')
) r
where (r->>'published')::boolean = false;
```

> ⚠️ `jh_publish_schedules` **atomic নয়** per-exam — একটার ব্যর্থতা বাকিগুলোকে
> rollback করে না। কিন্তু পুরো কল ব্যর্থ হয় যদি id-গুলো অন্য কোর্সের হয় বা অনুমতি না থাকে।

---

## ধাপ ৭ — প্রকাশিত পরীক্ষা এডিট করা যায় কি?

```sql
select public.jh_exam_edit_state('এখানে-id') as অবস্থা;
```

| ফল | মানে |
| --- | --- |
| `{"editable":true,"draft":true}` | ড্রাফট — সব বদলানো যাবে |
| `{"editable":true,"published":true,"rebuilds_paper":true}` | প্রকাশিত, শুরু হয়নি — নাম/সময়/প্রশ্নসংখ্যা/নম্বর বদলানো যাবে, paper নতুন হবে |
| `{"editable":false,"reason":"পরীক্ষা শুরু হয়ে গেছে…"}` | শুরু হয়ে গেছে — বন্ধ |
| `{"editable":false,"reason":"শিক্ষার্থীর জমা দেওয়া উত্তর আছে…"}` | কেউ উত্তর দিয়েছে — বন্ধ |
| `{"editable":false,"reason":"সম্পন্ন পরীক্ষা…"}` | completed/cancelled/archived — বন্ধ |

---

## ধাপ ৮ — এডিট করা

শুধু যেগুলো বদলাতে চান, সেগুলো দিন (বাকিগুলো নিজে থেকেই আছে):

```sql
select public.jh_edit_exam(
  'এখানে-id',
  'b0d40cca-e34b-42fe-bc19-dae3627b7a48',      -- কে করছে (audit-এর জন্য)
  jsonb_build_object(
    'titleBn',        'নতুন নাম',
    'startsAt',       '2027-01-15T21:00:00+06:00',
    'durationMinutes', 90,
    'questionCount',   80,
    'positiveMarks',   1,
    'negativeMarks',   0.25
  )
) as ফলাফল;
```

ফল:

```json
{"ok":true,"status":"published","rebuilt_paper":true,"paper_id":"নতুন-paper-id",
 "previous_paper_id":"পুরনো-paper-id","config_version":2}
```

গুরুত্বপূর্ণ আচরণ:

- `total_marks` **নিজে থেকে** `questionCount × positiveMarks` হয়ে যায় — আপনাকে দিতে হবে না।
- `ends_at` = `startsAt + durationMinutes`; `result_release_at` = শেষ + আগের ব্যবধান।
- `questionCount` বদলালে `settings.composition` **অনুপাতে scale** হয় (৭০/২০/১০ → ৫৬/১৬/৮)।
- published হলে এবং কনফিগ বদলালে **paper নতুন তৈরি হয়**, আর পুরনোটা `exam_paper_versions`-এ রাখা হয়।
- শুরুর সময় ভবিষ্যতে না হলে: `"শুরুর সময় ভবিষ্যতে হতে হবে।"`

শুধু নাম বদলাতে (paper অপরিবর্তিত):

```sql
select public.jh_edit_exam('এখানে-id', 'b0d40cca-…'::uuid, '{"titleBn":"শুধু নাম"}'::jsonb);
```

পুরনো paper-এর ইতিহাস:

```sql
select v.version_no, v.question_count,
       jsonb_array_length(v.questions) as প্রশ্ন_সংরক্ষিত,
       v.reason_bn, v.created_at
from public.exam_paper_versions v
where v.schedule_id = 'এখানে-id'
order by v.version_no;
```

---

## ধাপ ৯ — সমস্যা খোঁজা (health check)

```sql
-- paper ছাড়া প্রকাশিত পরীক্ষা (পুরনো বাগের ছাপ)
select e.id, e.title_bn, (e.starts_at at time zone 'Asia/Dhaka') as শুরু_ঢাকা
from public.exam_schedules e
where e.status in ('draft','published')
  and not exists (select 1 from public.exam_papers p where p.schedule_id = e.id);

-- paper-এর দৈর্ঘ্য পরীক্ষার প্রশ্নসংখ্যার সাথে মিলছে না
select e.id, e.title_bn, e.question_count,
       (select count(*) from public.exam_questions q
          join public.exam_papers p on p.id=q.paper_id where p.schedule_id=e.id) as paper_প্রশ্ন
from public.exam_schedules e
where e.status in ('draft','published')
  and (select count(*) from public.exam_questions q
         join public.exam_papers p on p.id=q.paper_id where p.schedule_id=e.id)
      not in (0, e.question_count);

-- composition-এর যোগফল প্রশ্নসংখ্যার সাথে মিলছে না
select e.id, e.title_bn, e.question_count,
       (select sum((i->>'count')::int) from jsonb_array_elements(e.settings->'composition'->'items') i) as composition_total
from public.exam_schedules e
where e.settings ? 'composition'
  and jsonb_array_length(coalesce(e.settings->'composition'->'items','[]'::jsonb)) > 0
  and (select coalesce(sum((i->>'count')::int),0) from jsonb_array_elements(e.settings->'composition'->'items') i)
      <> e.question_count;
```

প্রথম কুয়েরিতে কিছু আসলে **ঐ পরীক্ষাগুলো আবার `jh_publish_one` চালান** — paper
নেই বলে ধরে নিজেই তৈরি করে দেবে (repair):

```sql
select public.jh_publish_one(id) from public.exam_schedules e
where e.status in ('draft','published')
  and not exists (select 1 from public.exam_papers p where p.schedule_id = e.id);
```

---

## ধাপ ১০ — বাতিল / সম্পন্ন / আর্কাইভ / পুনরুদ্ধার

এগুলো ফাংশন নয়, সরাসরি `update` — কারণ এগুলো কোনো paper তৈরি করে না।
তবে **শুরু হয়ে যাওয়া বা attempt থাকা পরীক্ষা ফ্রিজ ট্রিগার আটকে দেবে**।

```sql
-- বাতিল (ড্রাফট বা প্রকাশিত, শুরুর আগে)
update public.exam_schedules
set status = 'cancelled', cancelled_at = now()
where id = 'এখানে-id';

-- সম্পন্ন হিসেবে চিহ্নিত
update public.exam_schedules set status = 'completed' where id = 'এখানে-id';

-- আর্কাইভ
update public.exam_schedules
set status = 'archived', archived_at = now()
where id = 'এখানে-id';

-- আর্কাইভ থেকে ফেরানো (শুরু হয়ে গেলে published, নাহলে draft)
update public.exam_schedules
set status = case when starts_at <= now() then 'published' else 'draft' end,
    archived_at = null
where id = 'এখানে-id';
```

> ⚠️ `draft/published` + একই `course_id, kind, starts_at` = unique index ভাঙবে।
> "একই সময়ে দুটো পরীক্ষা" চাইলে আগেরটা বাতিল/আর্কাইভ করুন, অথবা সময় বদলান।

---

## ধাপ ১১ — মুছে ফেলা

শুধু সেই পরীক্ষা যাতে **কেউ অংশ নেয়নি**:

```sql
-- আগে দেখে নিন কেউ আছে কিনা
select count(*) as অ্যাটেম্পট from public.exam_attempts where schedule_id = 'এখানে-id';

-- ০ হলে:
delete from public.exam_schedules where id = 'এখানে-id';
```

paper ও প্রশ্ন-লিংক cascade-এ মুছে যাবে। attempt থাকলে `jh_guard_exam_delete`
আটকে দেবে — তখন বাতিল বা আর্কাইভ করুন।

---

## ধাপ ১২ — paper বানানো / নতুন করে বানানো (উন্নত)

```sql
-- published পরীক্ষার paper নতুন করে বানানো (পুরনোটা সংস্করণে রাখবে)
select public.jh_rebuild_paper('এখানে-id', 'b0d40cca-e34b-42fe-bc19-dae3627b7a48'::uuid) as নতুন_paper;
```

এটা `jh_edit_exam`-ও ভেতরে ব্যবহার করে। সরাসরি ডাকার দরকার কম।

---

## ধাপ ১৩ — ফলাফল প্রকাশ / পরীক্ষা live কিনা দেখা

```sql
-- এই মুহূর্তে কোনটা live
select e.title_bn, (e.ends_at at time zone 'Asia/Dhaka') as শেষ_ঢাকা
from public.exam_schedules e
where e.status = 'published' and now() between e.starts_at and e.ends_at;

-- attempt ও ফলাফল
select a.user_id, a.status, a.score, a.submitted_at
from public.exam_attempts a
where a.schedule_id = 'এখানে-id'
order by a.submitted_at desc nulls last;
```

---

## ধাপ ১৪ — audit দেখে কে কী করেছে

```sql
select l.created_at at time zone 'Asia/Dhaka' as সময়,
       l.action, l.entity_id, p.email, l.details
from public.audit_logs l
left join public.profiles p on p.id = l.actor_id
where l.action like 'exam.%'
order by l.created_at desc
limit 50;
```

---

## এক নজরে চিটশিট

| কাজ | কমান্ড |
| --- | --- |
| সব দেখা | `select * from public.exam_schedules where course_id = …` |
| নতুন ড্রাফট | `insert into public.exam_schedules …` (ধাপ ২) |
| ব্যাংক চেক | `select public.jh_question_availability(course, null, null, null)` |
| এক প্রকাশ | `select public.jh_publish_one(id)` |
| সব প্রকাশ | `select public.jh_publish_schedules(course, ids[])` |
| এডিট পারবো? | `select public.jh_exam_edit_state(id)` |
| এডিট | `select public.jh_edit_exam(id, actor, patch)` |
| বাতিল/আর্কাইভ | `update … set status=…` |
| মুছুন | `delete from public.exam_schedules where id=…` |
| paper নতুন | `select public.jh_rebuild_paper(id, actor)` |
| ইতিহাস | `select * from public.exam_paper_versions where schedule_id=…` |

---

## যে ভুলগুলো সহজে হয়

1. **সময় UTC হয়ে যাওয়া** — `'2027-01-15 21:00'` → ঢাকায় রাত ৩টা। সবসময়
   `… at time zone 'Asia/Dhaka'` বা `+06:00` ব্যবহার করুন।
2. **`set_config` না চালানো** — "প্রকাশের অনুমতি নেই।" আসবে।
3. **`total_marks` ভুল** — `question_count × positive_marks` হতে হবে, নাহলে
   `configIssues` আটকাবে (UI-তে)। DB-তে চেক constraint আছে কি না দেখে নিন।
4. **ড্রাফটের paper খোঁজা** — ড্রাফটে paper থাকে না, প্রকাশ করলেই তৈরি হয়।
5. **একই সময়ে দুই পরীক্ষা** — unique index ভাঙবে।
6. **শুরু হওয়া পরীক্ষা এডিট** — ফ্রিজ ট্রিগার আটকাবে, এটাই সঠিক আচরণ।
7. **`SQL Editor`-এ ভুলে `commit` না থাকা** — SQL Editor নিজেই transaction চালায়;
   পরীক্ষা করতে চাইলে `begin; … rollback;` দিয়ে দেখুন, তারপর আসল কমান্ড চালান।
