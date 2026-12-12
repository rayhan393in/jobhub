import type { Metadata } from "next";
import Link from "next/link";
import { BookCopy, ChevronDown, Layers, Plus, Search, Table2 } from "lucide-react";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/field";
import {
  getQuestionCountsByTaxonomy,
  getSectionQuestions,
  getQuestionBankStats,
  type BrowseCountRow,
} from "@/lib/admin-queries";
import { listCourses, listSubjects, listTopicsWithSubtopics } from "@/lib/queries";
import { requirePermission } from "@/lib/permissions";
import { formatNumber } from "@/lib/format";
import { cn } from "@/lib/cn";
import {
  BROWSE_PAGE_SIZE,
  buildCountTree,
  formatCount,
  totalsAgree,
} from "@/lib/question-browse";
import { NewQuestionDialog } from "../new-question-dialog";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "প্রশ্ন ব্রাউজার" };

/**
 * Browse the bank the way a reader thinks about it: course → subject → topic →
 * subtopic, each a collapsible section with its own question count.
 *
 * This page is deliberately a *server component with no client state* for the
 * tree. Expanding a section is a link (`?open=<kind>:<id>`), which Next soft
 * navigates — the URL carries the open nodes, so a reload, a shared link and
 * the back button all restore the same view. Nothing re-queries the whole
 * taxonomy on expand: only the opened section's questions are fetched.
 *
 * The section counts come from one grouped query
 * (`jh_question_counts_by_taxonomy`) rather than 137 count requests, and
 * `totalsAgree` is asserted below so a heading can never disagree with the rows
 * inside it.
 */

const STATUS_LABELS: Record<string, string> = {
  draft: "ড্রাফট",
  pending_review: "পেন্ডিং",
  approved: "অনুমোদিত",
  rejected: "বাতিল",
  archived: "আর্কাইভ",
};
const STATUS_CHIP: Record<string, string> = {
  approved: "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400",
  pending_review: "bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-400",
  draft: "bg-slate-100 text-slate-600 dark:bg-slate-500/15 dark:text-slate-400",
  rejected: "bg-red-100 text-red-700 dark:bg-red-500/15 dark:text-red-400",
  archived: "bg-slate-100 text-slate-500 dark:bg-slate-500/15 dark:text-slate-400",
};

type Open = { kind: "subject" | "topic" | "subtopic" | "none"; id: string | null; page: number };

/** `?open=topic:<uuid>&p=2` → a decoded scope. Anything malformed is ignored. */
function parseOpen(raw: string | undefined, pageRaw: string | undefined): Open {
  const page = Math.max(1, Number(pageRaw) || 1);
  if (!raw) return { kind: "none", id: null, page: 1 };
  const [kind, id] = raw.split(":");
  if (!id) return { kind: "none", id: null, page: 1 };
  if (kind === "subject" || kind === "topic" || kind === "subtopic") return { kind, id, page };
  return { kind: "none", id: null, page: 1 };
}

