-- ---------------------------------------------------------------------------
-- BCS Preliminary: align the live tree with the printed syllabus book
-- ---------------------------------------------------------------------------
-- Source: the official "Syllabus for BCS Preliminary Test" pages (Preceptors'
-- BCS guide). Audited line by line against the live tree.
--
-- WHAT THE AUDIT FOUND
--   ✓ The subject table is already exact — 10 subjects, in order, worth
--     200 marks (30/30/25/25/10/15/15/20/15/15), matching the book's marks
--     table row for row. Nothing to change there.
--   ✓ The four marks splits the book actually prints already exist as
--     subtopics: Bangla ভাষা ১৫ / সাহিত্য ১৫ (৫+১০), English PART-I ১৫ /
--     PART-II ১৫, ICT কম্পিউটার ১০ / তথ্যপ্রযুক্তি ০৫.
--   ⚠ The right-hand numbers in বাংলাদেশ বিষয়াবলি, আন্তর্জাতিক বিষয়াবলি,
--     গাণিতিক যুক্তি and সাধারণ বিজ্ঞান are PAGE numbers, not marks. Proof:
--     the six গাণিতিক যুক্তি topics are each printed "০৪", which would total
--     24 against a 20-mark subject, and বাংলাদেশ বিষয়াবলি prints a 02 in the
--     gutter of a two-page spread. So there is no topic-level marks table to
--     encode anywhere else — deliberately NOT invented here.
--   ✗ English carried only generic rows (Parts of Speech, Verb, Clause) where
--     the book enumerates Determiner/Gender/Number, the finite vs non-finite
--     verb family, and the three subordinate clause types.
--   ✗ ICT was missing several কম্পিউটার lines (peripherals, performance,
--     embedded, practical fields) and information-technology lines.
--   ✗ Ethics was missing the book's governance-outcome angles (the relation
--     between values and good governance, its importance, its impact on
--     national development, and the benefit/cost of its absence).
--   ✗ The two Bangla rows created by 20261219000000 (পদ, প্রয়োগ ও অপ্রয়োগ)
--     were left without a priority, so they never entered the priority mix.
--
-- WHAT THIS MIGRATION DOES — additions only
--   1. Sets the missing priority on পদ / প্রয়োগ ও অপ্রয়োগ (P1, matching the
--      P1 rows they mirror) and stamps their book citation.
--   2. Inserts the missing subtopics under their book-accurate topic.
--   3. Recomputes metadata.priority_mix for every topic it touched, so the
--      "7 subtopic · P1: 3 · P2: 4" caption on the public syllabus page stays
--      truthful after the rows are added.
--
-- SAFETY
--   * Nothing is renamed, retired or deleted, and no topic is added or
--     removed — the 10 / 55 shape and the 200 marks are untouched.
--   * A candidate row is skipped when the same subject already holds an active
--     subtopic with that normalised title (jh_title_norm). The duplicate-title
--     invariant asserted by tests/db/bcs-taxonomy-unify.test.ts therefore
--     cannot be broken by this file, and the well-known Phrasal Verb case is
--     skipped automatically because Vocabulary already owns it.
--   * Idempotent: every insert is guarded by (subject, title) and the unique
--     (topic_id, slug) pair, so a second run adds nothing.
--
-- OUT OF SCOPE
--   Nothing outside course slug = 'bcs' is touched. The Mental Ability block
--   is intentionally left structurally alone: the book names six areas where
--   the tree models five by skill family, and reshaping that would retire rows
--   that questions may already point at. The mapping is recorded in
--   docs/bcs-syllabus-audit.md instead.
-- ---------------------------------------------------------------------------

-- ── ০ · কোর্স গার্ড ─────────────────────────────────────────────────────────
create temp table jh_book_course on commit drop as
select c.id as course_id from public.courses c where c.slug = 'bcs';

do $$
begin
  if not exists (select 1 from jh_book_course) then
    raise exception 'BCS কোর্স পাওয়া যায়নি';
  end if;
end $$;

