"use client";
import * as React from "react";
import { Button } from "@/components/ui/button";

export function BuilderReview({ questionId, examName, sourceType }: { questionId: string; examName: string | null; sourceType: string }) {
  const [source, setSource] = React.useState("");
  const [difficulty, setDifficulty] = React.useState("");
  const [reason, setReason] = React.useState("");
  const [message, setMessage] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [loaded, setLoaded] = React.useState(false);
  const [reviewStatus, setReviewStatus] = React.useState("");
  React.useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(`/api/admin/exam-builder/review?${new URLSearchParams({ questionId })}`, { cache: "no-store", signal: controller.signal });
        const value = await response.json();
        if (!response.ok) throw new Error(value.error ?? "আগের পর্যালোচনা পড়া যায়নি।");
        setSource(value.source_class ?? ""); setDifficulty(value.difficulty_class ?? ""); setReason(value.reason ?? "");
        setReviewStatus(!value.reviewed ? "এই প্রশ্ন এখনো পর্যালোচিত নয়।" : value.stale ? "প্রশ্ন বদলেছে: আগের পর্যালোচনা অকার্যকর। আবার যাচাই করুন।" : value.source_class && !value.source_valid ? "উৎসের প্রমাণ এখন আর বৈধ নয়। আবার যাচাই করুন।" : "আগের পর্যালোচনা দেখানো হচ্ছে।");
        setLoaded(true);
      } catch (error) { if (!controller.signal.aborted) setMessage(error instanceof Error ? error.message : "আগের পর্যালোচনা পড়া যায়নি।"); }
    }
    void load();
    return () => controller.abort();
  }, [questionId]);
  async function submit() {
    setBusy(true); setMessage("");
    try {
      const response = await fetch("/api/admin/exam-builder/review", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ questionId, source: source || null, difficulty: difficulty || null, reason }) });
      const data = await response.json();
      setMessage(response.ok ? "পর্যালোচনা সংরক্ষিত। প্রশ্ন পরে সম্পাদনা করলে আবার যাচাই করতে হবে।" : data.error ?? "সংরক্ষণ করা যায়নি।");
      if (response.ok) setReviewStatus("পর্যালোচনা হালনাগাদ হয়েছে।");
    } catch { setMessage("নেটওয়ার্ক সমস্যা — আবার চেষ্টা করুন।"); }
    finally { setBusy(false); }
  }
  return <section className="jh-card mt-4 space-y-3 p-5" aria-labelledby="builder-review-title">
    <h2 id="builder-review-title" className="font-semibold">এক্সাম বিল্ডারের জন্য উৎস ও কঠিনতা পর্যালোচনা</h2>
    <p className="text-sm text-[var(--text-muted)]">মূল প্রশ্নের তথ্য বদলায় না। পৃথক শ্রেণিবিন্যাস ও কারণ অডিটে থাকবে। সংরক্ষণের সময় দুটো ঘরই নতুন করে নির্ধারিত হবে; প্রশ্ন পরিবর্তন হলে আবার যাচাই করতে হবে।</p>
    <p className="text-xs text-[var(--text-muted)]">মূল উৎসের ধরন: {sourceType} · পরীক্ষার নাম: {examName || "নেই"}। Previous Year বাছতে একই পরীক্ষার নামসহ যাচাইকৃত exact evidence প্রয়োজন।</p>
    {reviewStatus ? <p className="text-xs text-[var(--text-muted)]">{reviewStatus}</p> : null}
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="text-sm">পর্যালোচিত উৎস<select className="jh-select mt-1 w-full" value={source} onChange={(e) => setSource(e.target.value)}><option value="">অপর্যালোচিত</option><option value="previous">Previous Year</option><option value="editorial">Editorial</option></select></label>
      <label className="text-sm">পর্যালোচিত কঠিনতা<select className="jh-select mt-1 w-full" value={difficulty} onChange={(e) => setDifficulty(e.target.value)}><option value="">অপর্যালোচিত</option><option value="hard">Hard</option><option value="easy">Easy</option></select></label>
    </div>
    <label className="block text-sm">পর্যালোচনার কারণ<textarea className="jh-input mt-1 min-h-20 w-full" maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
    <Button size="sm" disabled={!loaded || busy || reason.trim().length < 3 || (!source && !difficulty)} onClick={() => void submit()}>পর্যালোচনা সংরক্ষণ</Button>
    {message ? <p role="status" className="text-sm text-[var(--text-muted)]">{message}</p> : null}
  </section>;
}
