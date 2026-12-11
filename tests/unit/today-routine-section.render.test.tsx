import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TodayRoutineHeroProgress, TodayRoutineProgressProvider } from "@/components/dashboard/today-routine-progress";
import { TodayRoutineSection } from "@/components/dashboard/today-routine-section";
import { routineUnitKey, type TodayRoutineTask } from "@/lib/today-routine";

function task(overrides: Partial<TodayRoutineTask> = {}): TodayRoutineTask {
  const base: TodayRoutineTask = {
    key: "",
    assignmentId: "assignment-1",
    courseId: "course-a",
    courseSlug: "bcs",
    courseTitleBn: "বিসিএস",
    courseOrder: 0,
    date: "2026-11-26",
    routineId: "routine-1",
    routineTitleBn: "দিন ১",
    slotLabel: "P1 Main · সকাল",
    taskKind: "study",
    subjectId: "subject-a",
    subjectTitleBn: "পূর্ণ বিষয়ের নাম",
    subjectOrder: 0,
    topicId: "topic-a",
    topicTitleBn: "সম্পূর্ণ টপিকের নাম",
    topicOrder: 0,
    subtopicId: "subtopic-a",
    subtopicTitleBn: "সম্পূর্ণ সাবটপিকের নাম",
    subtopicOrder: 0,
    minutes: 30,
    objectiveBn: null,
    status: "pending",
  };
  const merged = { ...base, ...overrides };
  return { ...merged, key: routineUnitKey(merged) };
}

function render(tasks: TodayRoutineTask[], availability = { sourceAvailable: true, progressAvailable: true }) {
  return renderToStaticMarkup(
    <TodayRoutineProgressProvider initialTasks={tasks} {...availability}>
      <>
        <TodayRoutineHeroProgress />
        <TodayRoutineSection today="2026-11-26" />
      </>
    </TodayRoutineProgressProvider>,
  );
}

function visibleText(html: string): string {
  return html.replace(/<!--[^>]*-->/g, "").replace(/<[^>]+>/g, "").replaceAll("&amp;", "&");
}

describe("Today's assigned routine dashboard UI", () => {
  it("uses the explicit empty-assignment message in hero and routine without a percentage", () => {
    const html = render([], { sourceAvailable: true, progressAvailable: false });
    const body = visibleText(html);
    expect(body).toContain("রুটিন নির্ধারিত হয়নি");
    expect(body).not.toContain("সংরক্ষিত অগ্রগতি লোড করা যায়নি");
    expect(html).not.toContain("role=\"progressbar\"");
    expect(body).not.toContain("0%");
  });

  it("renders a no-subtopic assignment at the topic level", () => {
    const html = render([
      task({
        topicId: "topic-only",
        topicTitleBn: "সাবটপিকবিহীন টপিক",
        subtopicId: null,
        subtopicTitleBn: null,
        subtopicOrder: null,
        status: "done",
      }),
    ]);
    expect(visibleText(html)).toContain("সাবটপিকবিহীন টপিক");
    expect(visibleText(html)).toContain("১/১ · ১০০%");
  });

  it("renders the complete subject → topic → subtopic names and partial progress", () => {
    const html = render([
      task({ status: "done" }),
      task({ assignmentId: "assignment-2", subtopicId: "subtopic-b", subtopicTitleBn: "অন্য সম্পূর্ণ সাবটপিক" }),
    ]);
    const body = visibleText(html);
    expect(body).toContain("পূর্ণ বিষয়ের নাম");
    expect(body).toContain("সম্পূর্ণ টপিকের নাম");
    expect(body).toContain("সম্পূর্ণ সাবটপিকের নাম");
    expect(body).toContain("অন্য সম্পূর্ণ সাবটপিক");
    expect(body).toContain("১ / ২ · ৫০%");
    expect(html).not.toMatch(/truncate|line-clamp/);
  });

  it("keeps the plan's P1, P2, P3/P4 badges in study order", () => {
    const html = render([
      task({ assignmentId: "p3", topicId: "topic-c", subtopicId: "st-c", slotLabel: "P3/P4 Third · evening", topicOrder: 0 }),
      task({ assignmentId: "p2", topicId: "topic-b", subtopicId: "st-b", slotLabel: "P2 Second · afternoon", topicOrder: 1 }),
      task({ assignmentId: "p1", topicId: "topic-a", subtopicId: "st-a", slotLabel: "P1 Main · morning", topicOrder: 2 }),
    ]);
    expect(html.indexOf("P1 Main · morning")).toBeLessThan(html.indexOf("P2 Second · afternoon"));
    expect(html.indexOf("P2 Second · afternoon")).toBeLessThan(html.indexOf("P3/P4 Third · evening"));
  });

  it("separates multiple courses and disables completion when saved progress could not be read", () => {
    const html = render([
      task({ status: "unknown" }),
      task({
        assignmentId: "assignment-course-b",
        courseId: "course-b",
        courseSlug: "petrobangla",
        courseTitleBn: "পেট্রোবাংলা",
        courseOrder: 1,
        subjectId: "subject-b",
        subjectTitleBn: "সাধারণ জ্ঞান",
        topicId: "topic-b",
        topicTitleBn: "বাংলাদেশ বিষয়াবলি",
        subtopicId: "subtopic-b",
        subtopicTitleBn: "সংবিধান",
        status: "unknown",
      }),
    ], { sourceAvailable: true, progressAvailable: false });
    const body = visibleText(html);
    expect(body).toContain("বিসিএস");
    expect(body).toContain("পেট্রোবাংলা");
    expect(body).toContain("সংরক্ষিত অগ্রগতি লোড করা যায়নি");
    expect(body).not.toContain("0%");
    expect(html).not.toContain("role=\"progressbar\"");
    expect(html).toContain("disabled=\"\"");
  });

  it("does not mislabel an assignment-source failure as an empty routine", () => {
    const html = render([], { sourceAvailable: false, progressAvailable: false });
    const body = visibleText(html);
    expect(body).toContain("রুটিনের তথ্য লোড করা যায়নি");
    expect(body).not.toContain("রুটিন নির্ধারিত হয়নি");
    expect(body).not.toContain("0%");
  });
});