-- ── ১ · বাংলা: পুরোনো দুটি সারির অনুপস্থিত priority পূরণ ────────────────────
-- ২০২৬১২১৯ মাইগ্রেশন এদের যোগ করেছিল প্রশ্ন বাছাইয়ের লক্ষ্য হিসেবে, কিন্তু
-- priority ছাড়া — তাই priority_mix ও প্রথম-পড়ার তালিকায় এরা বাদ পড়ছিল।
update public.subtopics st
   set metadata = coalesce(st.metadata, '{}'::jsonb) || jsonb_build_object(
         'priority', 'P1',
         'book_ref', 'বাংলা ভাষা ও সাহিত্য → ভাষা (১৫): ধ্বনি, বর্ণ, শব্দ, পদ, বাক্য'),
       updated_at = now()
  from public.topics t
  join public.subjects s on s.id = t.subject_id
  join jh_book_course bc on bc.course_id = s.course_id
 where st.topic_id = t.id
   and s.slug = 'bangla'
   and st.is_active
   and st.slug in ('pod', 'prayog')
   and st.metadata ->> 'priority' is null;

-- ── ২ · বইয়ের রেখা অনুযায়ী অনুপস্থিত সাব-টপিক ─────────────────────────────
--  প্রতিটি সারি: (বিষয়, টপিক, slug, title_en, title_bn, priority, book_ref)
--  sort_order টপিকের ভেতরে খালি জায়গায় বসানো হয়, তাই কোনো সারি সরে না।
create temp table jh_book_seed (
  subject_slug text,
  topic_slug   text,
  slug         text,
  title_en     text,
  title_bn     text,
  priority     text,
  book_ref     text
) on commit drop;

