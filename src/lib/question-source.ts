/** Student-facing attribution. Never infer a past exam from unstructured notes. */
export type QuestionSource = {
  exam_name?: string | null;
  source_title?: string | null;
  source?: string | null;
};

export function formatQuestionSource(input: QuestionSource): string | null {
  const exam = input.exam_name?.trim();
  const book = input.source_title?.trim();
  const source = input.source?.trim();
  if (exam) return `উৎস: ${exam}${book && book !== exam ? ` | বই: ${book}` : ""}`;
  // JobHub's editorial attribution is an established format, not an exam claim.
  if (source && /^JobHub editorial\b/i.test(source)) return `উৎস: ${source}`;
  if (book) return `বই: ${book}`;
  return null;
}
