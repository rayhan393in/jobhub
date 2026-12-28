import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentUser, displayName, isStaff } from "@/lib/auth";
import { FirstAdminBanner } from "@/components/dashboard/first-admin-banner";
import { HeroSection } from "@/components/dashboard/hero-section";
import { ResumeBanner, LiveExamsBanner, type ResumeAttempt } from "@/components/dashboard/exam-banners";
import { StatsGrid } from "@/components/dashboard/stats-grid";
import { RecentResultsCard } from "@/components/dashboard/activity-cards";
import { TodayRoutineSection } from "@/components/dashboard/today-routine-section";
import { TodayRoutineProgressProvider } from "@/components/dashboard/today-routine-progress";
import { DashboardAnnouncementCard } from "@/components/dashboard/dashboard-announcement";
import { WeakTopicsCard, UpcomingExamsCard } from "@/components/dashboard/insight-cards";
import { CourseContextBar, QuickActions } from "@/components/dashboard/course-context";
import { AiCoachCard, MasteryCard, StudyCalendarCard } from "@/components/dashboard/v7-cards";
import { ExamCountdownCard } from "@/components/dashboard/exam-countdown-card";
import { WeeklyTrendCard } from "@/components/dashboard/weekly-trend";
import {
  ensureDefaultEnrollment, getDashboardAnnouncement, getStudentAnalytics, isFirstAdminSeatOpen, listCourses,
  listMyActivityDays, listMyAssignedRoutineProgress, listMyEnrollments, listMyMonthlyTrend, listMyResults,
  listPublishedSchedules, listRoutines, listStudyPlanAssignmentsForDay, getOpenAttempts,
} from "@/lib/queries";
import { dhakaDateKey } from "@/lib/format";
import { normalizeTodayRoutineTasks, routineUnitKey, type TodayRoutineTask } from "@/lib/today-routine";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "ড্যাশবোর্ড" };

/**
 * Student dashboard — a thin orchestrator. All data is fetched here in one
 * parallel batch and handed to presentational section components in
 * `@/components/dashboard/*`; no section fetches on its own.
 */
