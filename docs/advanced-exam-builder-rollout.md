# Advanced Exam Builder — Architecture & Production Rollout

## Active Components
- **Migrations**: `supabase/migrations/20270108000000_review_source_metadata.sql` through `20270116000000_advanced_exam_drafts.sql`.
- **Admin UI**:
  - `src/app/(admin)/admin/exam-automation/automation-dashboard.tsx`
  - `src/app/(admin)/admin/exam-automation/advanced-builder.tsx`
  - `src/app/(admin)/admin/questions/question-review-form.tsx`
- **Admin APIs**:
  - `src/app/api/admin/exam-builder/route.ts` (Inventory & 100-question preview)
  - `src/app/api/admin/exam-builder/drafts/route.ts` (`create`, `save`, `regenerate`, `publish`)
  - `src/app/api/admin/exam-builder/paper/route.ts` (Load saved draft, preflight validation, replacement candidates, single-question replace / remove-and-replace)
  - `src/app/api/admin/exam-builder/review/route.ts` (Audited question source/difficulty review)
- **Verification Suites**:
  - `tests/db/advanced-exam-inventory.test.ts`
  - `tests/db/advanced-exam-selection.test.ts`
  - `tests/integration/advanced-builder-concurrency.mjs` (PostgreSQL 17.9 real row-lock concurrency suite)

## Invariants Enforced
1. **Strict 100-question uniqueness**: Every generated, saved, edited, or published paper contains exactly 100 distinct approved & verified questions (`count = 100`, `distinct = 100`). Silent `< 100` fallback is prohibited.
2. **Automatic Routine-Based Mode**:
   - Pulls strictly from the selected routine day's published routine scope first, then fills any shortfall only from earlier published routine days in the same routine plan (prioritizing less recently used topics/questions).
   - Enforces `previous <= 60` and `editorial >= 40` based on verified `evidence_records` (`match_kind = 'exact'`, `verified_by IS NOT NULL`, non-empty `exam_name`), filling PYQ shortfalls with editorial questions.
   - Targets `70 hard + 30 easy` using real reviewed difficulty without inventing classifications.
3. **Manual Custom 3-Section Mode**:
   - Requires 3 distinct subject sections within the course whose counts sum to 100.
   - Validates subject/topic/subtopic hierarchy, per-section PYQ caps, and exact hard/easy targets before saving or publishing.
4. **Lifecycle V2 Freeze & Publication**:
   - Future unstarted schedules remain editable before `starts_at` (`18:00 Asia/Dhaka`) with version history archived in `exam_paper_versions`.
   - `jh_publish_advanced_exam_draft` acquires row-level locks on the schedule, paper, questions, evidence, and routine scope, re-validates via `jh_validate_advanced_exam_draft`, and authorizes publication via `jh.advanced_publish_authorized`.
   - `pg_cron` job `jobhub-live-exam-worker-v2` runs every minute (`* * * * *`) alongside the best-effort worker sweep in `releaseDueResults()` to freeze papers at `starts_at`, auto-submit expired attempts, and release embargoed results at `result_release_at` (`22:30 Asia/Dhaka`).
