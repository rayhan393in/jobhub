import Link from "next/link";
import Image from "next/image";
import { BookOpenCheck, CheckCircle2, Radio, Sparkles } from "lucide-react";
import { formatNumber, formatTime } from "@/lib/format";
import type { ScheduleWithCourse } from "@/lib/queries";
import { TodayRoutineHeroProgress } from "./today-routine-progress";

/**
 * Premium student dashboard hero. The routine summary is deliberately read
 * from the same live progress context as the routine list below it.
 */
export function HeroSection({
  nameBn,
  liveExam,
  todayExam,
  enrolledTitles = [],
}: {
  nameBn: string;
  liveExam: ScheduleWithCourse | null;
  todayExam: ScheduleWithCourse | null;
  /** Enrolled course titles for the ✓ indicator chips. */
  enrolledTitles?: string[];
}) {
  return (
    <section
      aria-labelledby="hero-h"
      className="relative isolate mb-5 overflow-hidden rounded-[2rem] border border-violet-200/15 bg-gradient-to-br from-[#28164f] via-[#392579] to-[#25296a] text-white shadow-[0_28px_70px_-30px_rgba(39,21,90,0.9)]"
    >
      <div aria-hidden className="pointer-events-none absolute -right-24 -top-36 size-[31rem] rounded-full bg-[radial-gradient(circle,rgba(216,180,254,0.26),transparent_66%)]" />
      <div aria-hidden className="pointer-events-none absolute -bottom-52 left-[26%] size-[34rem] rounded-full bg-[radial-gradient(circle,rgba(99,102,241,0.24),transparent_68%)]" />
      <div aria-hidden className="pointer-events-none absolute -left-24 top-1/3 size-[22rem] rounded-full bg-[radial-gradient(circle,rgba(251,191,36,0.12),transparent_70%)]" />
      <div aria-hidden className="pointer-events-none absolute inset-x-10 top-0 h-px bg-gradient-to-r from-transparent via-amber-100/70 to-transparent" />
      <div aria-hidden className="jh-grid-lines pointer-events-none absolute inset-0 opacity-[0.1]" />

      <div className="relative grid gap-3 p-3 sm:gap-5 sm:p-5 md:grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)] xl:grid-cols-[minmax(215px,0.82fr)_minmax(0,1.55fr)_minmax(255px,0.9fr)] 2xl:grid-cols-[minmax(265px,0.9fr)_minmax(0,1.55fr)_minmax(285px,0.95fr)]">
        <div className="group relative min-h-[12rem] overflow-hidden rounded-[1.55rem] border border-white/15 bg-[#1d174e] shadow-[0_20px_45px_-24px_rgba(0,0,0,0.8)] sm:min-h-[14rem] md:min-h-[18rem] xl:min-h-[19rem] 2xl:min-h-[20rem]">
          <Image
            src="/images/dashboard-hero-student.jpg"
            alt="বই ও ল্যাপটপ নিয়ে পড়াশোনা করছেন একজন শিক্ষার্থী"
            fill
            sizes="(min-width: 1536px) 320px, (min-width: 1280px) 280px, (min-width: 768px) 42vw, 100vw"
            priority
            className="object-cover object-[center_42%] transition-transform duration-700 motion-safe:group-hover:scale-[1.035]"
          />
          <div aria-hidden className="absolute inset-0 bg-gradient-to-t from-[#160d48]/85 via-[#160d48]/10 to-[#160d48]/15" />
          <div className="absolute left-3 top-3 inline-flex items-center gap-2 rounded-full border border-white/20 bg-[#1b1642]/60 px-3 py-1.5 text-[0.6875rem] font-bold text-white shadow-lg backdrop-blur-md sm:left-4 sm:top-4">
            <span aria-hidden className="size-2 rounded-full bg-amber-300 shadow-[0_0_0_4px_rgba(252,211,77,0.15)]" />
            আজকের ফোকাস
          </div>
          <div className="absolute bottom-3 left-3 inline-flex items-center gap-2 rounded-full border border-white/20 bg-[#201954]/70 px-3 py-1.5 text-[0.6875rem] font-bold text-white shadow-lg backdrop-blur-md sm:bottom-4 sm:left-4">
            <Sparkles className="size-3.5 text-amber-200" aria-hidden />
            প্রতিদিন এক ধাপ এগিয়ে
          </div>
        </div>

        <div className="flex min-w-0 flex-col justify-center gap-3.5 px-1 py-2 sm:px-2 sm:py-3 xl:gap-4 xl:px-4 xl:py-5 2xl:px-6">
          <p className="inline-flex w-fit max-w-full items-center gap-2 rounded-full border border-white/20 bg-white/[0.09] px-3 py-1.5 text-[0.6875rem] font-bold text-violet-100 shadow-sm backdrop-blur-sm sm:text-[0.75rem]">
            <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-amber-200/15 text-amber-200 ring-1 ring-white/10">
              <Sparkles className="size-3.5" aria-hidden />
            </span>
            আপনার লক্ষ্য, আপনার গতি
          </p>

          <div>
            <h1 id="hero-h" className="font-bangla text-[1.625rem] font-extrabold leading-[1.34] tracking-tight text-balance sm:text-[1.875rem] xl:text-[2.125rem] 2xl:text-[2.375rem]">
              আজকের প্রস্তুতি
              <span className="block bg-gradient-to-r from-white via-violet-100 to-amber-100 bg-clip-text text-transparent">
                সম্পন্ন করুন
              </span>
            </h1>
            <p className="mt-2.5 max-w-2xl font-bangla text-[0.875rem] leading-[1.85] text-violet-100/90 sm:text-[0.9375rem]">
              {nameBn ? <><span className="font-bold text-white">{nameBn}</span>, </> : null}
              আপনার নির্ধারিত রুটিন, প্র্যাকটিস ও পরীক্ষার প্রস্তুতি—সবকিছু এক জায়গায় গুছিয়ে নিন।
            </p>
          </div>

          {enrolledTitles.length > 0 ? (
            <div className="flex min-w-0 flex-wrap items-start gap-2">
              <span className="inline-flex min-h-8 items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.06] px-2.5 text-[0.6875rem] font-bold text-violet-100">
                <BookOpenCheck className="size-3.5 shrink-0 text-violet-200" aria-hidden />
                আপনার কোর্স
              </span>
              <ul className="flex min-w-0 flex-wrap items-center gap-2">
                {enrolledTitles.slice(0, 3).map((title, index) => (
                  <li key={`${title}-${index}`} className="inline-flex min-h-8 max-w-full items-center gap-1.5 rounded-full border border-white/20 bg-white/[0.1] px-3 py-1 text-[0.75rem] font-semibold leading-relaxed text-white shadow-sm">
                    <CheckCircle2 className="size-3.5 shrink-0 text-emerald-300" aria-hidden />
                    <span className="whitespace-normal break-words">{title}</span>
                  </li>
                ))}
                {enrolledTitles.length > 3 ? (
                  <li>
                    <Link
                      href="/my-courses"
                      aria-label="বাকি কোর্স দেখুন"
                      className="inline-flex min-h-8 items-center rounded-full border border-white/25 bg-white/[0.06] px-3 py-1 text-[0.75rem] font-bold text-white transition hover:bg-white/[0.15] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-200"
                    >
                      +{formatNumber(enrolledTitles.length - 3)} আরও
                    </Link>
                  </li>
                ) : null}
              </ul>
            </div>
          ) : (
            <Link
              href="/my-courses"
              className="inline-flex w-fit items-center gap-1.5 rounded-full border border-white/25 bg-white/[0.08] px-3 py-2 text-[0.75rem] font-semibold text-white transition hover:bg-white/[0.16] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-200"
            >
              <BookOpenCheck className="size-3.5" aria-hidden />
              কোর্স যোগ করুন
            </Link>
          )}

          <div className="mt-0.5 flex flex-wrap items-center gap-2.5 pt-0.5">
            {liveExam ? (
              <Link
                href={liveExam.my_attempt_id ? `/exam/${liveExam.my_attempt_id}` : `/exams/${liveExam.id}`}
                className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-rose-200/20 bg-gradient-to-r from-rose-500 to-red-500 px-4 py-2.5 text-[0.8125rem] font-bold text-white shadow-[0_10px_24px_-10px_rgba(244,63,94,0.85)] transition hover:-translate-y-0.5 hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-[#352475] sm:text-[0.875rem]"
              >
                <span className="relative flex size-2 shrink-0" aria-hidden>
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-white opacity-75" />
                  <span className="relative inline-flex size-2 rounded-full bg-white" />
                </span>
                লাইভ পরীক্ষা চলছে — অংশ নিন
              </Link>
            ) : todayExam ? (
              <Link
                href={`/exams/${todayExam.id}`}
                className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-amber-200/35 bg-amber-300/15 px-4 py-2.5 text-[0.8125rem] font-bold text-amber-50 shadow-[0_8px_22px_-14px_rgba(251,191,36,0.8)] backdrop-blur-sm transition hover:-translate-y-0.5 hover:bg-amber-300/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-200 focus-visible:ring-offset-2 focus-visible:ring-offset-[#352475] sm:text-[0.875rem]"
              >
                <Radio className="size-4 shrink-0" aria-hidden />
                আজকের পরীক্ষা · {formatTime(todayExam.starts_at)}
              </Link>
            ) : (
              <Link
                href="/exams"
                className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-gradient-to-r from-white to-violet-50 px-4 py-2.5 text-[0.8125rem] font-extrabold text-[#31256e] shadow-[0_10px_24px_-12px_rgba(255,255,255,0.75)] transition hover:-translate-y-0.5 hover:from-amber-50 hover:to-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-[#352475] sm:text-[0.875rem]"
              >
                <Radio className="size-4 shrink-0" aria-hidden />
                পরীক্ষা দেখুন
              </Link>
            )}
            <Link
              href="/practice"
              className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-white/25 bg-white/[0.08] px-4 py-2.5 text-[0.8125rem] font-bold text-white shadow-sm backdrop-blur-sm transition hover:-translate-y-0.5 hover:bg-white/[0.17] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-[#352475] sm:text-[0.875rem]"
            >
              <BookOpenCheck className="size-4 shrink-0" aria-hidden />
              প্র্যাকটিস শুরু করুন
            </Link>
          </div>
        </div>

        <div className="flex min-w-0 items-stretch md:col-span-2 xl:col-span-1">
          <TodayRoutineHeroProgress />
        </div>
      </div>
    </section>
  );
}
