/**
 * The live-exam window, in one place.
 *
 * A routine exam opens at 17:00 Asia/Dhaka and the entry window closes at
 * 21:30. Each candidate still sits for the configured duration (60 minutes
 * today) — entering early is not a penalty, because the per-student deadline is
 * `least(now + duration, ends_at)` inside `jh_enter_exam`. Results are published
 * 30 minutes after the window closes. The database owns the same numbers in
 * `jh_routine_day_timing`; this module is the browser/route mirror of it.
 */
export const LIVE_EXAM_OPENS_AT = "17:00";
export const LIVE_EXAM_CLOSES_AT = "21:30";
export const LIVE_EXAM_RESULT_DELAY_MINUTES = 30;
export const LIVE_EXAM_RULE_LABEL = `${LIVE_EXAM_OPENS_AT}–${LIVE_EXAM_CLOSES_AT} Asia/Dhaka`;

/** `YYYY-MM-DD` → the window for that routine day, as ISO instants. */
export function routineDayWindow(date: string, durationMinutes = 60) {
  const startsAt = `${date}T${LIVE_EXAM_OPENS_AT}:00+06:00`;
  const endsAt = `${date}T${LIVE_EXAM_CLOSES_AT}:00+06:00`;
  const resultReleaseAt = new Date(
    new Date(endsAt).getTime() + LIVE_EXAM_RESULT_DELAY_MINUTES * 60_000,
  ).toISOString();
  return { startsAt, endsAt, resultReleaseAt, durationMinutes };
}
