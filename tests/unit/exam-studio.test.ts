import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * The Exam Studio is a page, an API and a migration that must agree with each
 * other. These tests fail on the exact regressions this refactor is meant to
 * prevent:
 *
 *   - a page or nav link that does not exist (the dead-link mistake this
 *     repository already made once),
 *   - generation logic that drifts back to "approved + verified only",
 *   - a subject-count or ratio rule creeping back in as a hard validation,
 *   - the "decision queue" deadlock returning to the automation dashboard.
 */

const root = process.cwd();
const read = (relative: string) => readFileSync(path.join(root, relative), "utf8");

const PAGE = "src/app/(admin)/admin/exam-studio/page.tsx";
const STUDIO = "src/components/admin/exam-studio/exam-studio.tsx";
const ROUTE = "src/app/api/admin/exam-studio/route.ts";
const SERVICE = "src/lib/exams/dual-mode-service.ts";
const ENGINE = "src/lib/exams/dual-mode.ts";
const MIGRATION = "supabase/migrations/20270110000000_dual_mode_exam_engine.sql";
const NAV = "src/components/admin/admin-shell.tsx";

describe("exam studio wiring", () => {
  it("exists on disk and is linked in the sidebar", () => {
    expect(existsSync(path.join(root, PAGE))).toBe(true);
    expect(read(NAV)).toContain('href: "/admin/exam-studio"');
  });

  it("requires exam.publish on the server before rendering", () => {
    expect(read(PAGE)).toContain('requirePermission("exam.publish")');
  });

  it("guards both API verbs", () => {
    const source = read(ROUTE);
    expect(source).toContain('requireApiPermission("exam.publish")');
    expect(source).toContain('requireApiPermissionSameOrigin(request, "exam.publish")');
  });

  it("writes an audit entry for every build", () => {
    expect(read(ROUTE)).toContain('action: "exam_studio.build"');
  });

  it("previews and builds through the same planner", () => {
    const route = read(ROUTE);
    expect(route).toContain("planRoutinePaper");
    expect(route).toContain("planManualPaper");
    const service = read(SERVICE);
    // Both modes must funnel into the one builder.
    expect(service).toContain('rpc("jh_build_dual_mode_paper"');
  });
});

describe("constraints are best-effort, not blockers", () => {
  it("contains no subject-count validation", () => {
    for (const file of [ENGINE, SERVICE, ROUTE, STUDIO]) {
      const source = read(file);
      expect(source).not.toMatch(/subject_count\s*[<>=]/);
      expect(source).not.toMatch(/exactly\s*3\s*subjects/i);
      expect(source).not.toMatch(/কমপক্ষে\s*৩\s*বিষয়/);
    }
  });

  it("does not reject a paper because a ratio or count is short", () => {
    const engine = read(ENGINE);
    expect(engine).not.toMatch(/throw new Error\([^)]*ratio/i);
    expect(engine).not.toMatch(/throw new Error\([^)]*পুল/i);
    // The one honest failure message the SQL layer may raise:
    const migration = read(MIGRATION);
    const raises = migration.match(/raise exception[^;]*;/g) ?? [];
    for (const statement of raises) {
      expect(statement).toMatch(/প্রশ্নব্যাংক খালি|non-empty|Every section|Sections must/);
    }
  });

  it("keeps the include-pending toggle wired to the selector in both layers", () => {
    expect(read(ROUTE)).toContain("allowPending");
    expect(read(MIGRATION)).toContain("p_allow_pending");
    expect(read(STUDIO)).toContain("রিভিউ-অপেক্ষমাণ/ড্রাফট প্রশ্ন অন্তর্ভুক্ত করুন");
  });

  it("supports the fourth taxonomy level end to end", () => {
    expect(read(MIGRATION)).toMatch(/add column if not exists micro_topic_id/);
    expect(read(MIGRATION)).toContain("p_micro_topic_ids");
    expect(read(ROUTE)).toContain("microTopicIds");
    expect(read("src/components/admin/exam-studio/taxonomy-picker.tsx")).toContain("microTopics");
  });
});

describe("the decision queue is gone", () => {
  const dashboard = "src/app/(admin)/admin/exam-automation/automation-dashboard.tsx";

  it("no longer renders an approval queue or its selection state", () => {
    const source = read(dashboard);
    expect(source).not.toContain('"সিদ্ধান্ত অপেক্ষমাণ"');
    expect(source).not.toContain("সিদ্ধান্তের অপেক্ষায়");
    expect(source).not.toContain("সব বাছাই");
    expect(source).not.toContain("confirmDismiss");
  });

  it("links to the studio instead of running a blocking sync batch", () => {
    expect(read(dashboard)).toContain('href="/admin/exam-studio"');
  });

  it("keeps the rules and history tabs, which are not decision gates", () => {
    const source = read(dashboard);
    expect(source).toContain("জেনারেশন নিয়ম");
    expect(source).toContain("সিঙ্ক ইতিহাস");
  });
});

describe("the legacy daily route falls back instead of failing", () => {
  const route = "src/app/api/admin/daily-exam/route.ts";

  it("routes a short plan through the soft builder", () => {
    const source = read(route);
    expect(source).toContain("useFallbackBuilder");
    expect(source).toContain('buildPaper(supabase');
    expect(source).toContain("needsFallback");
  });

  it("blocks only an empty bank, not a ratio mismatch", () => {
    const source = read(route);
    expect(source).toContain("EMPTY_BANK");
    expect(source).not.toContain("VALIDATION_FAILED");
  });

  it("reports which fallbacks were used", () => {
    expect(read(route)).toContain("fallback: fallbackResult");
  });
});