insert into jh_book_seed (subject_slug, topic_slug, slug, title_en, title_bn, priority, book_ref) values
  -- English · PART-I Language · A. Parts of Speech ---------------------------------
  ('english', 'grammar', 'determiner', 'Determiner',
   'Determiner', 'P1', 'English PART-I: A. Parts of Speech — The Noun: The Determiner'),
  ('english', 'grammar', 'gender-and-number', 'Gender and Number',
   'Gender and Number', 'P1', 'English PART-I: A. Parts of Speech — The Noun: The Gender; The Number'),
  ('english', 'grammar', 'finite-and-nonfinite-verb', 'Finite and Non-finite Verb',
   'Finite and Non-finite Verb', 'P1', 'English PART-I: A. Parts of Speech — The Verb: The Finite; The Non-finite'),
  ('english', 'grammar', 'participle', 'Participle',
   'Participle', 'P2', 'English PART-I: A. Parts of Speech — The Non-finite: participles'),
  ('english', 'grammar', 'infinitive', 'Infinitive',
   'Infinitive', 'P2', 'English PART-I: A. Parts of Speech — The Non-finite: infinitives'),
  ('english', 'grammar', 'gerund', 'Gerund',
   'Gerund', 'P2', 'English PART-I: A. Parts of Speech — The Non-finite: gerund'),
  ('english', 'grammar', 'linking-verb', 'Linking Verb',
   'Linking Verb', 'P2', 'English PART-I: A. Parts of Speech — The Linking Verb'),
  ('english', 'grammar', 'modals', 'Modals',
   'Modals', 'P1', 'English PART-I: A. Parts of Speech — Modals'),
  -- English · PART-I Language · C. Clauses -----------------------------------------
  ('english', 'grammar', 'noun-clause', 'Noun Clause (Subordinate)',
   'Noun Clause (Subordinate)', 'P2', 'English PART-I: C. Clauses — The Subordinate Clause: The Noun Clause'),
  ('english', 'grammar', 'adjective-clause', 'Adjective Clause (Subordinate)',
   'Adjective Clause (Subordinate)', 'P2', 'English PART-I: C. Clauses — The Subordinate Clause: The Adjective Clause'),
  ('english', 'grammar', 'adverbial-clause', 'Adverbial Clause (Subordinate)',
   'Adverbial Clause (Subordinate)', 'P2', 'English PART-I: C. Clauses — The Subordinate Clause: The Adverbial Clause & its types'),

  -- ICT · কম্পিউটার (১০) -------------------------------------------------------------
  ('ict', 'P1-computer-fundamentals-1', 'computer-peripherals', 'Computer Peripherals',
   'Computer Peripherals', 'P2', 'ICT → কম্পিউটার: কম্পিউটার পেরিফেরালস (Keyboard, Mouse, Scanner, OCR)'),
  ('ict', 'P1-computer-fundamentals-1', 'computer-performance', 'Computer Performance',
   'Computer Performance', 'P2', 'ICT → কম্পিউটার: কম্পিউটারের পারফরম্যান্স'),
  ('ict', 'P1-computer-fundamentals-1', 'computer-in-practical-fields', 'Computer in Practical Fields',
   'Computer in Practical Fields', 'P2', 'ICT → কম্পিউটার: দৈনন্দিন জীবনে কম্পিউটার'),
  ('ict', 'P1-computer-fundamentals-1', 'embedded-computer', 'Embedded Computer',
   'Embedded Computer', 'P2', 'ICT → কম্পিউটার: এমবেডেড কম্পিউটার'),
  -- ICT · তথ্যপ্রযুক্তি (০৫) --------------------------------------------------------
  ('ict', 'P1-internet-and-networking-4', 'client-server-management', 'Client-Server Management',
   'Client-Server Management', 'P2', 'ICT → তথ্যপ্রযুক্তি: ক্লায়েন্ট-সার্ভার ম্যানেজমেন্ট'),
  ('ict', 'P1-internet-and-networking-4', 'cellular-data-network', 'Cellular Data Network',
   'Cellular Data Network', 'P2', 'ICT → তথ্যপ্রযুক্তি: সেলুলার ডাটা নেটওয়ার্ক (2G/3G/4G)'),
  ('ict', 'P1-modern-information-technology-6', 'smartphone-technology', 'Smartphone Technology',
   'Smartphone Technology', 'P2', 'ICT → তথ্যপ্রযুক্তি: স্মার্টফোন'),
  ('ict', 'P1-modern-information-technology-6', 'daily-use-computing-technology', 'Daily-Use Computing Technology',
   'Daily-Use Computing Technology', 'P2', 'ICT → তথ্যপ্রযুক্তি: নিত্য প্রয়োজনীয় কম্পিউটিং প্রযুক্তি (ই-মেইল, ফ্যাক্স)'),
  ('ict', 'P1-modern-information-technology-6', 'tech-giant-services', 'Tech-Giant Services and News',
   'Tech-Giant Services and News', 'P3', 'ICT → তথ্যপ্রযুক্তি: তথ্যপ্রযুক্তির বড় প্রতিষ্ঠান ও সেবা (Google, Microsoft, IBM)'),

  -- Ethics · সুশাসন ------------------------------------------------------------------
  ('ethics', 'P1-good-governance-3', 'values-governance-relation', 'Relation between Values and Good Governance',
   'মূল্যবোধ ও সুশাসনের সম্পর্ক', 'P1', 'নৈতিকতা: Relation between Values and Good Governance'),
  ('ethics', 'P1-good-governance-3', 'general-perception-values-governance', 'General Perception of Values and Good Governance',
   'মূল্যবোধ ও সুশাসন সম্পর্কে সাধারণ ধারণা', 'P2', 'নৈতিকতা: General Perception of Values and Good Governance'),
  ('ethics', 'P1-good-governance-3', 'importance-of-good-governance', 'Importance of Values and Good Governance',
   'মূল্যবোধ ও সুশাসনের গুরুত্ব', 'P1', 'নৈতিকতা: Importance of Values and Good Governance in the life of an individual'),
  ('ethics', 'P1-good-governance-3', 'governance-national-development', 'Impact on National Development',
   'জাতীয় উন্নয়নে সুশাসনের প্রভাব', 'P1', 'নৈতিকতা: Impact of Values and Good Governance in national development'),
  ('ethics', 'P1-good-governance-3', 'establishing-good-governance', 'How Good Governance is Established',
   'সমাজে সুশাসন প্রতিষ্ঠার উপায়', 'P2', 'নৈতিকতা: How the element of Good Governance and Values can be established in society'),
  ('ethics', 'P1-good-governance-3', 'benefit-and-cost-of-absence', 'Benefit of Good Governance and Cost of its Absence',
   'সুশাসনের সুফল ও অবহেলার ক্ষতি', 'P1', 'নৈতিকতা: The benefit of Good Governance and the cost society pays in their absence');

