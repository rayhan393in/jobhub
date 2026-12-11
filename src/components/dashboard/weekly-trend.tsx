"use client";

import * as React from "react";
import Link from "next/link";
import { TrendingUp } from "lucide-react";
import { cn } from "@/lib/cn";
import { formatNumber } from "@/lib/format";
import type { StudentAnalytics } from "@/lib/types";
import type { StudentTrendDay } from "@/lib/queries";

type Metric = "score" | "attempts";
type Period = "week" | "month";

const WEEKDAYS_BN = ["রবি", "সোম", "মঙ্গল", "বুধ", "বৃহ", "শুক্র", "শনি"];

function weekdayBn(dateKey: string): string {
  const day = new Date(`${dateKey}T00:00:00Z`).getUTCDay();
  return WEEKDAYS_BN[day] ?? dateKey.slice(8);
}

function monthTick(dateKey: string): string {
  return formatNumber(Number(dateKey.slice(8, 10)));
}

/** Real seven-day and thirty-day performance series, with no interpolation. */
export function WeeklyTrendCard({
  weekly,
  monthly,
}: {
  weekly: StudentAnalytics["weekly"];
  monthly: StudentTrendDay[];
}) {
  const [metric, setMetric] = React.useState<Metric>("score");
  const [period, setPeriod] = React.useState<Period>("week");
  const series = period === "week" ? weekly : monthly;
  const values = series.map((day) => (metric === "score" ? day.score : day.attempts));
  const max = Math.max(1, ...values);
  const hasRangeData = series.some((day) => day.attempts > 0);

  return (
    <section className="jh-card flex h-full min-w-0 flex-col p-4" aria-labelledby="trend-h">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h2 id="trend-h" className="flex min-w-0 items-center gap-2 text-[0.9375rem] font-bold text-[var(--text)]">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-indigo-100 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300">
            <TrendingUp className="size-4" aria-hidden />
          </span>
          <span className="whitespace-normal">পরীক্ষার পারফরম্যান্স ট্রেন্ড</span>
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-lg border border-[var(--border)] p-0.5" role="tablist" aria-label="সময়কাল নির্বাচন">
            {([
              { id: "week", label: "৭ দিন" },
              { id: "month", label: "৩০ দিন" },
            ] as const).map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={period === tab.id}
                onClick={() => setPeriod(tab.id)}
                className={cn(
                  "rounded-md px-2.5 py-1 text-[0.6875rem] font-bold transition",
                  period === tab.id ? "bg-[var(--brand)] text-white" : "text-[var(--text-subtle)] hover:text-[var(--text)]",
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>
          <div className="flex rounded-lg border border-[var(--border)] p-0.5" role="tablist" aria-label="মেট্রিক নির্বাচন">
            {([
              { id: "score", label: "নম্বর" },
              { id: "attempts", label: "পরীক্ষা" },
            ] as const).map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={metric === tab.id}
                onClick={() => setMetric(tab.id)}
                className={cn(
                  "rounded-md px-2.5 py-1 text-[0.6875rem] font-bold transition",
                  metric === tab.id ? "bg-[var(--brand)] text-white" : "text-[var(--text-subtle)] hover:text-[var(--text)]",
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {!hasRangeData ? (
        <div className="mt-3 flex min-h-40 flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-[var(--border)] px-4 text-center">
          <TrendingUp className="size-5 text-[var(--text-subtle)]" aria-hidden />
          <p className="max-w-[18rem] text-[0.8125rem] leading-relaxed text-[var(--text-subtle)]">
            এই {period === "week" ? "৭" : "৩০"} দিনে কোনো প্রকাশিত পরীক্ষার রেকর্ড নেই। পরীক্ষা জমা ও ফল প্রকাশ হলে তারিখভিত্তিক ট্রেন্ড এখানে দেখা যাবে।
          </p>
          <Link href="/custom-exam" className="text-[0.6875rem] font-bold text-[var(--brand)] hover:underline">
            প্র্যাকটিস শুরু করুন →
          </Link>
        </div>
      ) : (
        <div className="mt-3 flex min-h-0 flex-1 flex-col justify-center">
          <svg
            viewBox="0 0 280 110"
            className="max-h-48 w-full"
            role="img"
            aria-label={`${period === "week" ? "গত সাত" : "গত ত্রিশ"} দিনের ${metric === "score" ? "গড় স্কোর" : "পরীক্ষার সংখ্যা"} ট্রেন্ড`}
          >
            <defs>
              <linearGradient id="trendFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#8b5cf6" stopOpacity="0.35" />
                <stop offset="100%" stopColor="#8b5cf6" stopOpacity="0.02" />
              </linearGradient>
            </defs>
            {[24, 48, 72, 96].map((y) => (
              <line key={y} x1="0" y1={y} x2="280" y2={y} stroke="#8b5cf6" strokeOpacity="0.12" strokeWidth="1" />
            ))}
            {(() => {
              const count = series.length;
              if (count === 0) return null;
              const stepX = 280 / Math.max(1, count - 1);
              const points = values.map((value, index) => ({
                x: count === 1 ? 140 : index * stepX,
                y: 96 - (value / max) * 72,
              }));
              const line = points.map((point, index) => `${index === 0 ? "M" : "L"}${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(" ");
              const area = `${line} L${points[points.length - 1].x.toFixed(1)},104 L${points[0].x.toFixed(1)},104 Z`;
              return (
                <>
                  <path d={area} fill="url(#trendFill)" />
                  <path d={line} fill="none" stroke="#7c3aed" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
                  {points.map((point, index) => (
                    <g key={series[index].date}>
                      <circle cx={point.x} cy={point.y} r={period === "month" ? "2.4" : "3.5"} fill="#fff" stroke="#7c3aed" strokeWidth="2">
                        <title>
                          {`${series[index].date}: ${metric === "score" ? `গড় স্কোর ${formatNumber(series[index].score)}` : `${formatNumber(series[index].attempts)}টি পরীক্ষা`}`}
                        </title>
                      </circle>
                      {period === "week" && values[index] > 0 ? (
                        <text x={point.x} y={point.y - 8} textAnchor="middle" fontSize="10.5" fontWeight="700" fill="#7c3aed">
                          {formatNumber(Math.round(values[index]))}
                        </text>
                      ) : null}
                    </g>
                  ))}
                </>
              );
            })()}
          </svg>
          <div className="flex justify-between px-1" aria-hidden>
            {series.map((day, index) => {
              const visible = period === "week" || index % 5 === 0 || index === series.length - 1;
              return (
                <span key={day.date} className="min-w-0 text-[0.625rem] font-semibold text-[var(--text-subtle)]">
                  {visible ? (period === "week" ? weekdayBn(day.date) : monthTick(day.date)) : " "}
                </span>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
