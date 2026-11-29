/**
 * Row shapes returned by the analytics SQL functions.
 *
 * Kept in one place and shared by the API route, the CSV export, the page and
 * the recommendation rules, so a column added to `jh_student_performance` is a
 * type error everywhere it is consumed rather than a silently missing cell in a
 * downloaded report.
 */

export type StudentRow = {
  user_id: string;
  full_name: string;
  email: string | null;
  attempts: number;
  submitted: number;
  avg_score: number | null;
  best_score: number | null;
  worst_score: number | null;
  avg_accuracy: number | null;
  avg_duration_seconds: number | null;
  last_attempt_at: string | null;
  first_attempt_at: string | null;
  scores: number[];
  routine_completion: number;
  routine_days_done: number;
  routine_days_total: number;
};

export type TopicRow = {
  subject_id: string | null;
  subject_title: string;
  topic_id: string;
  topic_title: string;
  answered: number;
  correct: number;
  accuracy: number;
  students: number;
  routine_days: number;
  routine_minutes: number;
};

export type ExamRow = {
  schedule_id: string;
  title_bn: string;
  status: string;
  starts_at: string;
  question_count: number;
  total_marks: number;
  participants: number;
  submitted: number;
  avg_score: number | null;
  best_score: number | null;
  avg_accuracy: number | null;
  pass_rate: number | null;
  avg_duration_seconds: number | null;
  source_plan_id: string | null;
  sync_status: string | null;
};

export type PlanRow = {
  plan_id: string;
  plan_title: string;
  plan_status: string;
  start_date: string | null;
  duration_days: number;
  total_days: number;
  recorded_days: number;
  completed_days: number;
  completion: number | null;
  adoption: number | null;
  students: number;
  minutes_spent: number;
  active_students: number;
};

export type AnalyticsTotals = {
  students: number;
  attempts: number;
  answered: number;
  accuracy: number | null;
  exams: number;
  exams_attempted: number;
  plans: number;
  progress_rows: number;
};

export type AnalyticsPayload = {
  courseId: string;
  planId: string | null;
  students: StudentRow[];
  topics: TopicRow[];
  exams: ExamRow[];
  plans: PlanRow[];
  recommendations: import("./recommendations").Recommendation[];
  health: ReturnType<typeof import("./recommendations").courseHealth> | null;
  totals: AnalyticsTotals | null;
};
