import { describe, expect, it } from "vitest";
import {
  DEFAULT_THRESHOLDS,
  courseHealth,
  recommend,
  type ExamStat,
  type PlanStat,
  type StudentStat,
  type TopicStat,
} from "@/lib/analytics/recommendations";

/**
 * Recommendation rules must be explainable. Each test asserts not just that a
 * rule fires, but that it fires at the stated threshold and stays silent one
 * step away from it — a rule that cannot be pinned down is a guess.
 */

const topic = (over: Partial<TopicStat> & { topic_id: string }): TopicStat => ({
  topic_id: over.topic_id,
  topic_title: over.topic_title ?? "টপিক",
  subject_title: over.subject_title ?? "বিষয়",
  answered: over.answered ?? 20,
  correct: over.correct ?? 10,
  accuracy: over.accuracy ?? 50,
  routine_days: over.routine_days ?? 3,
});

const exam = (over: Partial<ExamStat> & { schedule_id: string }): ExamStat => ({
  schedule_id: over.schedule_id,
  title_bn: over.title_bn ?? "পরীক্ষা",
  participants: over.participants ?? 10,
  submitted: over.submitted ?? 10,
  avg_score: over.avg_score ?? 60,
  avg_accuracy: over.avg_accuracy ?? 60,
  pass_rate: over.pass_rate ?? 60,
});

const plan = (over: Partial<PlanStat> & { plan_id: string }): PlanStat => ({
  plan_id: over.plan_id,
  plan_title: over.plan_title ?? "প্ল্যান",
  total_days: over.total_days ?? 30,
  recorded_days: over.recorded_days ?? 25,
  completion: over.completion ?? 80,
  adoption: over.adoption ?? 80,
  students: over.students ?? 5,
});

const student = (over: Partial<StudentStat> & { user_id: string }): StudentStat => ({
  user_id: over.user_id,
  full_name: over.full_name ?? "শিক্ষার্থী",
  submitted: over.submitted ?? 3,
  avg_score: over.avg_score ?? 60,
  avg_accuracy: over.avg_accuracy ?? 60,
  routine_completion: over.routine_completion ?? 50,
  last_attempt_at: over.last_attempt_at ?? new Date().toISOString(),
});

const base = {
  exams: [exam({ schedule_id: "e1" })],
  plans: [plan({ plan_id: "p1" })],
  students: [student({ user_id: "s1" })],
};

describe("weak topics", () => {
  it("fires below the threshold and reports the measurement", () => {
    const result = recommend({ ...base, topics: [topic({ topic_id: "t1", accuracy: 42, answered: 20, correct: 8 })] });
    const rule = result.find((entry) => entry.rule === "weak_topic");
    expect(rule).toBeTruthy();
    expect(rule!.measured).toEqual({ value: 42, unit: "%" });
    expect(rule!.threshold).toBe(DEFAULT_THRESHOLDS.weakTopicAccuracy);
    expect(rule!.evidence[0]).toEqual({ kind: "topic", id: "t1", label: "টপিক" });
  });

  it("stays silent at the threshold", () => {
    const result = recommend({
      ...base,
      topics: [topic({ topic_id: "t2", accuracy: DEFAULT_THRESHOLDS.weakTopicAccuracy })],
    });
    expect(result.some((entry) => entry.rule === "weak_topic")).toBe(false);
  });

  it("ignores a topic with too few answers to judge", () => {
    const result = recommend({
      ...base,
      topics: [topic({ topic_id: "t3", accuracy: 10, answered: DEFAULT_THRESHOLDS.minTopicAnswers - 1 })],
    });
    expect(result.some((entry) => entry.rule === "weak_topic")).toBe(false);
  });

  it("marks a very weak topic as critical", () => {
    const result = recommend({ ...base, topics: [topic({ topic_id: "t4", accuracy: 20 })] });
    expect(result.find((entry) => entry.rule === "weak_topic")!.severity).toBe("critical");
  });
});

describe("content gap", () => {
  it("fires only when a weak topic is also absent from the routine", () => {
    const both = recommend({ ...base, topics: [topic({ topic_id: "t1", accuracy: 30, routine_days: 0 })] });
    expect(both.some((entry) => entry.rule === "content_gap")).toBe(true);

    const scheduled = recommend({ ...base, topics: [topic({ topic_id: "t1", accuracy: 30, routine_days: 4 })] });
    expect(scheduled.some((entry) => entry.rule === "content_gap")).toBe(false);
  });

  it("does not blame the routine for a topic nobody answered", () => {
    const result = recommend({ ...base, topics: [topic({ topic_id: "t1", accuracy: 0, answered: 2, routine_days: 0 })] });
    expect(result.some((entry) => entry.rule === "content_gap")).toBe(false);
  });
});

