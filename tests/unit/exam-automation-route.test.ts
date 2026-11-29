import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * The automation module is a real page behind a real API — this test keeps it
 * that way. It fails if someone adds a sidebar link to a page that does not
 * exist (the "dead link" mistake this branch already made once), or ships the
 * page without the endpoints it calls.
 */

const root = process.cwd();
const read = (relative: string) => readFileSync(path.join(root, relative), "utf8");

const NAV = "src/components/admin/admin-shell.tsx";

/** Every module of the group must exist on disk AND be linked in the sidebar. */
const MODULES = [
  { href: "/admin/routines", page: "src/app/(admin)/admin/routines/page.tsx" },
  { href: "/admin/live-exams", page: "src/app/(admin)/admin/live-exams/page.tsx" },
  { href: "/admin/exam-automation", page: "src/app/(admin)/admin/exam-automation/page.tsx" },
  { href: "/admin/performance", page: "src/app/(admin)/admin/performance/page.tsx" },
];

describe("routine & exam management navigation", () => {
  for (const entry of MODULES) {
    it(`links and renders ${entry.href}`, () => {
      expect(existsSync(path.join(root, entry.page))).toBe(true);
      expect(read(NAV)).toContain(`href: "${entry.href}"`);
    });
  }

  it("keeps all four modules inside one group", () => {
    const source = read(NAV);
    const group = source.slice(source.indexOf('key: "routine-exam"'), source.indexOf("];", source.indexOf('key: "routine-exam"')));
    for (const href of ["/admin/routines", "/admin/live-exams", "/admin/exam-automation", "/admin/performance"]) {
      expect(group).toContain(href);
    }
  });
});

describe("exam automation API", () => {
  const route = "src/app/api/admin/exam-automation/route.ts";

  it("guards every entry point with exam.publish", () => {
    const source = read(route);
    expect(source).toContain('requireApiPermission("exam.publish")');
    // Writes additionally require a same-origin request, because the cookie
    // session alone is not CSRF protection.
    expect(source).toContain('requireApiPermissionSameOrigin(request, "exam.publish")');
  });

  it("applies changes through the transactional database function, never ad hoc", () => {
    const source = read(route);
    expect(source).toContain('rpc("jh_apply_exam_sync"');
    // A direct UPDATE of exam timings from the route would bypass the freeze
    // trigger's guarantees and the config_version bump.
    expect(source).not.toMatch(/from\("exam_schedules"\)\s*\.update/);
  });

  it("verifies a client-supplied plan id against the database", () => {
    const source = read(route);
    expect(source).toContain('from("routine_plans")');
    expect(source).toMatch(/plan\.course_id !== body\.courseId/);
  });
});

describe("exam automation page", () => {
  it("has no placeholder data — the empty payload is empty", () => {
    const source = read("src/app/(admin)/admin/exam-automation/automation-dashboard.tsx");
    const empty = source.slice(source.indexOf("const EMPTY: Payload"), source.indexOf("};", source.indexOf("const EMPTY: Payload")));
    expect(empty).not.toMatch(/\d{2,}/);
    expect(source).toContain('fetch(`/api/admin/exam-automation?courseId=');
  });
});