export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const params = await searchParams;

  const today = dhakaDateKey();
  const defaultCourseId = user.profile?.target_course_id ?? null;
  // Course context (Phase 2): ?course=all → combined view, ?course=<id> →
  // that course, otherwise the persisted default course. The default course
  // in the profile keeps the context across logins without extra state.
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const courseParam = params.course;
  const targetCourseId =
    courseParam === "all" ? null
    : courseParam && UUID.test(courseParam) ? courseParam
    : defaultCourseId;
  let enrollments = await listMyEnrollments(user.id);
  // Existing-student migration: profile has a course but no enrollment row.
  if (enrollments.length === 0 && defaultCourseId) {
    await ensureDefaultEnrollment(user.id, defaultCourseId);
    enrollments = await listMyEnrollments(user.id);
  }
  const routineCourseIds = targetCourseId
    ? [targetCourseId]
    : [...new Set(enrollments.filter((row) => row.status === "active").map((row) => row.course_id))];

  const [
    courseList,
    analytics,
    results,
    schedules,
    routines,
    openAttempts,
    adminSeatOpen,
    activityDays,
    assignments,
    routineProgress,
    monthlyTrend,
    announcement,
  ] = await Promise.all([
    listCourses(),
    // One selected course, or the explicit all-enrolled-courses view.
    getStudentAnalytics(targetCourseId),
    listMyResults(user.id, 5, targetCourseId),
    listPublishedSchedules({ userId: user.id, limit: 20, from: new Date().toISOString(), courseId: targetCourseId ?? undefined }),
    listRoutines({ fromDate: today, toDate: today, courseIds: routineCourseIds, limit: 1000 }),
    getOpenAttempts(user.id),
    isStaff(user.role) ? Promise.resolve(false) : isFirstAdminSeatOpen(),
    listMyActivityDays(user.id),
    listStudyPlanAssignmentsForDay(routineCourseIds, today),
    listMyAssignedRoutineProgress(user.id, today, routineCourseIds),
    listMyMonthlyTrend(user.id, targetCourseId, today),
    getDashboardAnnouncement(),
  ]);

  const names = displayName(user);
  const courseById = new Map(courseList.map((c) => [c.id, c]));
  const routineById = new Map(routines.map((routine) => [routine.id, routine]));
  const routineSourceAvailable = assignments !== null;
  const routineProgressAvailable = routineProgress !== null;
  const statusByUnit = new Map<string, string>();
  for (const row of routineProgress ?? []) {
    if (!row.subject_id || !row.topic_id) continue;
    const key = routineUnitKey({
      courseId: row.course_id,
      date: today,
      topicId: row.topic_id,
      subtopicId: row.subtopic_id,
    });
    if (row.status === "done" || !statusByUnit.has(key)) statusByUnit.set(key, row.status);
  }
  const todayRoutineTasks: TodayRoutineTask[] = normalizeTodayRoutineTasks(
    (assignments ?? []).flatMap((assignment) => {
      const routine = assignment.routine_id ? routineById.get(assignment.routine_id) : null;
      if (
        !routine ||
        routine.course_id !== assignment.course_id ||
        routine.routine_date !== today ||
        routine.status !== "published"
      ) return [];
      const course = courseById.get(assignment.course_id);
      const unitKey = routineUnitKey({
        courseId: assignment.course_id,
        date: assignment.first_study_date,
        topicId: assignment.topic_id,
        subtopicId: assignment.subtopic_id,
      });
      return [{
        key: unitKey,
        assignmentId: assignment.id,
        courseId: assignment.course_id,
        courseSlug: course?.slug ?? null,
        courseTitleBn: course?.title_bn ?? "",
        courseOrder: course?.sort_order ?? Number.MAX_SAFE_INTEGER,
        date: assignment.first_study_date,
        routineId: routine.id,
        routineTitleBn: routine.title_bn,
        slotLabel: routine.slot_label ?? null,
        taskKind: routine.task_kind ?? "study",
        subjectId: assignment.subject_id,
        subjectTitleBn: assignment.subject_title_bn ?? "",
        subjectOrder: assignment.subject_sort_order,
        topicId: assignment.topic_id,
        topicTitleBn: assignment.topic_title_bn ?? "",
        topicOrder: assignment.topic_sort_order,
        subtopicId: assignment.subtopic_id,
        subtopicTitleBn: assignment.subtopic_title_bn,
        subtopicOrder: assignment.subtopic_sort_order,
        minutes: assignment.minutes,
        objectiveBn: assignment.objective_bn,
        status: !routineProgressAvailable
          ? "unknown" as const
          : statusByUnit.get(unitKey) === "done" ? "done" as const : "pending" as const,
      }];
    }),
  );

  const activeEnrolledCourses = enrollments
    .filter((e) => e.status === "active")
    .map((e) => courseById.get(e.course_id))
    .filter((c): c is NonNullable<typeof c> => Boolean(c));

  const now = Date.now();
  const liveExams = schedules.filter(
    (s) => new Date(s.starts_at).getTime() <= now && new Date(s.ends_at).getTime() > now,
  );
  const upcomingExams = schedules.filter((s) => new Date(s.starts_at).getTime() > now).slice(0, 3);
  const liveExam = liveExams[0] ?? null;
  const todayExam =
    liveExam ??
    schedules.find(
      (s) => dhakaDateKey(new Date(s.starts_at)) === today && new Date(s.ends_at).getTime() > now,
    ) ??
    null;

  const summary = analytics?.summary;
  const hasData = Boolean(summary && summary.attempts > 0);
  // A topic only counts as "weak" with at least 3 attempted questions —
  // one wrong answer out of one question is noise, not a diagnosis. Topics
  // already arrive sorted by accuracy ascending from the RPC.
  const WEAK_TOPIC_MIN_ATTEMPTS = 3;
  const weakTopics = (analytics?.topics ?? [])
    .filter((t) => t.attempted >= WEAK_TOPIC_MIN_ATTEMPTS && t.accuracy < 80)
    .slice(0, 3);
  // How many more answers until the suggestion engine has enough signal.
  const almostThere = (analytics?.topics ?? []).some(
    (t) => t.attempted >= 1 && t.attempted < WEAK_TOPIC_MIN_ATTEMPTS,
  );
  const subjects = analytics?.subjects ?? [];
  const weekly = analytics?.weekly ?? [];
  const enrolledTitles = activeEnrolledCourses.map((c) => c.title_bn);
  // Key the provider by the complete fetched snapshot: a server refresh after
  // a successful write, or a course/date/assignment change, must rehydrate it
  // without a setState-in-effect loop in the client provider.
  const routineProviderKey = JSON.stringify([
    today,
    routineCourseIds,
    routineSourceAvailable,
    routineProgressAvailable,
    todayRoutineTasks,
  ]);

  return (
    <div className="w-full">
      {adminSeatOpen ? <FirstAdminBanner /> : null}

      <TodayRoutineProgressProvider
        key={routineProviderKey}
        initialTasks={todayRoutineTasks}
        sourceAvailable={routineSourceAvailable}
        progressAvailable={routineProgressAvailable}
      >
        <HeroSection
          nameBn={names.bn}
          liveExam={liveExam}
          todayExam={todayExam}
          enrolledTitles={enrolledTitles}
        />

        <CourseContextBar
          enrolledCourses={activeEnrolledCourses}
          selectedId={targetCourseId}
          defaultId={defaultCourseId}
        />

        <TodayRoutineSection today={today} />

        {announcement ? <DashboardAnnouncementCard announcement={announcement} /> : null}
        <ResumeBanner attempts={openAttempts as unknown as ResumeAttempt[]} courseById={courseById} now={now} />
        <LiveExamsBanner exams={liveExams} />
        <StatsGrid summary={summary} />
      </TodayRoutineProgressProvider>

      <div className="mt-5 grid gap-4 lg:grid-cols-[1.4fr_1fr]">
        <WeeklyTrendCard weekly={weekly} monthly={monthlyTrend} />
        <MasteryCard subjects={subjects} />
      </div>

      {/* Row B — দুর্বল টপিক · আসন্ন পরীক্ষা · সর্বশেষ ফলাফল · AI কোচ */}
      <div className="mt-4 grid gap-4 lg:grid-cols-2 2xl:grid-cols-4">
        <WeakTopicsCard weakTopics={weakTopics} almostThere={almostThere} hasData={hasData} />
        <UpcomingExamsCard exams={upcomingExams} />
        <RecentResultsCard results={results} courseById={courseById} />
        <div id="ai-coach" className="scroll-mt-20">
          <AiCoachCard weakTopics={weakTopics} summary={summary} todayRoutineCount={todayRoutineTasks.length} />
        </div>
      </div>

      {/* Row C — ক্যালেন্ডার · পরবর্তী পরীক্ষা কাউন্টডাউন · কুইক অ্যাকশন (mockup bottom) */}
      <div className="mt-4 grid gap-4 lg:grid-cols-2 2xl:grid-cols-[1.3fr_1fr_1fr]">
        <div id="calendar" className="scroll-mt-20">
          <StudyCalendarCard activity={activityDays} today={today} />
        </div>
        {upcomingExams[0] ? (
          <ExamCountdownCard
            title={upcomingExams[0].title_bn ?? upcomingExams[0].title_en ?? "লাইভ পরীক্ষা"}
            courseTitle={courseById.get(upcomingExams[0].course_id)?.title_bn ?? null}
            startsAt={upcomingExams[0].starts_at}
            href={`/exams/${upcomingExams[0].id}`}
          />
        ) : null}
        <QuickActions compact />
      </div>
    </div>
  );
}
