# প্রশ্ন যোগ করা — Supabase SQL Editor দিয়ে

প্রতিটা কমান্ড **Supabase Dashboard → SQL Editor**-এ। নিচের প্রতিটা স্নিপেট
প্রোডাকশনে (`bozmbnelcokhbuumkdry`) rolled-back transaction-এ চালিয়ে যাচাই করা।

---

## শুরুতেই: ডেটা-বোঝা

প্রশ্ন থাকে `public.questions` টেবিলে। বাধ্যতামূলক ফিল্ড:

| কলাম | মানে | নিয়ম |
| --- | --- | --- |
| `course_id` | কোন কোর্স | `courses.id` |
| `statement` | প্রশ্ন | কমপক্ষে **৮ অক্ষর** (trim করে) |
| `option_a` … `option_d` | ৪টি অপশন | সবগুলো লাগবে |
| `correct_option` | সঠিক উত্তর | `0`=A, `1`=B, `2`=C, `3`=D |
| `fingerprint` | ডুপ্লিকেট আটকায় | `encode(digest(statement,'sha256'),'hex')` |

ডিফল্টেই থাকে: `status='draft'`, `is_verified=false`, `question_kind='practice'`,
`difficulty='medium'`, `source_type='manual'`, `question_type='mcq'`।

> ⚠️ **`fingerprint` নিজে থেকে হয় না** — আপনাকে দিতে হবে। একই কোর্সে একই
> fingerprint দুবার ঢুকলে `unique (course_id, fingerprint)` আটকে দেবে।

---

## ধাপ ১ — সেশন সেট (একবার)

বেশিরভাগ কাজে লাগবে না, কিন্তু `jh_bulk_review`-এর জন্য দরকার:

```sql
select set_config('request.jwt.claims',
  '{"sub":"b0d40cca-e34b-42fe-bc19-dae3627b7a48","role":"authenticated"}', false);
```

---

## ধাপ ২ — বিষয় ও টপিকের id বের করা

```sql
select s.id as subject_id, s.slug, s.title_bn,
       (select count(*) from public.topics t where t.subject_id = s.id) as টপিক
from public.subjects s
where s.course_id = (select id from public.courses where slug = 'bcs')
order by s.sort_order;
```

BCS কোর্সে এখনকার বিষয়গুলো:

| subject_id | slug | যাচাইকৃত |
| --- | --- | --- |
| `0688ee2a-cca7-47b2-bf85-6249887a9d5a` | math (গণিতিক যুক্তি) | 497 |
| `df641c1a-8c23-4650-9071-84b2e78b9db0` | bangla (বাংলা) | 238 |
| `3cdd0317-b895-44f8-89e9-2d11358badc8` | ict (কম্পিউটার) | 146 |
| `c71982a7-58d6-4632-9ca5-6922fdfb9485` | english | 132 |
| `3c11a812-5286-41fb-862a-509c2e910b02` | science (সাধারণ বিজ্ঞান) | 124 |
| `35fc02d8-4fe4-433c-8d22-72a539618f1f` | bd (বাংলাদেশ বিষয়াবলি) | 114 |
| `be454138-3852-4af8-921f-081fdeaf5322` | international | 105 |
| `2b2235ac-ed39-4e83-a1ff-7c030fbb37d1` | geography (ভূগোল) | 83 |
| `8ce518d7-b0be-432b-bea2-90318d9985ad` | mental (মানসিক দক্ষতা) | 80 |
| `1350e8fc-3097-4503-8aa3-0b437b5c3ce1` | ethics (নৈতিকতা) | 80 |

নির্দিষ্ট বিষয়ের টপিক:

```sql
select t.id as topic_id, t.slug, t.title_bn, t.sort_order
from public.topics t
join public.subjects s on s.id = t.subject_id
where s.course_id = (select id from public.courses where slug='bcs')
  and s.slug = 'bangla'
order by t.sort_order;
```

> `topic_id` না দিলেও প্রশ্ন ঢোকে (nullable)। কিন্তু পরীক্ষার composition
> বিষয়ভিত্তিক প্রশ্ন টানে, তাই **subject_id সবসময় দিন**, topic_id দিলে আরও ভালো।

