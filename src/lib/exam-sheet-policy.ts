/**
 * Whether a submitted attempt may show the student the answer sheet.
 *
 * The answer sheet itself (which option was ticked) is safe the moment the paper
 * is submitted — it is the student's own work. What needs care is the ANSWER KEY
 * (correct option + explanation), which the database withholds while classmates
 * are still sitting the same paper (see `jh_get_attempt_review`).
 *
 * The only remaining product decision is whether the sheet exists at all; the
 * admin owns that through `system_settings.result_policy`.
 */
export function canShowAnswerSheet(settings: Record<string, unknown>): boolean {
  const policy = (settings.result_policy ?? {}) as { answer_sheet_on_submit?: unknown };
  return policy.answer_sheet_on_submit !== false;
}
