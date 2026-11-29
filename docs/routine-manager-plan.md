# Routine Manager redesign — implementation plan (from the audit)

## What exists today (verified, not assumed)

| Layer | Reality |
|---|---|
| Data | **One table: `public.routines`** — one row = one study session (course, kind, `routine_date`, subject/topic/subtopic, `minutes`, `slot_label`, `task_kind`, `status`, `topic_ids`/`subtopic_ids` arrays). No plan grouping anywhere. |
| Live volume | bcs 305 rows (296 published, 9 archived), petrobangla-ae-eee 173 published. The other 8 courses are empty. **No draft rows at all.** |
| Slot labels | Real and human: `P1 Main · ২ ঘণ্টা`, `P2 Second · ১ ঘণ্টা`, `P3/P4 Third · ৪৫ মিনিট`, `বিকাল ৩:৩০–৫:৩০`. Priority is therefore *derivable* from `slot_label` — no new column needed, no drift. |
| Uniqueness | `routines_unique_slot_idx (course_id, kind, routine_date, subject_id, topic_id, slot_label)` NULLS NOT DISTINCT — so "one row per slot per day" is already enforced structurally. |
| RLS | `routines`: public reads `status='published' AND course published`; staff read/write via `jh_has_permission('routine.manage')`. |
| Admin UI | `(admin)/admin/routines/page.tsx` — flat list of the last ~120 rows, 7-day window. `RoutineCsvImport` — single-step upload, 336 lines. No course/plan selector, no day grouping, no history. |
| Import | `POST /api/admin/routines/import` — two-phase dry_run/commit, transactional on insert, but **no course ownership re-derivation of plan context, no batch record, no mode selection**. |
| Student | `(dashboard)/routines/page.tsx` → `listRoutines()` filters `status='published'` and builds a course-wise sheet. This must keep working untouched. |

## What I will add (additive only — nothing dropped, nothing rewritten)

1. **`routine_plans`** — the missing grouping level: course → plan → days → sessions.
   `routines.plan_id` (nullable, `on delete set null`). **Legacy rows keep `plan_id NULL` on purpose** and surface in the UI as the course's "সাধারণ রুটিন" — no backfill, so no row is rewritten and no published day changes meaning.
2. **RLS tightening, not loosening** — a published row inside a draft/archived plan must not reach students. The student read policy gains `plan_id is null or plan.status='published'`. Legacy rows (`plan_id NULL`) behave exactly as today.
3. **`routine_import_batches`** — one record per import (file, mode, rows, rejected, admin).
4. **`routine_plan_revisions`** — jsonb snapshot on every publish, so a republish never destroys the previous published version.
5. Server-side **course ownership re-derivation** for plan and every imported row (`course_id`/`plan_id` from the session context, never from the CSV).
6. Rebuilt admin UI: course+plan selectors, KPI cards from real queries, day-wise builder with per-day totals, bulk actions, tabs (Overview · Days · Import · History · Settings), 9-step import wizard with row-level validation, and a student preview that reads only published data.
7. Student preview + publish gate: required days, subjects belonging to the course, valid dates, no duplicate sessions.

## Deliberately deferred (reported, not silently skipped)

- Calendar view and virtualised rendering for plan sizes beyond a few thousand rows (server pagination caps at 200 sessions/request meanwhile).
- Full revision **diff/restore UI** — snapshots are stored and readable; restore is a follow-up.
- CSV column-mapping UI beyond auto-detection (the parser already accepts Bangla and English aliases; unmapped columns are reported, never guessed).
