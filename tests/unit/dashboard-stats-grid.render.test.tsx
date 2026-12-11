import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { StatsGrid } from "@/components/dashboard/stats-grid";
import { TodayRoutineProgressProvider } from "@/components/dashboard/today-routine-progress";
import { routineUnitKey, type TodayRoutineTask } from "@/lib/today-routine";
import type { StudentAnalytics } from "@/lib/types";

function task(status: TodayRoutineTask["status"], index: number): TodayRoutineTask {
  const base: TodayRoutineTask = {
    key: "",
    assignmentId: `assignment-${index}`,
    courseId: "course-a",
    courseSlug: "bcs",
    courseTitleBn: "বিসিএস",
    courseOrder: 0,
    date: "2026-11-26",
    routineId: "routine-a",
    routineTitleBn: "আজকের রুটিন",
    slotLabel: null,
    taskKind: "study",
    subjectId: "subject-a",
    subjectTitleBn: "বাংলাদেশ বিষয়াবলি",
    subjectOrder: 0,
    topicId: `topic-${index}`,
    topicTitleBn: `টপিক ${index}`,
    topicOrder: index,
    subtopicId: `subtopic-${index}`,
    subtopicTitleBn: `সাবটপিক ${index}`,
    subtopicOrder: index,
    minutes: 30,
    objectiveBn: null,
    status,
  };
  return { ...base, key: routineUnitKey(base) };
}

const resultSummary: StudentAnalytics["summary"] = {
  attempts: 8,
  released: 5,
  avg_score: 61.25,
  avg_accuracy: 72.5,
  correct: 145,
  wrong: 54,
  unanswered: 9,
  best_score: 88,
};

function render(
  tasks: TodayRoutineTask[],
  options: { sourceAvailable?: boolean; progressAvailable?: boolean; summary?: StudentAnalytics["summary"] } = {},
) {
  const analyticsSummary = Object.hasOwn(options, "summary") ? options.summary : resultSummary;
  return renderToStaticMarkup(
    <TodayRoutineProgressProvider
      initialTasks={tasks}
      sourceAvailable={options.sourceAvailable ?? true}
      progressAvailable={options.progressAvailable ?? true}
    >
      <StatsGrid summary={analyticsSummary} />
    </TodayRoutineProgressProvider>,
  );
}

describe("dashboard metric cards", () => {
  it("shares the exact assigned-unit count and rounded completion with the routine provider", () => {
    const html = render([task("done", 1), task("pending", 2), task("pending", 3)]);

    expect(html).toContain("১ / ৩");
    expect(html).toContain("৩৩% · আজকের নির্ধারিত ইউনিট থেকে");
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-valuemax="3"');
    expect(html).toContain('aria-valuenow="1"');
    expect(html).toContain("মোট পরীক্ষা");
    expect(html).toContain("সঠিক উত্তর");
    expect(html).toContain("ভুল উত্তর");
  });

  it("does not show an invented routine percentage when saved progress is unavailable", () => {
    const html = render([task("unknown", 1)], { progressAvailable: false });

    expect(html).toContain("— / ১");
    expect(html).toContain("সম্পন্নতার তথ্য অনুপলব্ধ");
    expect(html).not.toContain('role="progressbar"');
    expect(html).not.toContain("০%");
  });

  it("distinguishes a known empty routine from unavailable analytics", () => {
    const html = render([], { summary: undefined });

    expect(html).toContain("রুটিন নির্ধারিত হয়নি");
    expect(html).toContain("পরীক্ষার তথ্য অনুপলব্ধ");
    expect(html).not.toContain('role="progressbar"');
  });
});