--  কেবল সেগুলোই ঢোকানো হয় যা (ক) একই বিষয়ে ইতিমধ্যে নেই (নামের লঘু রূপে),
--  (খ) একই টপিকে একই slug-এ নেই। বাকিগুলো নীরবে বাদ যায় — idempotent।
insert into public.subtopics (topic_id, slug, title_en, title_bn, sort_order, is_active, approval_status, metadata)
select
  t.id,
  v.slug,
  v.title_en,
  v.title_bn,
  -- নতুন সারি টপিকের শেষে, seed-এর ক্রমে (P1 আগে) — কোনো বিদ্যমান সারি
  -- সরানো হয় না, sort_order কেবল পেছনে বাড়ে।
  (coalesce((select max(st2.sort_order) from public.subtopics st2 where st2.topic_id = t.id), 0)
     + row_number() over (partition by t.id order by v.priority, v.slug))::smallint,
  true,
  'approved',
  jsonb_build_object(
    'priority', v.priority,
    'syllabus', 'bcs-preliminary',
    'added_by', 'bcs-syllabus-book-audit',
    'book_ref', v.book_ref
  )
from jh_book_seed v
join jh_book_course bc on true
join public.subjects s on s.course_id = bc.course_id and s.slug = v.subject_slug
join public.topics t on t.subject_id = s.id and t.slug = v.topic_slug and t.is_active
where not exists (
        select 1
          from public.subtopics ex
          join public.topics ex_t on ex_t.id = ex.topic_id
         where ex_t.subject_id = s.id
           and ex.is_active
           and public.jh_title_norm(ex.title_bn) = public.jh_title_norm(v.title_bn)
      )
  and not exists (
        select 1 from public.subtopics ex2 where ex2.topic_id = t.id and ex2.slug = v.slug
      );

-- ── ৩ · priority_mix পুনর্গণনা ─────────────────────────────────────────────
--  topics.metadata.priority_mix হলো সিলেবাস পাতায় দেখানো ক্যাপশন
--  ("7 subtopic · P1: 3 · P2: 4")। নতুন সারি যোগ হলে সেটি বাসি হয়ে যায়, তাই
--  যে টপিকগুলোতে সত্যিই কিছু যোগ হয়েছে কেবল সেগুলোরই পুনর্গণনা করা হয় — এর
--  বাইরে হাত দেওয়া হয় না, যাতে অন্য মাইগ্রেশনের লেখা না ওল্টায়।
create temp table jh_book_touched_topics on commit drop as
select distinct t.id, t.subject_id
  from public.subtopics st
  join public.topics t on t.id = st.topic_id
  join jh_book_course bc on true
  join public.subjects s on s.id = t.subject_id and s.course_id = bc.course_id
 where st.metadata ->> 'added_by' = 'bcs-syllabus-book-audit';

update public.topics t
   set metadata = t.metadata || jsonb_build_object(
         'priority_mix', mix.detail,
         'priority', case
           when mix.p1 > 0 then 'P1'
           when mix.p2 > 0 then 'P2'
           else 'P3' end),
       updated_at = now()
  from (
    select x.id,
           count(*)::int as total,
           count(*) filter (where coalesce(st.metadata ->> 'priority', 'P2') = 'P1')::int as p1,
           count(*) filter (where coalesce(st.metadata ->> 'priority', 'P2') = 'P2')::int as p2,
           format('%s subtopic · P1: %s · P2: %s', count(*),
                  count(*) filter (where coalesce(st.metadata ->> 'priority', 'P2') = 'P1'),
                  count(*) filter (where coalesce(st.metadata ->> 'priority', 'P2') = 'P2')) as detail
      from jh_book_touched_topics x
      join public.subtopics st on st.topic_id = x.id and st.is_active
     group by x.id
  ) mix
 where t.id = mix.id;