---

## ধাপ ৩ — একটা প্রশ্ন যোগ করা

```sql
insert into public.questions (
  course_id, subject_id, topic_id,
  statement, option_a, option_b, option_c, option_d,
  correct_option, explanation,
  difficulty, source, source_type, year,
  status, is_verified,
  fingerprint, created_by
)
select
  (select id from public.courses where slug = 'bcs'),
  su.id,
  t.id,
  'বাংলা বর্ণমালায় মোট ব্যঞ্জনবর্ণ কতটি?',
  '৩৯টি', '৪১টি', '৫০টি', '১১টি',
  0,                                       -- সঠিক: ৩৯টি (A)
  'বাংলা বর্ণমালায় ব্যঞ্জনবর্ণ ৩৯টি।',
  'easy', 'JobHub editorial', 'manual', null,
  'draft', false,
  encode(digest('বাংলা বর্ণমালায় মোট ব্যঞ্জনবর্ণ কতটি?', 'sha256'), 'hex'),
  'b0d40cca-e34b-42fe-bc19-dae3627b7a48'
from public.subjects su
join public.topics t on t.subject_id = su.id
where su.slug = 'bangla'
  and su.course_id = (select id from public.courses where slug = 'bcs')
order by t.sort_order
limit 1
returning id, status, is_verified;
```

**স্বয়ংক্রিয় যা ঘটে** (ট্রিগার):

- `question_topic_links`-এ একটা primary লিংক তৈরি হয় (`jh_autolink_question`)।
- `status='draft'` + `is_verified=false` → **কোনো পরীক্ষা এখনো এটা পাবে না**।

---

## ধাপ ৪ — সরাসরিই যাচাইকৃত (approved) হিসেবে ঢোকানো

অ্যাডমিন হিসেবে নিজে যাচাই করছেন — এক ধাপে:

```sql
insert into public.questions (
  course_id, subject_id, topic_id,
  statement, option_a, option_b, option_c, option_d,
  correct_option, explanation, difficulty, source, source_type,
  status, is_verified, verified_by, verified_at,
  fingerprint, created_by
)
select
  (select id from public.courses where slug = 'bcs'),
  su.id, t.id,
  'বাংলা বর্ণমালায় মোট স্বরবর্ণ কতটি?',
  '৭টি', '১১টি', '৩৯টি', '৫০টি',
  1,
  'স্বরবর্ণ ১১টি।',
  'easy', 'JobHub editorial', 'manual',
  'approved', true, 'b0d40cca-e34b-42fe-bc19-dae3627b7a48', now(),
  encode(digest('বাংলা বর্ণমালায় মোট স্বরবর্ণ কতটি?', 'sha256'), 'hex'),
  'b0d40cca-e34b-42fe-bc19-dae3627b7a48'
from public.subjects su
join public.topics t on t.subject_id = su.id
where su.slug = 'bangla'
  and su.course_id = (select id from public.courses where slug='bcs')
order by t.sort_order
limit 1
returning id, status, is_verified;
```

**নিয়ম (ডেটাবেস নিজেই মানে):**

```sql
-- এটা ব্যর্থ হবে: approved কিন্তু verified নয়
check (status <> 'approved' or is_verified)
```

আর `guard_question_verification` ট্রিগার: `source_type='ai_assisted'` + `approved`
হলে স্পষ্ট editorial যাচাই ছাড়া ছাড়ে না।

**যাচাই করে দেখুন** — availability বাড়ল কি না:

```sql
select public.jh_question_availability(
  (select id from public.courses where slug='bcs'),
  (select id from public.subjects where slug='bangla'
     and course_id=(select id from public.courses where slug='bcs')),
  null, null) as যাচাইকৃত_বাংলা;
```

(যাচাই করা হয়েছে: আগে ২৩৮, approved হিসেবে ঢোকানোর পরে ২৩৯। draft হিসেবে
ঢোকালে সংখ্যা বাড়ে না।)

---

## ধাপ ৫ — একসাথে অনেক প্রশ্ন (bulk)

