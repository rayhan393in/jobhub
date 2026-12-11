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
      className="relative isolate mb-4 overflow-hidden rounded-[1.75rem] border border-white/10 bg-gradient-to-br from-[#6b35d5] via-[#412b9c] to-[#211954] text-white shadow-[0_24px_55px_-22px_rgba(36,27,99,0.72)]"
    >
      <div aria-hidden className="pointer-events-none absolute -right-20 -top-32 size-[26rem] rounded-full bg-[radial-gradient(circle,rgba(216,180,254,0.2),transparent_66%)]" />
      <div aria-hidden className="pointer-events-none absolute -bottom-44 left-[28%] size-[30rem] rounded-full bg-[radial-gradient(circle,rgba(99,102,241,0.22),transparent_68%)]" />
      <div aria-hidden className="jh-grid-lines pointer-events-none absolute inset-0 opacity-[0.12]" />

      <div className="relative grid gap-3 p-3 sm:gap-4 sm:p-4 md:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] xl:grid-cols-[minmax(220px,0.82fr)_minmax(0,1.65fr)_minmax(255px,0.9fr)]">
        <div className="group relative min-h-[12rem] overflow-hidden rounded-[1.35rem] border border-white/15 bg-[#1d174e] shadow-[0_16px_35px_-20px_rgba(0,0,0,0.75)] sm:min-h-[14rem] md:min-h-[18rem] xl:min-h-[19rem]">
          <Image
            src="/images/dashboard-hero-student.jpg"
            alt="বই ও ল্যাপটপ নিয়ে পড়াশোনা করছেন একজন শিক্ষার্থী"
            fill
            sizes="(min-width: 1280px) 300px, (min-width: 768px) 42vw, 100vw"
            priority
            className="object-cover object-[center_42%] transition-transform duration-700 group-hover:scale-[1.025]"
          />
          <div aria-hidden className="absolute inset-0 bg-gradient-to-t from-[#160d48]/75 via-[#160d48]/5 to-transparent" />
          <div className="absolute bottom-3 left-3 inline-flex items-center gap-1.5 rounded-full border border-white/20 bg-[#201954]/65 px-3 py-1.5 text-[0.6875rem] font-bold text-white shadow-sm backdrop-blur-md sm:bottom-4 sm:left-4">
            <Sparkles className="size-3.5 text-amber-200" aria-hidden />
            প্রতিদিন এক ধাপ এগিয়ে
          </div>
        </div>

        <div className="flex min-w-0 flex-col justify-center gap-3 px-1 py-2 sm:px-2 sm:py-3 xl:px-3 2xl:px-5">
          <p className="inline-flex w-fit max-w-full items-center gap-2 rounded-full border border-white/20 bg-white/[0.1] px-3 py-1.5 text-[0.6875rem] font-bold text-violet-100 shadow-sm backdrop-blur-sm sm:text-[0.75rem]">
            <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-white/15 text-amber-200">
              <Sparkles className="size-3" aria-hidden />
            </span>
            পরিকল্পিত প্রস্তুতি · ধারাবাহিক অগ্রগতি
          </p>

          <div>
            <h1 id="hero-h" className="font-bangla text-[1.55rem] font-extrabold leading-snug tracking-tight sm:text-[1.875rem] xl:text-[2.125rem] 2xl:text-[2.25rem]">
              আজকের প্রস্তুতি সম্পন্ন করুন
            </h1>
            <p className="mt-2 max-w-2xl font-bangla text-[0.875rem] leading-[1.8] text-violet-100/95 sm:text-[0.9375rem]">
              {nameBn ? `${nameBn}, ` : ""}আপনার নির্ধারিত রুটিন, প্র্যাকটিস ও পরীক্ষার প্রস্তুতি—সবকিছু এক জায়গায় গুছিয়ে নিন।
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
                  <li key={`${title}-${index}`} className="inline-flex min-h-8 max-w-full items-center gap-1.5 rounded-full border border-white/20 bg-white/[0.1] px-3 py-1 text-[0.75rem] font-semibold leading-relaxed text-white">
                    <CheckCircle2 className="size-3.5 shrink-0 text-emerald-300" aria-hidden />
                    <span className="whitespace-normal break-words">{title}</span>
                  </li>
                ))}
                {enrolledTitles.length > 3 ? (
                  <li>
                    <Link
                      href="/my-courses"
                      aria-label="বাকি কোর্স দেখুন"
                      className="inline-flex min-h-8 items-center rounded-full border border-white/25 bg-white/[0.06] px-3 py-1 text-[0.75rem] font-bold text-white transition hover:bg-white/[0.15]"
                    >
                      +{formatNumber(enrolledTitles.length - 3)} আরও
                    </Link>
                  </li>
                ) : null}
              </ul>
            </div>
          ) : (
            <Link href="/my-courses" className="inline-flex w-fit items-center gap-1.5 rounded-full border border-white/25 bg-white/[0.08] px-3 py-2 text-[0.75rem] font-semibold text-white transition hover:bg-white/[0.16]">
              <BookOpenCheck className="size-3.5" aria-hidden />
              কোর্স যোগ করুন
            </Link>
          )}

          <div className="mt-0.5 flex flex-wrap items-center gap-2.5">
            {liveExam ? (
              <Link
                href={liveExam.my_attempt_id ? `/exam/${liveExam.my_attempt_id}` : `/exams/${liveExam.id}`}
                className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-gradient-to-r from-rose-500 to-red-500 px-4 py-2.5 text-[0.8125rem] font-bold text-white shadow-[0_8px_20px_-8px_rgba(244,63,94,0.7)] transition hover:-translate-y-0.5 hover:brightness-110 sm:text-[0.875rem]"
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
                className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-amber-200/35 bg-amber-300/15 px-4 py-2.5 text-[0.8125rem] font-bold text-amber-100 backdrop-blur-sm transition hover:-translate-y-0.5 hover:bg-amber-300/25 sm:text-[0.875rem]"
              >
                <Radio className="size-4 shrink-0" aria-hidden />
                আজকের পরীক্ষা · {formatTime(todayExam.starts_at)}
              </Link>
            ) : (
              <Link
                href="/exams"
                className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-white px-4 py-2.5 text-[0.8125rem] font-bold text-[#312e81] shadow-[0_8px_20px_-8px_rgba(255,255,255,0.45)] transition hover:-translate-y-0.5 hover:bg-violet-50 sm:text-[0.875rem]"
              >
                <Radio className="size-4 shrink-0" aria-hidden />
                পরীক্ষা দেখুন
              </Link>
            )}
            <Link
              href="/practice"
              className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-white/25 bg-white/[0.08] px-4 py-2.5 text-[0.8125rem] font-bold text-white backdrop-blur-sm transition hover:-translate-y-0.5 hover:bg-white/[0.17] sm:text-[0.875rem]"
            >
              <BookOpenCheck className="size-4 shrink-0" aria-hidden />
              প্র্যাকটিস শুরু করুন
            </Link>
          </div>
        </div>

        <div className="flex min-w-0 items-center md:col-span-2 xl:col-span-1 xl:justify-end">
          <TodayRoutineHeroProgress />
        </div>
      </div>
    </section>
  );
}