describe("exam rules", () => {
  it("flags an exam whose average accuracy is below the threshold", () => {
    const result = recommend({ ...base, topics: [topic({ topic_id: "t1" })], exams: [exam({ schedule_id: "e1", avg_accuracy: 35 })] });
    const rule = result.find((entry) => entry.rule === "low_exam_accuracy");
    expect(rule).toBeTruthy();
    expect(rule!.threshold).toBe(DEFAULT_THRESHOLDS.weakExamAccuracy);
  });

  it("reports exams nobody sat", () => {
    const result = recommend({ ...base, topics: [topic({ topic_id: "t1" })], exams: [exam({ schedule_id: "e9", participants: 0, submitted: 0 })] });
    expect(result.find((entry) => entry.rule === "no_attempts")).toBeTruthy();
  });

  it("does not flag an unattempted exam twice", () => {
    const result = recommend({
      ...base,
      topics: [topic({ topic_id: "t1" })],
      exams: [exam({ schedule_id: "e9", participants: 0, submitted: 0, avg_accuracy: null })],
    });
    expect(result.filter((entry) => entry.rule === "low_exam_accuracy")).toHaveLength(0);
  });
});

describe("routine rules", () => {
  it("flags a plan whose adoption is below the threshold", () => {
    const result = recommend({
      ...base,
      topics: [topic({ topic_id: "t1" })],
      plans: [plan({ plan_id: "p1", adoption: 12 })],
    });
    const rule = result.find((entry) => entry.rule === "low_adoption");
    expect(rule!.measured).toEqual({ value: 12, unit: "%" });
    expect(rule!.threshold).toBe(DEFAULT_THRESHOLDS.lowAdoption);
  });
});

describe("students", () => {
  it("flags students whose last attempt is older than 14 days", () => {
    const old = new Date(Date.now() - 20 * 24 * 60 * 60 * 1000).toISOString();
    const result = recommend({
      ...base,
      topics: [topic({ topic_id: "t1" })],
      students: [student({ user_id: "s1", last_attempt_at: old })],
    });
    expect(result.find((entry) => entry.rule === "disengaging_student")).toBeTruthy();
  });

  it("does not flag a student who sat an exam yesterday", () => {
    const fresh = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const result = recommend({
      ...base,
      topics: [topic({ topic_id: "t1" })],
      students: [student({ user_id: "s1", last_attempt_at: fresh })],
    });
    expect(result.some((entry) => entry.rule === "disengaging_student")).toBe(false);
  });
});

describe("the honest empty state", () => {
  it("says there is not enough data instead of inventing advice", () => {
    const result = recommend({ exams: [], plans: [], students: [], topics: [] });
    expect(result).toHaveLength(1);
    expect(result[0].rule).toBe("insufficient_data");
  });

  it("orders critical before warning before info", () => {
    const result = recommend({
      topics: [
        topic({ topic_id: "t1", accuracy: 55, routine_days: 3 }),
        topic({ topic_id: "t2", accuracy: 20, routine_days: 0 }),
      ],
      exams: [exam({ schedule_id: "e1", avg_accuracy: 30 })],
      plans: [plan({ plan_id: "p1", adoption: 10 })],
      students: [student({ user_id: "s1" })],
    });
    const severities = result.map((entry) => entry.severity);
    const rank = { critical: 0, warning: 1, info: 2, positive: 3 };
    for (let index = 1; index < severities.length; index += 1) {
      expect(rank[severities[index]]).toBeGreaterThanOrEqual(rank[severities[index - 1]]);
    }
  });
});

describe("course health", () => {
  it("is null when nothing can be measured", () => {
    const health = courseHealth({ topics: [], exams: [], plans: [] });
    expect(health.score).toBeNull();
  });

  it("weights only the components that exist", () => {
    const health = courseHealth({
      topics: [topic({ topic_id: "t1", answered: 100, correct: 80, accuracy: 80 })],
      exams: [],
      plans: [],
    });
    // Only accuracy is measurable, so the score is exactly that accuracy.
    expect(health.score).toBe(80);
    expect(health.components.find((entry) => entry.label === "পরীক্ষায় অংশগ্রহণ")!.value).toBeNull();
  });

  it("computes the stated weighted mix when all three exist", () => {
    const health = courseHealth({
      topics: [topic({ topic_id: "t1", answered: 100, correct: 50, accuracy: 50 })],
      exams: [exam({ schedule_id: "e1", participants: 5 })],
      plans: [plan({ plan_id: "p1", adoption: 100 })],
    });
    // 50*0.45 + 100*0.25 + 100*0.30 = 22.5 + 25 + 30 = 77.5
    expect(health.score).toBe(77.5);
  });
});