`values` লিস্টে সব প্রশ্ন, প্রতিটার fingerprint নিজে থেকে:

```sql
with c as (select id from public.courses where slug = 'bcs'),
     su as (select id from public.subjects
             where course_id = (select id from c) and slug = 'bangla'),
     t  as (select id from public.topics
             where subject_id = (select id from su)
             order by sort_order limit 1),
     rows_in (statement, a, b, cc, d, ans, expl) as (
       values
         ('বাংলা বর্ণমালায় মোট স্বরবর্ণ কতটি?',        '৭টি',   '১১টি', '৩৯টি', '৫০টি', 1, 'স্বরবর্ণ ১১টি।'),
         ('বাংলা বর্ণমালায় মোট ব্যঞ্জনবর্ণ কতটি?',     '৩৯টি',  '৪১টি', '৫০টি', '১১টি', 0, 'ব্যঞ্জনবর্ণ ৩৯টি।'),
         ('বাংলা ভাষায় মোট কার কতটি?',               '১০টি',  '১১টি', '১২টি', '৯টি',  0, 'কার ১০টি।')
     )
insert into public.questions (
  course_id, subject_id, topic_id,
  statement, option_a, option_b, option_c, option_d,
  correct_option, explanation, difficulty, source, source_type,
  status, is_verified, verified_by, verified_at,
  fingerprint, created_by
)
select (select id from c), (select id from su), (select id from t),
       r.statement, r.a, r.b, r.cc, r.d, r.ans, r.expl,
       'medium', 'JobHub editorial', 'manual',
       'approved', true, 'b0d40cca-e34b-42fe-bc19-dae3627b7a48', now(),
       encode(digest(r.statement, 'sha256'), 'hex'),
       'b0d40cca-e34b-42fe-bc19-dae3627b7a48'
from rows_in r
returning id, statement;
```

> ডুপ্লিকেট থাকলে পুরো insert ব্যর্থ হবে (`unique (course_id, fingerprint)`).
> বাঁচতে চাইলে শেষে `on conflict (course_id, fingerprint) do nothing` যোগ করুন।

---

## ধাপ ৬ — CSV থেকে আনার ধারণা

Supabase SQL Editor-এ CSV সরাসরি পড়া যায় না। দুটো পথ:

1. **Dashboard → Table Editor → questions → Insert → Import CSV** — সবচেয়ে সহজ।
2. SQL-এ values লিস্ট বানিয়ে (উপরের ধাপ ৫) — একসাথে ৫০-১০০টা পর্যন্ত ঠিক আছে।

CSV-তে যা লাগবে: `statement, option_a, option_b, option_c, option_d,
correct_option`। ফাঁকা ঘর যেন না থাকে, আর statement কমপক্ষে ৮ অক্ষর।

---

## ধাপ ৭ — draft → যাচাই (approve) করা

`jh_bulk_review` ফাংশনটা ব্যবহার করুন — audit ও verified_by নিজেই বসায়:

```sql
select set_config('request.jwt.claims',
  '{"sub":"b0d40cca-e34b-42fe-bc19-dae3627b7a48","role":"authenticated"}', false);

select public.jh_bulk_review(
  'approve',
  (select array_agg(id) from public.questions
    where course_id = (select id from public.courses where slug='bcs')
      and status = 'draft'
      and created_at > now() - interval '1 hour'),   -- এইমাত্র যোগ করা
  '{}'::jsonb,
  null
) as ফলাফল;
```

(যাচাই করা: `status='approved'`, `is_verified=true`, `verified_by` বসে গেছে।)

শুধু একটাকে:

```sql
update public.questions
set status = 'approved', is_verified = true,
    verified_by = 'b0d40cca-e34b-42fe-bc19-dae3627b7a48', verified_at = now()
where id = 'এখানে-id';
```

বাতিল / রিভিউতে পাঠানো:

```sql
update public.questions set status = 'rejected' where id = 'এখানে-id';
update public.questions set status = 'pending_review' where id = 'এখানে-id';
```

---

## ধাপ ৮ — সঠিক উত্তর ভুল দিয়েছেন? (পরে সংশোধন)

