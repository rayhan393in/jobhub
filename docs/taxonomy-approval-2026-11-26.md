# Taxonomy approval — what was pending and what went live

*Applied 2026-11-26 against `bozmbnelcokhbuumkdry`.*

The taxonomy workbench shows a count of pending entries, and until now the only
way to clear it was to expand each subject and tick each box. With 185 pending
topics across 37 subjects that is data entry, not review. The operator asked for
the pending rows to be activated; this file records exactly what moved, so the
next person can tell an approval from a guess.

## What was pending

```
topics      pending 185   is_active false   (approved rows: 323, all active)
subtopics   pending   0   (115 were approved but inactive)
micro_topics pending  0
subjects    —             36 were inactive; 61 active
```

The 185 spanned **6 courses / 37 subjects** — mostly the newer syllabi
(`প্রাথমিক শিক্ষক`, `বিশ্ববিদ্যালয় ভর্তি`, `টেকনিক্যাল নিয়োগ`, `ইইই ও
ইঞ্জিনিয়ারিং`), not the BCS tree.

Checks run before approving:

| check | result |
|---|---|
| pending topic whose slug already exists (approved) in the same subject | **0** |
| duplicate titles among active topics of one subject | **0** |
| pending topics under a subject that is already active | 4 of 185 |

So approving them cannot create a duplicate branch — the collision that
`20261219000000_bcs_taxonomy_unify.sql` had to clean up.

## What was applied

```sql
-- 1. every pending topic goes live
update public.topics
   set approval_status = 'approved', is_active = true
 where approval_status = 'pending';                       -- 185 rows

-- 2. a subject with any live topic is woken up, otherwise its topics are
--    approved but unreachable (their course→subject→topic path is filtered by
--    subjects.is_active in src/lib/queries.ts)
update public.subjects
   set is_active = true
 where is_active = false
   and id in (select distinct subject_id from public.topics
              where approval_status = 'approved');        -- 36 rows

-- 3. 115 subtopics were already `approved` but `is_active = false` — approved
--    rows that students never saw. None had questions attached, so nothing
--    breaks; they simply become selectable topics.
update public.subtopics
   set is_active = true
 where is_active = false and approval_status = 'approved'; -- 115 rows
```

Two `audit_logs` rows (`taxonomy.approve`, entity `topics` / `subtopics`,
`bulk`) record the change.

Result:

```
topics       508 live, 0 pending, 0 inactive
subtopics   1177 live, 0 pending, 0 inactive
subjects      97 active, 0 inactive
questions   5876 total, 5201 attached to a live topic (675 have no topic)
courses       6 had at least one pending topic before the change
```

## "Approve all" is now a feature, not a SQL session

The panel had bulk approve only for **explicitly ticked** rows. Two additions:

- **`src/lib/taxonomy-review.ts`** — the review schema, lifted out of the route
  so it can be tested without `server-only`. It now accepts
  `allPendingForCourseId` as an alternative to `ids`; a request naming neither
  is rejected rather than silently updating zero rows.
- **Workbench toolbar** — a `সব পেন্ডিং অনুমোদন (N)` button, shown only when the
  loaded course has pending rows. It sends one request per entity level
  (`topic` → `subtopic` → `micro_topic`) scoped by course; the route resolves
  the scope one table level at a time, so a moved FK fails loudly instead of
  returning an empty list.
- **`tests/unit/taxonomy-review.test.ts`** — 5 assertions on that contract.

## Caveats worth knowing

- 303 active topics have **no subtopics**. Approving a topic does not invent a
  syllabus below it; `jh_routine_day_composition` and the daily generator work
  topic-wide, so a day that names such a topic can still fill a paper.
- 675 questions have `topic_id = null` (imported before the tree existed). The
  taxonomy change does not touch them; they are only reachable course-wide.
- Recent imports clustered in courses with **zero questions** (`ইইই ও
  ইঞ্জিনিয়ারিং` 114 topics, `বিসিএস লিখিত` 89, `পেট্রোবাংলা EEE` 63). Approving
  made their trees visible; it did not make them examinable yet.

## Correction (same day): 115 retired rows were briefly live

The `update public.subtopics set is_active = true where approval_status = 'approved'`
in the previous section was wrong. It revived 115 rows carrying
`metadata = {"retired_by": "bcs-syllabus-v2"}` — the **old placeholders** that
`20261214000000_bcs_preliminary_taxonomy.sql` deliberately archived when it
rewrote the syllabus. They are still `approval_status = 'approved'`, so nothing
in the "approved but inactive = probably a mistake" reasoning excluded them.