-- ── ৪ · first-study বরাদ্দ ─────────────────────────────────────────────────
--  jh_coverage_summary প্রতি সক্রিয় সাব-টপিককে একটি "unit" ধরে, আর প্রশাসকের
--  স্টাডি-প্ল্যান পাবলিশ চেকলিস্টে `units_unassigned = 0` লাগে। নতুন সারি
--  বরাদ্দ ছাড়া রাখলে ২৬টি unit অবরাদ্দ হয়ে চেকলিস্ট লাল হয়ে যেত।
--
--  প্যাটার্নটি 20261214000000-এর মতোই: P1 আগে, ৬০ দিনে ঘুরিয়ে, একই
--  priority→high/normal/low ম্যাপিং। আগে থেকে থাকলে ছোঁয়া হয় না (unique
--  index course+topic+subtopic), তাই idempotent এবং প্রশাসকের সম্পাদনা অটুট।
with unit as (
  select s.course_id, s.id as subject_id, t.id as topic_id, st.id as subtopic_id,
         st.title_en,
         coalesce(st.metadata ->> 'priority', 'P2') as priority,
         row_number() over (
           order by case coalesce(st.metadata ->> 'priority', 'P2')
                      when 'P1' then 1 when 'P2' then 2 else 3 end,
                    s.sort_order, t.sort_order, st.sort_order, st.id) as rn
    from public.subtopics st
    join public.topics t on t.id = st.topic_id and t.is_active
    join public.subjects s on s.id = t.subject_id and s.is_active
    join jh_book_course bc on bc.course_id = s.course_id
   where st.is_active
     and st.metadata ->> 'added_by' = 'bcs-syllabus-book-audit'
)
insert into public.study_plan_assignments
  (course_id, subject_id, topic_id, subtopic_id, plan_day, first_study_date,
   minutes, priority, objective_bn)
select u.course_id, u.subject_id, u.topic_id, u.subtopic_id,
       1 + ((u.rn - 1) % 60)::smallint,
       date '2026-11-28' + (((u.rn - 1) % 60)::int),
       20,
       case u.priority when 'P1' then 'high' when 'P3' then 'low' else 'normal' end,
       'সিলেবাসের সাব-টপিক: ' || u.title_en
  from unit u
 where not exists (
   select 1 from public.study_plan_assignments a
    where a.course_id = u.course_id and a.topic_id = u.topic_id
      and a.subtopic_id is not distinct from u.subtopic_id);

-- ── ৫ · যাচাই ──────────────────────────────────────────────────────────────
--  বিষয়সংখ্যা, টপিকসংখ্যা ও মোট নম্বর অপরিবর্তিত থাকতেই হবে; নইলে বাতিল।
do $$
declare
  n_subjects int;
  n_topics   int;
  n_marks    int;
  n_bad_prio int;
begin
  select count(*) into n_subjects
    from public.subjects s join jh_book_course bc on bc.course_id = s.course_id
   where s.is_active;
  select count(distinct t.id) into n_topics
    from public.topics t join public.subjects s on s.id = t.subject_id
    join jh_book_course bc on bc.course_id = s.course_id
   where t.is_active;
  select coalesce(sum(s.weight), 0) into n_marks
    from public.subjects s join jh_book_course bc on bc.course_id = s.course_id
   where s.is_active;

  if n_subjects <> 10 or n_topics <> 55 or n_marks <> 200 then
    raise exception
      'BCS কাঠামো বদলে গেছে: subjects=%, topics=%, marks=% — প্রত্যাশিত 10/55/200',
      n_subjects, n_topics, n_marks;
  end if;

  select count(*) into n_bad_prio
    from public.subtopics st
    join public.topics t on t.id = st.topic_id
    join public.subjects s on s.id = t.subject_id
    join jh_book_course bc on bc.course_id = s.course_id
   where s.slug in ('english', 'ict', 'ethics', 'bangla')
     and t.is_active and st.is_active
     and (st.metadata ->> 'priority') not in ('P1', 'P2', 'P3');

  if n_bad_prio > 0 then
    raise exception 'priority ছাড়া সাব-টপিক রয়ে গেছে: %', n_bad_prio;
  end if;
end $$;