```sql
update public.questions
set correct_option = 2,           -- 0=A, 1=B, 2=C, 3=D
    explanation = 'সঠিক ব্যাখ্যা…',
    updated_at = now()
where id = 'এখানে-id';
```

⚠️ প্রশ্ন বদলালে `fingerprint`-ও বদলাতে হবে, নাহলে পুরনো fingerprint-এ থেকে যাবে:

```sql
update public.questions
set statement = 'নতুন প্রশ্ন?',
    fingerprint = encode(digest('নতুন প্রশ্ন?', 'sha256'), 'hex')
where id = 'এখানে-id';
```

---

## ধাপ ৯ — গুরুত্বপূর্ণ: পুরনো পরীক্ষায় প্রশ্নটা ঢুকবে না

পরীক্ষার প্রশ্নপত্র **immutable** — একবার তৈরি হলে নতুন প্রশ্ন নিজে থেকে যোগ হয় না।
তাই যোগ করার পরে:

```sql
-- ১. কোন পরীক্ষায় নতুন প্রশ্ন দরকার, দেখুন (এখনো প্রকাশিত হয়নি)
select e.id, e.title_bn, (e.starts_at at time zone 'Asia/Dhaka') as শুরু_ঢাকা
from public.exam_schedules e
where e.course_id = (select id from public.courses where slug='bcs')
  and e.status = 'published'
  and e.starts_at > now()
order by e.starts_at;

-- ২. নির্দিষ্ট পরীক্ষার paper নতুন করে বানান (পুরনোটা সংস্করণে সংরক্ষিত থাকবে)
select public.jh_rebuild_paper(
  'এখানে-exam-id',
  'b0d40cca-e34b-42fe-bc19-dae3627b7a48'::uuid
) as নতুন_paper;
```

অথবা `jh_edit_exam` দিয়ে প্রশ্নসংখ্যা/সময় বদলালে paper নিজেই নতুন হয়।

> শুরু হয়ে যাওয়া বা attempt থাকা পরীক্ষার paper আর বদলানো যাবে না — ফ্রিজ ট্রিগার
> আটকে দেবে। এটাই সঠিক আচরণ।

---

## ধাপ ১০ — প্রশ্ন দেখা / খোঁজা

```sql
select id, statement, status, is_verified, difficulty,
       (select s.title_bn from public.subjects s where s.id = q.subject_id) as বিষয়,
       (select t.title_bn from public.topics t where t.id = q.topic_id) as টপিক
from public.questions q
where q.course_id = (select id from public.courses where slug='bcs')
  and q.status = 'draft'
order by q.created_at desc
limit 50;
```

শব্দ দিয়ে খোঁজা:

```sql
select id, statement, status
from public.questions
where course_id = (select id from public.courses where slug='bcs')
  and statement ilike '%বর্ণমালা%'
limit 20;
```

কোন প্রশ্ন কতবার পরীক্ষায় এসেছে:

```sql
select q.statement, count(eq.id) as বার
from public.questions q
left join public.exam_questions eq on eq.question_id = q.id
where q.course_id = (select id from public.courses where slug='bcs')
group by q.id, q.statement
order by বার desc, q.statement
limit 20;
```

---

## ধাপ ১১ — মুছে ফেলা / আর্কাইভ

```sql
-- কোনো পরীক্ষায় ব্যবহৃত কিনা দেখুন
select count(*) as ব্যবহৃত from public.exam_questions where question_id = 'এখানে-id';

-- ০ হলে মুছে ফেলুন (topic_links cascade)
delete from public.questions where id = 'এখানে-id';

-- ব্যবহৃত হলে আর্কাইভ (নিরাপদ, ইতিহাস থাকে)
update public.questions
set status = 'archived', archived_at = now()
where id = 'এখানে-id';
```

---

## ধাপ ১২ — ভুল ধরার কুয়েরি

