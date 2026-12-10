/** Shared shapes for the Exam Studio client components. */

export type Course = { id: string; title_bn: string; slug: string };

export type Subject = { id: string; title_bn: string; title_en: string; sort_order: number };

export type Topic = { id: string; subject_id: string; title_bn: string; title_en: string; sort_order: number };

export type Subtopic = { id: string; topic_id: string; title_bn: string; title_en: string; sort_order: number };

export type MicroTopic = { id: string; subtopic_id: string; title_bn: string; title_en: string; sort_order: number };

export type SubjectCount = { subjectId: string; approved: number; pending: number; draft: number };

export type ContextPayload = {
  subjects: Subject[];
  topics: Topic[];
  subtopics: Subtopic[];
  microTopics: MicroTopic[];
  subjectCounts: SubjectCount[];
  course: { approved: number; pending: number; draft: number };
  totalMarks: number;
};

/**
 * A section of the manual paper.
 *
 * `count` is a question count and equals marks because every paper on this
 * platform scores one mark per question; the UI still shows it as marks so the
 * progress bar reads the way the admin thinks.
 */
export type DraftSection = {
  subjectId: string;
  count: number;
  topicIds: string[];
  subtopicIds: string[];
  microTopicIds: string[];
};

export type PlanSectionView = {
  subjectId: string;
  subjectTitle: string;
  requested: number;
  planned: number;
  fromScope: number;
  fromSubject: number;
  fromCourse: number;
  needsPending: boolean;
  backfills: boolean;
  warnings: Array<{ code: string; message: string }>;
};

export type PreviewPayload = {
  source: "routine" | "manual";
  health: "sufficient" | "fallback" | "empty";
  requestedTotal: number;
  plannedTotal: number;
  complete: boolean;
  usesPending: boolean;
  warnings: Array<{ code: string; message: string; sectionSubjectId?: string }>;
  sections: PlanSectionView[];
  marks?: { sum: number; target: number; remaining: number; valid: boolean; percent: number };
  routineDays?: number;
  date?: string;
  error?: string;
};
