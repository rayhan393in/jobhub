"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Loader2, Sparkles, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";

type Preview = {
  applied: boolean;
  topicsLinked: number;
  topicsCreated: number;
  topicsUnlinkedUnmappedSubject: number;
  canonicalSubtopicsSeeded: number;
  subtopicsLinked: number;
  subtopicsLeftUnlinked: number;
};

/**
 * Two-step auto-link button: the first click only PREVIEWS what would change,
 * the second applies it. The numbers come straight from the database function
 * so the admin sees the same counts the run will produce.
 */
export function AutolinkPanel() {
  const router = useRouter();
  const [busy, setBusy] = React.useState<"preview" | "apply" | null>(null);
  const [preview, setPreview] = React.useState<Preview | null>(null);
  const [done, setDone] = React.useState<Preview | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  async function run(apply: boolean) {
    setBusy(apply ? "apply" : "preview");
    setError(null);
    try {
      const response = await fetch("/api/admin/canonical/autolink", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ apply }),
      });
      const data = (await response.json()) as Preview & { error?: string };
      if (!response.ok) {
        setError(data.error ?? "অনুরোধ ব্যর্থ হয়েছে।");
        return;
      }
      if (apply) {
        setDone(data);
        setPreview(null);
        router.refresh();
      } else {
        setPreview(data);
      }
    } catch {
      setError("নেটওয়ার্ক সমস্যা — আবার চেষ্টা করুন।");
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="rounded-xl border border-violet-200 bg-violet-50/50 p-4 dark:border-violet-900/60 dark:bg-violet-950/20">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-1.5 text-sm font-semibold text-violet-900 dark:text-violet-200">
            <Sparkles className="h-4 w-4" /> সাধারণ টপিক/সাব-টপিক স্বয়ংক্রিয়ভাবে লিংক
          </h2>
          <p className="mt-1 max-w-2xl text-[0.8125rem] leading-relaxed text-violet-800/90 dark:text-violet-300/90">
            যেসব বিষয় ইতিমধ্যে ক্যানোনিকাল লাইব্রেরিতে ম্যাপ করা আছে, সেগুলোর ভেতরে <b>হুবহু একই নামের</b> টপিক
            ও সাব-টপিক একই সারিতে যুক্ত হয় — তাই বিসিএস ও অন্য চাকরির প্রশ্ন একসাথে পাওয়া যায়। নতুন নাম হলে
            লাইব্রেরিতে একবার তৈরি হয়, পরের কোর্স সেটাই ব্যবহার করে। শুধু নাম মিলিয়ে অর্থ আলাদা হতে পারে এমন কিছু
            জোর করে মেলানো হয় না।
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" disabled={busy !== null} onClick={() => run(false)}>
            {busy === "preview" ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : null} আগে দেখুন
          </Button>
          <Button size="sm" disabled={busy !== null} onClick={() => run(true)}>
            {busy === "apply" ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : null} প্রয়োগ করুন
          </Button>
        </div>
      </div>

      {error ? (
        <p className="mt-3 flex items-center gap-1.5 rounded-lg bg-red-50 px-3 py-2 text-[0.8125rem] text-red-700 dark:bg-red-950/40 dark:text-red-300">
          <TriangleAlert className="h-4 w-4 shrink-0" /> {error}
        </p>
      ) : null}

      {preview || done ? (
        <dl className="mt-3 grid grid-cols-2 gap-2 text-[0.8125rem] sm:grid-cols-3">
          {[
            ["পুরোনো সারিতে যুক্ত হবে (টপিক)", (preview ?? done)!.topicsLinked],
            ["নতুন ক্যানোনিকাল টপিক", (preview ?? done)!.topicsCreated],
            ["সাব-টপিক যুক্ত হবে", (preview ?? done)!.subtopicsLinked],
            ["নতুন ক্যানোনিকাল সাব-টপিক", (preview ?? done)!.canonicalSubtopicsSeeded],
            ["বিষয় অম্যাপকৃত — ছোঁয়া হবে না", (preview ?? done)!.topicsUnlinkedUnmappedSubject],
            ["সাব-টপিক লিংক ছাড়া থাকবে", (preview ?? done)!.subtopicsLeftUnlinked],
          ].map(([label, value]) => (
            <div key={String(label)} className="rounded-lg bg-white px-2.5 py-2 dark:bg-slate-900/60">
              <dt className="text-[0.6875rem] text-slate-500 dark:text-slate-400">{label}</dt>
              <dd className="text-sm font-semibold tabular-nums text-slate-800 dark:text-slate-100">{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}

      {done ? (
        <p className="mt-2 text-[0.8125rem] text-emerald-700 dark:text-emerald-300">
          প্রয়োগ সম্পন্ন — উপরের সংখ্যাগুলো এবার ডেটাবেসে সংরক্ষিত হয়েছে।
        </p>
      ) : null}
    </section>
  );
}
