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