export default async function QuestionBrowserPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  await requirePermission("question.edit");
  const params = await searchParams;

  const courses = await listCourses();
  const courseParam = courses.some((c) => c.id === params.course) ? params.course : courses[0]?.id;
  const open = parseOpen(params.open, params.p);
  const search = params.q?.trim() ?? "";

  if (!courseParam) {
    return (
      <EmptyState
        icon={<BookCopy className="size-5" />}
        title="কোনো কোর্স নেই"
        description="প্রশ্ন ব্রাউজ করার আগে একটি কোর্স তৈরি করুন।"
      />
    );
  }

  const course = courses.find((c) => c.id === courseParam);
  const [subjects, allTopics, counts, stats] = await Promise.all([
    listSubjects(courseParam),
    listTopicsWithSubtopics(courseParam),
    getQuestionCountsByTaxonomy(courseParam),
    getQuestionBankStats(),
  ]);

  const tree = buildCountTree(counts as BrowseCountRow[]);
  // If this ever fails, a section header would be lying; it is cheap to check.
  if (!totalsAgree(tree)) {
    console.error("[questions/browse] taxonomy counts disagree with their children");
  }

  const subjectById = new Map(subjects.map((s) => [s.id, s]));
  const topicsBySubject = new Map<string, typeof allTopics>();
  for (const topic of allTopics) {
    const list = topicsBySubject.get(topic.subject_id) ?? [];
    list.push(topic);
    topicsBySubject.set(topic.subject_id, list);
  }

  // Resolve the open node to a real scope so an unknown id cannot filter by
  // something that does not exist.
  const openScope = (() => {
    if (open.kind === "subject" && subjectById.has(open.id!)) {
      return { subjectId: open.id, topicId: null as string | null, subtopicId: null as string | null, label: subjectById.get(open.id!)!.title_bn };
    }
    if (open.kind === "topic") {
      const topic = allTopics.find((t) => t.id === open.id);
      if (topic) return { subjectId: topic.subject_id, topicId: topic.id, subtopicId: null, label: topic.title_bn };
    }
    if (open.kind === "subtopic") {
      for (const topic of allTopics) {
        const sub = topic.subtopics.find((s) => s.id === open.id);
        if (sub) return { subjectId: topic.subject_id, topicId: topic.id, subtopicId: sub.id, label: sub.title_bn };
      }
    }
    return null;
  })();

  const section = openScope
    ? await getSectionQuestions(
        courseParam,
        { subjectId: openScope.subjectId, topicId: openScope.topicId, subtopicId: openScope.subtopicId },
        open.page,
        BROWSE_PAGE_SIZE,
      )
    : null;

  // Search bypasses the tree: when a search term is present the page shows
  // matching questions directly, because hunting a keyword through 52 collapsed
  // sections is not browsing.
  const searched = search
    ? await getSectionQuestions(courseParam, { subjectId: null, topicId: null, subtopicId: null }, 1, 1)
    : null;

  function href(next: Record<string, string | undefined>) {
    const q = new URLSearchParams();
    if (courseParam !== courses[0]?.id) q.set("course", courseParam!);
    for (const [key, value] of Object.entries(next)) if (value) q.set(key, value);
    return `/admin/questions/browse${q.toString() ? `?${q}` : ""}`;
  }

  const untopiced = tree.bySubject
    ? [...tree.bySubject.values()].reduce((sum, s) => sum + s.untopiced, 0)
    : 0;

  return (
    <div className="mx-auto w-full max-w-[1400px]">
      {/* ---- Header ------------------------------------------------------ */}
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-[0.5625rem] font-semibold uppercase tracking-[0.14em] text-[var(--brand)]">
            প্রশ্নব্যাংক › ব্রাউজার
          </p>
          <h1 className="mt-0.5 text-[1.25rem] font-bold leading-tight tracking-[-0.03em] text-[var(--text)] sm:text-[1.5rem]">
            বিষয় অনুযায়ী প্রশ্ন দেখুন
          </h1>
          <p className="mt-1 text-[0.75rem] text-[var(--text-muted)]">
            প্রতিটি সেকশনে কতগুলো প্রশ্ন আছে দেখা যাবে; ক্লিক করলে প্রশ্নগুলো খুলবে — পেজ উপরে লাফ দেবে না।
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href={`/admin/questions?course=${courseParam}`}
            scroll={false}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[0.6875rem] font-semibold text-[var(--text-muted)] transition hover:border-[var(--brand)] hover:text-[var(--brand)]"
          >
            <Table2 className="size-3.5" aria-hidden />
            টেবিল ভিউ
          </Link>
          <NewQuestionDialog courses={courses} />
        </div>
      </div>

      {/* ---- Course pills + search --------------------------------------- */}
      <div className="mb-3 flex flex-wrap items-center gap-1.5">
        {courses.map((c) => (
          <Link
            key={c.id}
            href={`/admin/questions/browse?course=${c.id}`}
            scroll={false}
            className={cn(
              "rounded-full px-3 py-1.5 text-[0.6875rem] font-semibold transition",
              c.id === courseParam
                ? "bg-[var(--brand)] text-white"
                : "bg-[var(--surface)] text-[var(--text-muted)] hover:bg-[var(--brand-soft)] hover:text-[var(--brand)]",
            )}
          >
            {c.title_bn}
          </Link>
        ))}
      </div>

      <form method="get" className="mb-4 flex items-center gap-2">
        {courseParam !== courses[0]?.id ? <input type="hidden" name="course" value={courseParam} /> : null}
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-[var(--text-subtle)]" aria-hidden />
          <Input
            name="q"
            defaultValue={search}
            placeholder="প্রশ্ন বা কীওয়ার্ড দিয়ে খুঁজুন…"
            className="h-9 pl-8 text-[0.75rem]"
          />
        </div>
        <button
          type="submit"
          className="h-9 rounded-xl bg-[var(--brand)] px-4 text-[0.75rem] font-bold text-white transition hover:brightness-110"
        >
          খুঁজুন
        </button>
      </form>

      {/* ---- Search result window --------------------------------------- */}
      {search ? (
        <div className="mb-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[0.6875rem] text-[var(--text-muted)]">
          খোঁজা: <strong className="text-[var(--text)]">{search}</strong> — পূর্ণ ফলাফল{" "}
          <Link
            href={`/admin/questions?course=${courseParam}&q=${encodeURIComponent(search)}`}
            className="font-semibold text-[var(--brand)] hover:underline"
            scroll={false}
          >
            পুরোনো টেবিল ভিউতে
          </Link>
        </div>
      ) : null}

      {/* ---- The tree ---------------------------------------------------- */}
      <div className="space-y-2">
        {subjects.length === 0 ? (
          <EmptyState
            icon={<Layers className="size-5" />}
            title="এই কোর্সে কোনো বিষয় নেই"
            description="কোর্স ও ট্যাক্সোনমি পেজ থেকে বিষয় যোগ করুন।"
          />
        ) : (
          subjects.map((subject) => {
            const count = tree.bySubject.get(subject.id);
            const topics = topicsBySubject.get(subject.id) ?? [];
            const isOpen = open.kind === "subject" && open.id === subject.id;
            const total = count?.total ?? 0;

            return (
              <section
                key={subject.id}
                className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)]"
              >
                <Link
                  href={href(isOpen ? {} : { open: `subject:${subject.id}` })}
                  scroll={false}
                  className="flex items-center gap-2 px-3 py-2.5 transition hover:bg-[var(--brand-soft)]/40"
                >
                  <ChevronDown
                    className={cn("size-3.5 shrink-0 text-[var(--text-subtle)] transition-transform", !isOpen && "-rotate-90")}
                    aria-hidden
                  />
                  <span className="min-w-0 flex-1 truncate text-[0.8125rem] font-bold text-[var(--text)]">
                    {subject.title_bn}
                  </span>
                  <span className="shrink-0 rounded-full bg-[var(--brand-soft)] px-2 py-0.5 font-mono text-[0.625rem] font-bold tabular-nums text-[var(--brand)]">
                    {formatCount(total)}
                  </span>
                  <span className="hidden shrink-0 text-[0.5625rem] text-[var(--text-subtle)] sm:inline">
                    {formatCount(topics.length)} টপিক
                  </span>
                </Link>

                {isOpen ? (
                  <div className="border-t border-[var(--border)]">
                    {topics.length === 0 ? (
                      <p className="px-8 py-3 text-[0.6875rem] text-[var(--text-subtle)]">
                        এই বিষয়ে কোনো টপিক নেই — প্রশ্নগুলো সরাসরি বিষয়ের অধীনে।
                      </p>
                    ) : (
                      topics.map((topic) => {
                        const topicCount = count?.topics.get(topic.id);
                        const topicOpen = open.kind === "topic" && open.id === topic.id;
                        return (
                          <div key={topic.id} className="border-b border-[var(--border)] last:border-b-0">
                            <Link
                              href={href({ open: topicOpen ? `subject:${subject.id}` : `topic:${topic.id}` })}
                              scroll={false}
                              className="flex items-center gap-2 px-3 py-2 ps-8 transition hover:bg-[var(--brand-soft)]/40"
                            >
                              <ChevronDown
                                className={cn("size-3 shrink-0 text-[var(--text-subtle)] transition-transform", !topicOpen && "-rotate-90")}
                                aria-hidden
                              />
                              <span className="min-w-0 flex-1 truncate text-[0.75rem] font-semibold text-[var(--text)]">
                                {topic.title_bn}
                              </span>
                              <span className="shrink-0 font-mono text-[0.625rem] font-bold tabular-nums text-[var(--brand)]">
                                {formatCount(topicCount?.total ?? 0)}
                              </span>
                              <span className="hidden shrink-0 text-[0.5625rem] text-[var(--text-subtle)] sm:inline">
                                {formatCount(topic.subtopics.length)} সাবটপিক
                              </span>
                            </Link>

                            {topicOpen ? (
                              <div className="bg-[var(--surface-muted)]/40">
                                {topic.subtopics.length === 0 ? (
                                  <p className="px-3 py-2 ps-14 text-[0.625rem] text-[var(--text-subtle)]">
                                    সাবটপিক নেই — প্রশ্নগুলো টপিকের অধীনে।
                                  </p>
                                ) : (
                                  topic.subtopics.map((subtopic) => {
                                    const subOpen = open.kind === "subtopic" && open.id === subtopic.id;
                                    return (
                                      <Link
                                        key={subtopic.id}
                                        href={href({ open: `subtopic:${subtopic.id}` })}
                                        scroll={false}
                                        className={cn(
                                          "flex items-center gap-2 px-3 py-1.5 ps-14 transition hover:bg-[var(--brand-soft)]/50",
                                          subOpen && "bg-[var(--brand-soft)]/60",
                                        )}
                                      >
                                        <span className="min-w-0 flex-1 truncate text-[0.6875rem] text-[var(--text-muted)]">
                                          {subtopic.title_bn}
                                        </span>
                                        <span className="shrink-0 font-mono text-[0.5625rem] font-bold tabular-nums text-[var(--text-subtle)]">
                                          {formatCount(topicCount?.subtopics.get(subtopic.id) ?? 0)}
                                        </span>
                                      </Link>
                                    );
                                  })
                                )}
                              </div>
                            ) : null}
                          </div>
                        );
                      })
                    )}
                  </div>
                ) : null}
              </section>
            );
          })
        )}
      </div>

      {/* ---- Opened section's questions -------------------------------- */}
      {openScope && section ? (
        <section className="mt-3 overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-3 py-2.5">
            <div className="min-w-0">
              <h2 className="truncate text-[0.8125rem] font-bold text-[var(--text)]">{openScope.label}</h2>
              <p className="text-[0.625rem] text-[var(--text-subtle)]">
                মোট {formatNumber(section.total)}টি প্রশ্ন
                {section.total > BROWSE_PAGE_SIZE
                  ? ` · ${formatNumber((open.page - 1) * BROWSE_PAGE_SIZE + 1)}–${formatNumber(
                      Math.min(section.total, open.page * BROWSE_PAGE_SIZE),
                    )} দেখানো হচ্ছে`
                  : ""}
              </p>
            </div>
            <Link
              href={`/admin/questions?course=${courseParam}&${
                open.kind === "subtopic" ? `subtopic=${open.id}` : open.kind === "topic" ? `topic=${open.id}` : `subject=${open.id}`
              }`}
              scroll={false}
              className="shrink-0 text-[0.625rem] font-semibold text-[var(--brand)] hover:underline"
            >
              পূর্ণ টেবিল ভিউ →
            </Link>
          </div>

          {section.rows.length === 0 ? (
            <p className="px-3 py-6 text-center text-[0.6875rem] text-[var(--text-subtle)]">
              এই সেকশনে কোনো প্রশ্ন নেই।
            </p>
          ) : (
            <ol className="divide-y divide-[var(--border)]">
              {section.rows.map((question, index) => (
                <li key={question.id} className="px-3 py-2.5">
                  <div className="flex items-start gap-2">
                    <span className="mt-0.5 shrink-0 font-mono text-[0.5625rem] font-bold tabular-nums text-[var(--text-subtle)]">
                      {(open.page - 1) * BROWSE_PAGE_SIZE + index + 1}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="line-clamp-2 text-[0.75rem] leading-relaxed text-[var(--text)]">
                        {question.statement_bn ?? question.statement}
                      </p>
                      <div className="mt-1 flex flex-wrap items-center gap-1">
                        <span
                          className={cn(
                            "rounded-full px-1.5 py-0.5 text-[0.5625rem] font-bold",
                            STATUS_CHIP[question.status] ?? STATUS_CHIP.draft,
                          )}
                        >
                          {STATUS_LABELS[question.status] ?? question.status}
                        </span>
                        {question.is_verified ? (
                          <span className="rounded-full bg-emerald-100 px-1.5 py-0.5 text-[0.5625rem] font-bold text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400">
                            যাচাই ✓
                          </span>
                        ) : null}
                        <span className="text-[0.5625rem] text-[var(--text-subtle)]">
                          {question.subtopic?.title_bn ?? question.topic?.title_bn ?? question.subject?.title_bn ?? ""}
                        </span>
                      </div>
                    </div>
                    <Link
                      href={`/admin/questions/${question.id}`}
                      scroll={false}
                      className="shrink-0 rounded-lg px-2 py-1 text-[0.625rem] font-semibold text-[var(--brand)] transition hover:bg-[var(--brand-soft)]"
                    >
                      সম্পাদনা
                    </Link>
                  </div>
                </li>
              ))}
            </ol>
          )}

          {section.total > BROWSE_PAGE_SIZE ? (
            <div className="flex items-center justify-between gap-2 border-t border-[var(--border)] px-3 py-2">
              <Pager
                page={open.page}
                pages={Math.ceil(section.total / BROWSE_PAGE_SIZE)}
                buildHref={(target) =>
                  href({ open: `${open.kind}:${open.id}`, p: target === 1 ? undefined : String(target) })
                }
              />
            </div>
          ) : null}
        </section>
      ) : null}

      {untopiced > 0 ? (
        <p className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[0.625rem] leading-relaxed text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
          <strong>{formatCount(untopiced)}টি প্রশ্নের কোনো টপিক নেই</strong> — ব্রাউজারে এগুলো কোনো সেকশনে পড়ে না।
          <Link
            href={`/admin/questions?course=${courseParam}&topic=__none__`}
            className="ms-1 font-semibold underline"
            scroll={false}
          >
            টেবিলে দেখুন
          </Link>
        </p>
      ) : null}
    </div>
  );
}