```sql
-- সঠিক উত্তর ফাঁকা/সীমার বাইরে
select id, correct_option from public.questions
where course_id=(select id from public.courses where slug='bcs')
  and (correct_option is null or correct_option not between 0 and 3);

-- approved কিন্তু verified নয় (থাকলেই সমস্যা)
select id, statement from public.questions
where status='approved' and is_verified = false;

-- বিষয় ছাড়া প্রশ্ন (composition টানতে পারবে না)
select count(*) from public.questions
where course_id=(select id from public.courses where slug='bcs')
  and subject_id is null;

-- অপশন ফাঁকা
select id from public.questions
where course_id=(select id from public.courses where slug='bcs')
  and (btrim(option_a)='' or btrim(option_b)='' or btrim(option_c)='' or btrim(option_d)='');

-- বিষয়ভিত্তিক যাচাইকৃত মজুত বনাম চাহিদা
select s.slug,
       public.jh_question_availability((select id from public.courses where slug='bcs'), s.id, null, null) as আছে
from public.subjects s
where s.course_id=(select id from public.courses where slug='bcs')
order by আছে desc;
```

---

## ❗ যে ভুলগুলো সহজে হয়

1. **`fingerprint` না দেওয়া** → `null value in column "fingerprint"`।
2. **একই প্রশ্ন দুইবার** → `duplicate key … questions_course_id_fingerprint_key`।
3. **`status='approved'` কিন্তু `is_verified=false`** → CHECK ভাঙবে।
4. **statement ৮ অক্ষরের কম** → `questions_statement_check`।
5. **`correct_option` এ 1-4 লেখা** → এখানে 0-3 (0=A)। 4 দিলে CHECK ভাঙবে।
6. **`question_kind='exact_pyq'` বা `'similar_concept'` বসানো** → verified
   `evidence_records` ছাড়া ট্রিগার আটকাবে। SQL Editor থেকে **'practice'** রাখুন।
7. **প্রশ্ন যোগ করেই ভাবা পরীক্ষায় ঢুকে গেছে** → পুরনো paper immutable, ধাপ ৯ দেখুন।
8. **কোর্স বদলে ফেলা** → সবসময় `course_id` দিন, নইলে ভুল কোর্সে ঢুকবে।

---

## চিটশিট

| কাজ | কমান্ড |
| --- | --- |
| বিষয়/টপিক id | `select id, slug, title_bn from public.subjects where course_id=…` |
| ১টা প্রশ্ন | `insert into public.questions (…) values (…)` (ধাপ ৩) |
| অনেকে একসাথে | `with rows_in (…) as (values …) insert … select …` (ধাপ ৫) |
| যাচাই | `select public.jh_bulk_review('approve', ids[], '{}'::jsonb, null)` |
| মজুত দেখা | `select public.jh_question_availability(course, subject, null, null)` |
| paper নতুন | `select public.jh_rebuild_paper(exam_id, actor)` |
| খোঁজা | `where statement ilike '%…%'` |
| মুছুন | `delete from public.questions where id=…` |

---

## সবচেয়ে কম পথ (যদি তাড়া থাকে)

```sql
-- ১. বিষয় ঠিক করুন (bangla = df641c1a-…)
-- ২. এই একটাই কমান্ড, শুধু statement/অপশন বদলে বদলে চালান
insert into public.questions (
  course_id, subject_id, statement, option_a, option_b, option_c, option_d,
  correct_option, explanation, source, source_type, status, is_verified,
  verified_by, verified_at, fingerprint, created_by)
values (
  (select id from public.courses where slug='bcs'),
  (select id from public.subjects where slug='bangla'
     and course_id=(select id from public.courses where slug='bcs')),
  'এখানে প্রশ্ন লিখুন?', 'অপশন A', 'অপশন B', 'অপশন C', 'অপশন D',
  0, 'ব্যাখ্যা লিখুন', 'JobHub editorial', 'manual', 'approved', true,
  'b0d40cca-e34b-42fe-bc19-dae3627b7a48', now(),
  encode(digest('এখানে প্রশ্ন লিখুন?', 'sha256'), 'hex'),
  'b0d40cca-e34b-42fe-bc19-dae3627b7a48')
returning id;
```

প্রশ্ন ও digest-এর লেখা **হুবহু এক** হতে হবে, নাহলে fingerprint ভুল হবে।