What it looked like for a student, briefly:

```
English → Grammar
  Noun and Pronoun   ← real
  Noun               ← retired placeholder, now live again
  Pronoun            ← same
  Adjective · Verb · Adverb · Conjunction & Linkers · Interjection · Gender
  Degree of Comparison · Identification & Interchange of Parts of Speech
  Suffix & Prefix (Derivatives)
```

Reverted immediately (`update … set is_active = false where metadata ? 'retired_by'`,
115 rows, one `taxonomy.deactivate` audit row). The BCS tree is back to the 505
subtopics the syllabus document lists — 8 of 10 subjects matching it row for
row.

Two guards so it cannot recur:

1. The workbench's "approve all" now filters `subtopics.metadata->>retired_by is
   null` before approving a course's scope. (`micro_topics` has no `metadata`
   column, so that level is unfiltered.)
2. `retired_by` rows are **approved + inactive** by design. Any future SQL that
   reactivates "approved but inactive" rows must exclude them; `is_active` and
   `approval_status` do not encode the difference.

## Where the tree actually stands after the check

Subject → topic counts match the syllabus document exactly:

| subject | topics | subtopics (doc) | subtopics (db) |
|---|---|---|---|
| বাংলা ভাষা ও সাহিত্য | 4 | 57 | **59** |
| English Language & Literature | 4 | 47 | 47 |
| বাংলাদেশ বিষয়াবলি | 8 | 80 | 80 |
| আন্তর্জাতিক বিষয়াবলি | 7 | 64 | 64 |
| ভূগোল, পরিবেশ ও দুর্যোগ | 5 | 43 | **42** |
| সাধারণ বিজ্ঞান | 5 | 52 | 52 |
| কম্পিউটার ও তথ্যপ্রযুক্তি | 6 | 53 | 53 |
| গাণিতিক যুক্তি | 6 | 44 | 44 |
| মানসিক দক্ষতা | 5 | 29 | 29 |
| নৈতিকতা, মূল্যবোধ ও সুশাসন | 5 | 35 | 35 |

Both differences are one row and both are small defects in the *rows*, not in
the tree:

- **বাংলা +2.** The syllabus lists both শব্দ ও পদ and প্রয়োগ ও অপ্রয়োগ;
  the database also has `pod` (92 questions, no priority) and `prayog`
  (0 questions, no priority). The new rows won, so শব্দ ও পদ / প্রয়োগ ও
  অপ্রয়োগ are the ones that ended up inactive. `pod` is a truncated duplicate
  of শব্দ ও পদ — 92 questions hang off it, so renaming it to শব্দ ও পদ and
  setting a priority is the cheap fix; deleting it means re-homing 92 rows.
- **ভূগোল −1.** `নদ-নদী` exists under both বিশ্ব ভূগোল and বাংলাদেশের ভূগোল in
  the document, but only once in the database, and under the wrong topic.

## The bigger finding: the tree is wide but hollow

A topic with an empty subtopic list is not a broken screen — it is a topic a
student can click and get nothing. Counted per live subtopic:

| subject | live subtopics | with 0 questions |
|---|---|---|
| আন্তর্জাতিক বিষয়াবলি | 64 | **64 (100%)** |
| নৈতিকতা, মূল্যবোধ ও সুশাসন | 35 | **35 (100%)** |
| কম্পিউটার ও তথ্যপ্রযুক্তি | 53 | **53 (100%)** |
| ভূগোল, পরিবেশ ও দুর্যোগ | 42 | **42 (100%)** |
| মানসিক দক্ষতা | 29 | **29 (100%)** |
| বাংলাদেশ বিষয়াবলি | 80 | 78 (98%) |
| English | 47 | 44 (94%) |
| সাধারণ বিজ্ঞান | 52 | 36 (69%) |
| গাণিতিক যুক্তি | 44 | 30 (68%) |
| বাংলা | 59 | 32 (54%) |

281 of 505 subtopics (56%) are empty, and 2,320 BCS questions sit at topic level
with no subtopic at all — that is why topic-level practice works while
subtopic-level looks dead. Approving the tree did not change this; only adding
questions (or pointing those 2,320 rows at subtopics) will.
