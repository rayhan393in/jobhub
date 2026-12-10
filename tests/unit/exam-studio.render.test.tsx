import { describe, expect, it } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SubjectBar } from "@/components/admin/exam-studio/subject-bar";
import { MarksPanel } from "@/components/admin/exam-studio/marks-panel";
import { TaxonomyPicker } from "@/components/admin/exam-studio/taxonomy-picker";
import type { DraftSection, MicroTopic, Subject, Subtopic, Topic } from "@/components/admin/exam-studio/types";

/**
 * Render-time contracts of the manual creator's parts.
 *
 * These are the behaviours an admin can see and a screenshot regression would
 * hide: the pill bar shows *every* subject with its own counts (so 1 subject and
 * 10 subjects are equally valid), the marks progress bar is green only when the
 * total is exact, and the drill-down exposes all four taxonomy levels.
 */

const subjects: Subject[] = Array.from({ length: 10 }, (_, index) => ({
  id: `subject-${index}`,
  title_bn: `বিষয় ${index + 1}`,
  title_en: `Subject ${index + 1}`,
  sort_order: index,
}));

const sections: DraftSection[] = [
  { subjectId: "subject-0", count: 50, topicIds: [], subtopicIds: [], microTopicIds: [] },
  { subjectId: "subject-1", count: 50, topicIds: [], subtopicIds: [], microTopicIds: [] },
];

const topics: Topic[] = [
  { id: "topic-a", subject_id: "subject-0", title_bn: "টপিক ক", title_en: "Topic A", sort_order: 1 },
];
const subtopics: Subtopic[] = [
  { id: "sub-a", topic_id: "topic-a", title_bn: "সাবটপিক ক", title_en: "Sub A", sort_order: 1 },
];
const microTopics: MicroTopic[] = [
  { id: "micro-a", subtopic_id: "sub-a", title_bn: "মাইক্রো ক", title_en: "Micro A", sort_order: 1 },
];

describe("SubjectBar", () => {
  const render = (selectedIds: string[]) =>
    renderToStaticMarkup(
      React.createElement(SubjectBar, {
        subjects,
        counts: subjects.map((subject, index) => ({
          subjectId: subject.id,
          approved: 10 * (index + 1),
          pending: index,
          draft: 0,
        })),
        selectedIds,
        onToggle: () => {},
        onSelectAll: () => {},
        onClear: () => {},
      }),
    );

  it("renders one pill per subject with its own count", () => {
    const html = render(["subject-0"]);
    for (const subject of subjects) expect(html).toContain(subject.title_bn);
    expect(html).toContain("10"); // subject-0 approved count
    expect(html).toContain("100"); // subject-9 approved count
  });

  it("marks selection as a switch for assistive tech and allows many", () => {
    const html = render(["subject-0", "subject-3"]);
    const switches = html.match(/role="switch"/g) ?? [];
    expect(switches).toHaveLength(10);
    expect(html.match(/aria-checked="true"/g) ?? []).toHaveLength(2);
  });

  it("says any number from one to ten is allowed", () => {
    // The count is interpolated from the course's real subject list, so the
    // assertion is on the sentence around it rather than a hard-coded numeral.
    const html = render([]);
    expect(html).toContain("বিষয় — যত ইচ্ছা");
    expect(html).toContain("সব বাছাই");
  });
});

describe("MarksPanel", () => {
  const render = (list: DraftSection[], total: number) =>
    renderToStaticMarkup(
      React.createElement(MarksPanel, {
        sections: list,
        subjects,
        totalMarks: total,
        onTotalChange: () => {},
        onChange: () => {},
        onEvenSplit: () => {},
      }),
    );

  it("shows a valid split as a green, complete bar", () => {
    const html = render(sections, 100);
    expect(html).toContain("বরাদ্দ 100 / 100");
    expect(html).toContain("যোগফল ঠিক");
    expect(html).toContain('aria-valuenow="100"');
  });

  it("names the exact shortfall when the split does not add up", () => {
    const html = render([{ ...sections[0], count: 40 }, sections[1]], 100);
    expect(html).toContain("10 নম্বর বাকি");
    expect(html).not.toContain("যোগফল ঠিক");
  });

  it("suggests the even share per subject", () => {
    const html = render(sections, 100);
    expect(html).toContain("সমান হলে 50");
  });

  it("keeps working with a single subject that takes the whole paper", () => {
    const html = render([{ ...sections[0], count: 100 }], 100);
    expect(html).toContain("যোগফল ঠিক");
  });
});

describe("TaxonomyPicker", () => {
  const render = (section: DraftSection) =>
    renderToStaticMarkup(
      React.createElement(TaxonomyPicker, {
        section,
        subjectTitle: "বিষয় ১",
        topics,
        subtopics,
        microTopics,
        onChange: () => {},
      }),
    );

  it("labels a subject-only scope honestly", () => {
    expect(render(sections[0])).toContain("সম্পূর্ণ বিষয়");
  });

  it("counts the depth of the selection", () => {
    expect(render({ ...sections[0], topicIds: ["topic-a"] })).toContain("টপিক · 1");
    expect(render({ ...sections[0], topicIds: ["topic-a"], subtopicIds: ["sub-a"] })).toContain("সাবটপিক · 1");
    expect(
      render({ ...sections[0], topicIds: ["topic-a"], subtopicIds: ["sub-a"], microTopicIds: ["micro-a"] }),
    ).toContain("মাইক্রো-টপিক · 1");
  });

  it("opens the tree with aria-expanded so the level is discoverable", () => {
    expect(render(sections[0])).toContain('aria-expanded="false"');
  });
});
