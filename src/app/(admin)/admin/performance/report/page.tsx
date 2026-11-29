import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { getAdminClient } from "@/lib/supabase/admin";
import { listCourses } from "@/lib/queries";
import { requirePermission } from "@/lib/permissions";
import { courseHealth, recommend } from "@/lib/analytics/recommendations";
import type { ExamRow, PlanRow, StudentRow, TopicRow } from "@/lib/analytics/types";
import { formatDateTime, formatNumber, formatPercent } from "@/lib/format";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "পারফরম্যান্স রিপোর্ট" };

/**
 * The printable report — this is the "PDF" deliverable.
 *
 * Rendered as its own A4 print sheet (like `/routines/print`) rather than
 * generated with a PDF library: the browser's own print-to-PDF keeps Bengali
 * shaping correct, which a canvas-based PDF renderer would break. The sheet is
 * outside the admin shell, so printing produces the report and nothing else.
 *
 * Every figure comes from the same SQL functions the dashboard uses.
 */
export default async function PerformanceReportPage({
  searchParams,
}: {
  searchParams?: Promise<{ course?: string; plan?: string }>;
}) {
  await requirePermission("analytics.view");
  const params = searchParams ? await searchParams : undefined;
  const courses = await listCourses();
  const course = courses.find((entry) => entry.id === params?.course) ?? courses[0];
  const supabase = getAdminClient();

  let students: StudentRow[] = [];
  let topics: TopicRow[] = [];
  let exams: ExamRow[] = [];
  let plans: PlanRow[] = [];

  if (supabase && course) {
    const planId = params?.plan ?? null;
    const [studentRes, topicRes, examRes, planRes] = await Promise.all([
      supabase.rpc("jh_student_performance", { p_course_id: course.id, p_plan_id: planId }),
      supabase.rpc("jh_topic_performance", { p_course_id: course.id, p_plan_id: planId }),
      supabase.rpc("jh_exam_performance", { p_course_id: course.id }),
      supabase.rpc("jh_routine_progress", { p_course_id: course.id }),
    ]);
    students = (studentRes.data ?? []) as unknown as StudentRow[];
    topics = (topicRes.data ?? []) as unknown as TopicRow[];
    exams = (examRes.data ?? []) as unknown as ExamRow[];
    plans = (planRes.data ?? []) as unknown as PlanRow[];
  }

  const recommendations = recommend({ topics, exams, plans, students });
  const health = courseHealth({ topics, exams, plans });
  const totalAnswered = topics.reduce((sum, row) => sum + Number(row.answered ?? 0), 0);
  const totalCorrect = topics.reduce((sum, row) => sum + Number(row.correct ?? 0), 0);

  return (
    <div className="mx-auto max-w-[210mm] bg-white p-6 text-[#161a33] print:p-0">
      <div className="mb-3 flex items-center justify-between print:hidden">
        <Link
          href={`/admin/performance${course ? `?course=${course.id}` : ""}`}
          className="inline-flex items-center gap-1 text-[0.75rem] font-semibold text-[var(--brand)]"
        >
          <ArrowLeft className="size-3.5" aria-hidden /> ড্যাশবোর্ডে ফিরুন
        </Link>
        <p className="text-[0.6875rem] text-[var(--text-muted)]">Ctrl/⌘ + P → “Save as PDF”</p>
      </div>

      <header className="border-b-2 border-[#6d28d9] pb-2">
        <p className="text-[0.625rem] font-semibold uppercase tracking-widest text-[#6d28d9]">JobHub · পারফরম্যান্স রিপোর্ট</p>
        <h1 className="mt-1 text-[1.375rem] font-bold">{course?.title_bn ?? "কোর্স"}</h1>
        <p className="text-[0.6875rem] text-[#5b6180]">
          তৈরি: {formatDateTime(new Date().toISOString())} · সব সংখ্যা বাস্তব পরীক্ষার প্রচেষ্টা, ফলাফল ও রুটিন
          অগ্রগতি থেকে
        </p>
      </header>

      <section className="mt-3 grid grid-cols-4 gap-2">
        {[
          ["শিক্ষার্থী", formatNumber(students.length)],
          ["জমা দেওয়া পরীক্ষা", formatNumber(exams.reduce((sum, row) => sum + Number(row.submitted ?? 0), 0))],
          ["উত্তর পর্যালোচিত", formatNumber(totalAnswered)],
          ["কোর্স স্কোর", health.score === null ? "—" : formatPercent(health.score)],
        ].map(([label, value]) => (
          <div key={label} className="rounded-lg border border-[#e5e8f4] px-2 py-1.5">
            <p className="text-[0.5625rem] text-[#5b6180]">{label}</p>
            <p className="text-[1rem] font-bold">{value}</p>
          </div>
        ))}
      </section>

      <section className="mt-4 break-inside-avoid">
        <h2 className="text-[0.8125rem] font-bold">১. পরীক্ষাভিত্তিক ফলাফল</h2>
        <table className="mt-1 w-full border-collapse text-[0.625rem]">
          <thead className="bg-[#f7f8fc] text-left">
            <tr>
              <th className="border border-[#e5e8f4] px-1.5 py-1">পরীক্ষা</th>
              <th className="border border-[#e5e8f4] px-1.5 py-1">শুরু</th>
              <th className="border border-[#e5e8f4] px-1.5 py-1">অংশগ্রহণ</th>
              <th className="border border-[#e5e8f4] px-1.5 py-1">জমা</th>
              <th className="border border-[#e5e8f4] px-1.5 py-1">গড় নম্বর</th>
              <th className="border border-[#e5e8f4] px-1.5 py-1">গড় নির্ভুলতা</th>
              <th className="border border-[#e5e8f4] px-1.5 py-1">পাসের হার</th>
            </tr>
          </thead>
          <tbody>
            {exams.slice(0, 25).map((row) => (
              <tr key={row.schedule_id}>
                <td className="border border-[#e5e8f4] px-1.5 py-1">{row.title_bn}</td>
                <td className="border border-[#e5e8f4] px-1.5 py-1">{row.starts_at?.slice(0, 10) ?? "—"}</td>
                <td className="border border-[#e5e8f4] px-1.5 py-1">{formatNumber(row.participants)}</td>
                <td className="border border-[#e5e8f4] px-1.5 py-1">{formatNumber(row.submitted)}</td>
                <td className="border border-[#e5e8f4] px-1.5 py-1">{row.avg_score === null ? "—" : formatNumber(Number(row.avg_score))}</td>
                <td className="border border-[#e5e8f4] px-1.5 py-1">{row.avg_accuracy === null ? "—" : formatPercent(Number(row.avg_accuracy))}</td>
                <td className="border border-[#e5e8f4] px-1.5 py-1">{row.pass_rate === null ? "—" : formatPercent(Number(row.pass_rate))}</td>
              </tr>
            ))}
            {exams.length === 0 ? (
              <tr>
                <td colSpan={7} className="border border-[#e5e8f4] px-1.5 py-2 text-center text-[#5b6180]">
                  এই কোর্সে কোনো পরীক্ষা নেই।
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </section>

      <section className="mt-4 break-inside-avoid">
        <h2 className="text-[0.8125rem] font-bold">২. শিক্ষার্থীর অগ্রগতি</h2>
        <table className="mt-1 w-full border-collapse text-[0.625rem]">
          <thead className="bg-[#f7f8fc] text-left">
            <tr>
              <th className="border border-[#e5e8f4] px-1.5 py-1">শিক্ষার্থী</th>
              <th className="border border-[#e5e8f4] px-1.5 py-1">পরীক্ষা</th>
              <th className="border border-[#e5e8f4] px-1.5 py-1">গড় নম্বর</th>
              <th className="border border-[#e5e8f4] px-1.5 py-1">সর্বোচ্চ</th>
              <th className="border border-[#e5e8f4] px-1.5 py-1">নির্ভুলতা</th>
              <th className="border border-[#e5e8f4] px-1.5 py-1">রুটিন দিন</th>
            </tr>
          </thead>
          <tbody>
            {students.slice(0, 30).map((row) => (
              <tr key={row.user_id}>
                <td className="border border-[#e5e8f4] px-1.5 py-1">{row.full_name}</td>
                <td className="border border-[#e5e8f4] px-1.5 py-1">{formatNumber(row.submitted)}</td>
                <td className="border border-[#e5e8f4] px-1.5 py-1">{row.avg_score === null ? "—" : formatNumber(Number(row.avg_score))}</td>
                <td className="border border-[#e5e8f4] px-1.5 py-1">{row.best_score === null ? "—" : formatNumber(Number(row.best_score))}</td>
                <td className="border border-[#e5e8f4] px-1.5 py-1">{row.avg_accuracy === null ? "—" : formatPercent(Number(row.avg_accuracy))}</td>
                <td className="border border-[#e5e8f4] px-1.5 py-1">
                  {formatNumber(row.routine_days_done)}/{formatNumber(row.routine_days_total)}
                </td>
              </tr>
            ))}
            {students.length === 0 ? (
              <tr>
                <td colSpan={6} className="border border-[#e5e8f4] px-1.5 py-2 text-center text-[#5b6180]">
                  কোনো জমা দেওয়া পরীক্ষা নেই।
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </section>

      <section className="mt-4 break-inside-avoid">
        <h2 className="text-[0.8125rem] font-bold">৩. দুর্বল টপিক</h2>
        <table className="mt-1 w-full border-collapse text-[0.625rem]">
          <thead className="bg-[#f7f8fc] text-left">
            <tr>
              <th className="border border-[#e5e8f4] px-1.5 py-1">টপিক</th>
              <th className="border border-[#e5e8f4] px-1.5 py-1">উত্তর</th>
              <th className="border border-[#e5e8f4] px-1.5 py-1">সঠিক</th>
              <th className="border border-[#e5e8f4] px-1.5 py-1">নির্ভুলতা</th>
              <th className="border border-[#e5e8f4] px-1.5 py-1">রুটিন দিন</th>
            </tr>
          </thead>
          <tbody>
            {[...topics]
              .sort((a, b) => Number(a.accuracy) - Number(b.accuracy))
              .slice(0, 15)
              .map((row) => (
                <tr key={row.topic_id}>
                  <td className="border border-[#e5e8f4] px-1.5 py-1">{row.topic_title}</td>
                  <td className="border border-[#e5e8f4] px-1.5 py-1">{formatNumber(row.answered)}</td>
                  <td className="border border-[#e5e8f4] px-1.5 py-1">{formatNumber(row.correct)}</td>
                  <td className="border border-[#e5e8f4] px-1.5 py-1">{formatPercent(Number(row.accuracy))}</td>
                  <td className="border border-[#e5e8f4] px-1.5 py-1">{formatNumber(row.routine_days)}</td>
                </tr>
              ))}
            {topics.length === 0 ? (
              <tr>
                <td colSpan={5} className="border border-[#e5e8f4] px-1.5 py-2 text-center text-[#5b6180]">
                  কোনো উত্তর জমা পড়েনি, তাই টপিকভিত্তিক তথ্য নেই।
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </section>

      <section className="mt-4 break-inside-avoid">
        <h2 className="text-[0.8125rem] font-bold">৪. সুপারিশ (মাপা তথ্যের ভিত্তিতে নিয়ম)</h2>
        <p className="text-[0.5625rem] text-[#5b6180]">
          নিচের প্রতিটি লাইন একটি নির্দিষ্ট থ্রেশহোল্ড অতিক্রমের ফল — কোনো পূর্বাভাস বা AI অনুমান নয়।
        </p>
        <ul className="mt-1 space-y-1">
          {recommendations.map((row) => (
            <li key={`${row.rule}-${row.title}`} className="text-[0.625rem]">
              <span className="font-semibold">[{row.severity}] {row.title} — </span>
              {row.detail}
              {row.measured && row.threshold !== null ? (
                <span className="text-[#5b6180]">
                  {" "}(মান: {row.measured.value}{row.measured.unit}, থ্রেশহোল্ড: {row.threshold})
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      </section>

      <footer className="mt-4 border-t border-[#e5e8f4] pt-1.5 text-[0.5625rem] text-[#5b6180]">
        এই রিপোর্টের প্রতিটি সংখ্যা JobHub ডেটাবেসের বাস্তব রেকর্ড থেকে সরাসরি গণনা করা — কোনো নমুনা, অনুমান বা
        কৃত্রিম মান নেই। নির্ভুলতা {(totalAnswered > 0 ? Math.round((totalCorrect / totalAnswered) * 1000) / 10 : 0)}%
        ({formatNumber(totalCorrect)}/{formatNumber(totalAnswered)})।
      </footer>
    </div>
  );
}