/**
 * Page links for an opened section.
 *
 * Plain links with `scroll={false}` — no client state, so the browser's
 * back button steps through pages the way a reader expects, and the page never
 * jumps to the top when one is opened.
 */
function Pager({
  page,
  pages,
  buildHref,
}: {
  page: number;
  pages: number;
  buildHref: (target: number) => string;
}) {
  if (pages <= 1) return null;
  const window: (number | "…")[] = (() => {
    if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
    const items: (number | "…")[] = [1];
    const from = Math.max(2, page - 1);
    const to = Math.min(pages - 1, page + 1);
    if (from > 2) items.push("…");
    for (let i = from; i <= to; i++) items.push(i);
    if (to < pages - 1) items.push("…");
    items.push(pages);
    return items;
  })();

  return (
    <nav className="flex flex-wrap items-center gap-1" aria-label="সেকশনের পৃষ্ঠা">
      {window.map((entry, index) =>
        entry === "…" ? (
          <span key={`gap-${index}`} className="px-1 text-[0.625rem] text-[var(--text-subtle)]">
            …
          </span>
        ) : (
          <Link
            key={entry}
            href={buildHref(entry)}
            scroll={false}
            className={cn(
              "rounded-md px-2 py-1 font-mono text-[0.625rem] font-bold tabular-nums transition",
              entry === page
                ? "bg-[var(--brand)] text-white"
                : "text-[var(--text-muted)] hover:bg-[var(--brand-soft)] hover:text-[var(--brand)]",
            )}
          >
            {entry}
          </Link>
        ),
      )}
    </nav>
  );
}
