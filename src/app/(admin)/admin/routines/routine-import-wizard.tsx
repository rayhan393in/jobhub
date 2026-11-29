"use client";

import * as React from "react";
import {
  ArrowLeft, ArrowRight, CheckCircle2, Download, FileSpreadsheet, Loader2, Plus,
  TriangleAlert, Upload, XCircle,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { cn } from "@/lib/cn";
import { MODE_LABELS, PLAN_STATUS_LABELS, formatMinutes, type RoutinePlan } from "@/lib/routines/plan";

/**
 * CSV import wizard — Steps 1–9 of the routine spec.
 *
 * The wizard never decides anything the server must decide: it reads the file,
 * maps the columns it can see, and then asks the server for a dry run. That dry
 * run IS the preview and the validation table, so what the admin approves is
 * literally what the commit will do — there is no second, more forgiving
 * implementation in the browser to disagree with production.
 */

type Course = { id: string; title_bn: string };
type ImportMode = "create" | "append" | "update" | "replace";

type DryRun = {
  total: number;
  valid: number;
  rejected: number;
  rejectedRows: { row: number; field: string; message: string }[];
  skipped: number;
  toInsert: number;
  toUpdate: number;
  dateRange: [string, string] | null;
  preview: {
    row: number; date: string; subject: string; topic: string;
    priority: string | null; slot: string; minutes: number;
  }[];
  missingSubjects: string[];
  missingTopics: string[];
};

const STEPS = [
  "কোর্স", "প্ল্যান", "ইমপোর্ট মোড", "টেমপ্লেট", "ফাইল", "কলাম", "প্রিভিউ", "যাচাই", "ইমপোর্ট",
] as const;

const MODE_HELP: Record<ImportMode, string> = {
  create: "নতুন খালি প্ল্যানে দিন যোগ হবে (প্ল্যানের সব সেশন মুছে যাবে না)।",
  append: "বিদ্যমান প্ল্যানে নতুন দিন যোগ হবে; মিলে যাওয়া সারি বাদ যাবে।",
  update: "মিলে যাওয়া সেশনের সময় ও নির্দেশনা হালনাগাদ হবে, নতুন সারি যোগ হবে।",
  replace: "ফাইলের তারিখ-পরিসরের ভেতরে এই প্ল্যানের পুরনো সেশন মুছে নতুনগুলো বসবে।",
};

export function RoutineImportWizard({
  courses, courseId, plans, onImported, onPlanCreated,
}: {
  courses: Course[];
  courseId: string;
  plans: RoutinePlan[];
  onImported: () => void;
  onPlanCreated: (id: string) => void;
}) {
  const [step, setStep] = React.useState(1);
  const [planId, setPlanId] = React.useState("");
  const [mode, setMode] = React.useState<ImportMode>("append");
  const [fileName, setFileName] = React.useState("");
  const [fileSize, setFileSize] = React.useState(0);
  const [content, setContent] = React.useState("");
  const [columns, setColumns] = React.useState<string[]>([]);
  const [startDate, setStartDate] = React.useState("");
  const [dryRun, setDryRun] = React.useState<DryRun | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [result, setResult] = React.useState<{ inserted: number; updated: number; rejected: number; skipped: number } | null>(null);
  const [dragging, setDragging] = React.useState(false);
  const [newPlan, setNewPlan] = React.useState<{ titleBn: string; durationDays: number } | null>(null);

  const plan = plans.find((item) => item.id === planId) ?? null;

  React.useEffect(() => {
    // Changing course invalidates everything downstream: a plan, a dry run and
    // a preview all belong to one course and must never be reused across two.
    setPlanId("");
    setDryRun(null);
    setResult(null);
    setContent("");
    setColumns([]);
    setFileName("");
    setStep(1);
  }, [courseId]);

  function readFile(file: File) {
    setError(null);
    if (!/\.csv$/i.test(file.name)) {
      setError("শুধু .csv ফাইল গ্রহণ করা হয় (Excel থেকে “Save as CSV” করুন)।");
      return;
    }
    if (file.size > 2_000_000) {
      setError("ফাইলটি ২ MB-এর বেশি — ছোট ফাইলে ভাগ করুন।");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result ?? "");
      setContent(text);
      setFileName(file.name);
      setFileSize(file.size);
      const header = text.replace(/^\uFEFF/, "").split(/\r?\n/)[0] ?? "";
      setColumns(header.split(",").map((cell) => cell.trim()).filter(Boolean));
      setDryRun(null);
    };
    reader.readAsText(file, "utf-8");
  }

  async function runDryRun() {
    if (!planId || !content) return;
    setBusy(true);
    setError(null);
    const response = await fetch("/api/admin/routine-plans/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        courseId, planId, mode: "dry_run", importMode: mode,
        startDate: startDate || undefined, content, filename: fileName || "routine.csv", fileSize,
      }),
    });
    const body = await response.json();
    setBusy(false);
    if (!response.ok) {
      setError(body.error ?? "যাচাই করা যায়নি।");
      return;
    }
    setDryRun(body as DryRun);
    setStep(7);
  }

  async function commit() {
    if (!planId || !content) return;
    setBusy(true);
    setError(null);
    const response = await fetch("/api/admin/routine-plans/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        courseId, planId, mode: "commit", importMode: mode,
        startDate: startDate || undefined, content, filename: fileName || "routine.csv", fileSize,
      }),
    });
    const body = await response.json();
    setBusy(false);
    if (!response.ok) {
      setError(body.error ?? "ইমপোর্ট ব্যর্থ হয়েছে।");
      return;
    }
    setResult(body);
    setStep(9);
  }

  async function createPlan() {
    if (!newPlan) return;
    setBusy(true);
    const response = await fetch("/api/admin/routine-plans", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ courseId, titleBn: newPlan.titleBn, durationDays: newPlan.durationDays, startDate: startDate || null }),
    });
    const body = await response.json();
    setBusy(false);
    if (!response.ok) {
      setError(body.error ?? "প্ল্যান তৈরি হয়নি।");
      return;
    }
    onPlanCreated(body.plan.id as string);
    setPlanId(body.plan.id as string);
    setNewPlan(null);
    setStep(3);
  }

  const course = courses.find((item) => item.id === courseId);

  return (
    <div className="space-y-2">
      {/* step rail */}
      <ol className="flex flex-wrap gap-1">
        {STEPS.map((label, index) => {
          const number = index + 1;
          const state = number < step ? "done" : number === step ? "active" : "todo";
          return (
            <li
              key={label}
              className={cn(
                "flex items-center gap-1 rounded-full border px-2 py-0.5 text-[0.5625rem] font-semibold",
                state === "done" && "border-mint-200 bg-mint-50 text-mint-700 dark:border-mint-600/30 dark:bg-mint-600/10 dark:text-mint-400",
                state === "active" && "border-violet-300 bg-violet-50 text-violet-700 dark:border-violet-500/40 dark:bg-violet-500/15 dark:text-violet-200",
                state === "todo" && "border-[var(--border)] text-[var(--text-subtle)]",
              )}
            >
              <span className="tabular-nums">{number}</span>
              {label}
            </li>
          );
        })}
      </ol>

      {error ? (
        <p className="flex items-start gap-1.5 rounded-lg border border-red-100 bg-red-50 px-2.5 py-2 text-[0.6875rem] font-medium text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">
          <XCircle className="mt-0.5 size-3 shrink-0" aria-hidden /> {error}
        </p>
      ) : null}

      <div className="jh-card space-y-2.5 p-3">
        {/* STEP 1 ------------------------------------------------------------ */}
        {step === 1 ? (
          <>
            <StepTitle n={1} title="কোর্স নির্বাচন" hint="ইমপোর্টের আগে কোর্স বাধ্যতামূলক — CSV নিজে কোর্স ঠিক করতে পারে না।" />
            <select value={courseId} disabled className="jh-input h-9 w-full max-w-sm text-[0.75rem]">
              {courses.map((item) => (<option key={item.id} value={item.id}>{item.title_bn}</option>))}
            </select>
            <p className="text-[0.625rem] text-[var(--text-subtle)]">
              উপরের কোর্স সিলেক্টর থেকে কোর্স বদলাতে পারেন — বদলালে এই উইজার্ড রিসেট হবে।
            </p>
            <div className="flex justify-end">
              <Button size="sm" onClick={() => setStep(2)} disabled={!courseId}>
                পরবর্তী <ArrowRight className="size-3.5" aria-hidden />
              </Button>
            </div>
          </>
        ) : null}

        {/* STEP 2 ------------------------------------------------------------ */}
        {step === 2 ? (
          <>
            <StepTitle n={2} title="রুটিন প্ল্যান" hint="বিদ্যমান প্ল্যানে ইমপোর্ট করুন, অথবা আগে নতুন প্ল্যান তৈরি করুন।" />
            <select value={planId} onChange={(event) => setPlanId(event.target.value)} className="jh-input h-9 w-full max-w-md text-[0.75rem]">
              <option value="">— প্ল্যান বেছে নিন —</option>
              {plans.map((item) => (
                <option key={item.id} value={item.id}>{item.title_bn} · {PLAN_STATUS_LABELS[item.status]}</option>
              ))}
            </select>

            {newPlan ? (
              <div className="flex flex-wrap items-end gap-1.5 rounded-lg border border-violet-200 p-2 dark:border-violet-500/30">
                <label className="block flex-1">
                  <span className="mb-0.5 block text-[0.5625rem] text-[var(--text-subtle)]">নতুন প্ল্যানের নাম</span>
                  <Input value={newPlan.titleBn} onChange={(event) => setNewPlan({ ...newPlan, titleBn: event.target.value })} className="h-9 text-[0.75rem]" />
                </label>
                <label className="block w-24">
                  <span className="mb-0.5 block text-[0.5625rem] text-[var(--text-subtle)]">দিন</span>
                  <Input type="number" min={1} value={newPlan.durationDays} onChange={(event) => setNewPlan({ ...newPlan, durationDays: Number(event.target.value) || 30 })} className="h-9 text-[0.75rem]" />
                </label>
                <Button size="sm" loading={busy} onClick={createPlan} disabled={newPlan.titleBn.trim().length < 2}>তৈরি</Button>
                <Button size="sm" variant="ghost" onClick={() => setNewPlan(null)}>বাতিল</Button>
              </div>
            ) : (
              <Button size="sm" variant="secondary" onClick={() => setNewPlan({ titleBn: "", durationDays: 30 })}>
                <Plus className="size-3.5" aria-hidden /> নতুন প্ল্যান তৈরি করুন
              </Button>
            )}

            <div className="flex justify-between">
              <Button size="sm" variant="ghost" onClick={() => setStep(1)}><ArrowLeft className="size-3.5" aria-hidden /> পূর্ববর্তী</Button>
              <Button size="sm" onClick={() => setStep(3)} disabled={!planId}>পরবর্তী <ArrowRight className="size-3.5" aria-hidden /></Button>
            </div>
          </>
        ) : null}

        {/* STEP 3 ------------------------------------------------------------ */}
        {step === 3 ? (
          <>
            <StepTitle n={3} title="ইমপোর্ট মোড" hint="প্রতিস্থাপন করলে অতিরিক্ত নিশ্চিতকরণ লাগবে।" />
            <div className="grid gap-1.5 sm:grid-cols-2">
              {(Object.keys(MODE_HELP) as ImportMode[]).map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    if (key === "replace" && !window.confirm("পুরো প্ল্যানের সেশন প্রতিস্থাপন করবেন? বিদ্যমান দিনগুলো মুছে যাবে।")) return;
                    setMode(key);
                  }}
                  className={cn(
                    "rounded-lg border px-2.5 py-2 text-left transition-colors",
                    mode === key ? "border-violet-400 bg-violet-50 dark:border-violet-500/50 dark:bg-violet-500/10" : "border-[var(--border)] hover:bg-[var(--surface-muted)]",
                  )}
                >
                  <p className="text-[0.6875rem] font-semibold text-[var(--text)]">{MODE_LABELS[key]}</p>
                  <p className="mt-0.5 text-[0.5625rem] leading-relaxed text-[var(--text-muted)]">{MODE_HELP[key]}</p>
                </button>
              ))}
            </div>
            <label className="block max-w-xs">
              <span className="mb-0.5 block text-[0.5625rem] text-[var(--text-subtle)]">শুরুর তারিখ (দিন-নম্বর থেকে তারিখ বের করতে)</span>
              <Input type="date" value={startDate} onChange={(event) => setStartDate(event.target.value)} className="h-9 text-[0.75rem]" />
            </label>
            <div className="flex justify-between">
              <Button size="sm" variant="ghost" onClick={() => setStep(2)}><ArrowLeft className="size-3.5" aria-hidden /> পূর্ববর্তী</Button>
              <Button size="sm" onClick={() => setStep(4)}>পরবর্তী <ArrowRight className="size-3.5" aria-hidden /></Button>
            </div>
          </>
        ) : null}

        {/* STEP 4 ------------------------------------------------------------ */}
        {step === 4 ? (
          <>
            <StepTitle n={4} title="টেমপ্লেট ডাউনলোড" hint="টেমপ্লেটটি নির্বাচিত কোর্সের প্রকৃত বিষয় দিয়ে তৈরি — কলামের নাম বদলাবেন না।" />
            <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] p-2.5">
              <p className="text-[0.625rem] font-semibold text-[var(--text)]">কলাম</p>
              <code className="mt-0.5 block break-all text-[0.5625rem] text-[var(--text-muted)]">
                day, date, subject, topic, subtopic, minutes, slot, note
              </code>
              <p className="mt-1 text-[0.5625rem] leading-relaxed text-[var(--text-subtle)]">
                বাংলা ও ইংরেজি দুটো কলাম-নামই চলবে (যেমন <code>দিন</code>, <code>বিষয়</code>)। দিন না দিলে date থেকে
                দিন-নম্বর বের হবে, আর date না দিলে শুরুর তারিখ থেকে হিসাব হবে। যা বোঝা যাবে না, তা বাতিল হিসেবে দেখানো হবে — অনুমান করা হবে না।
              </p>
            </div>
            <div className="flex flex-wrap justify-between gap-1.5">
              <Button size="sm" variant="ghost" onClick={() => setStep(3)}><ArrowLeft className="size-3.5" aria-hidden /> পূর্ববর্তী</Button>
              <div className="flex gap-1.5">
                <a href={`/api/admin/routine-plans/import?courseId=${courseId}`} className="inline-flex">
                  <Button size="sm" variant="secondary" type="button">
                    <Download className="size-3.5" aria-hidden /> টেমপ্লেট (CSV)
                  </Button>
                </a>
                <Button size="sm" onClick={() => setStep(5)}>পরবর্তী <ArrowRight className="size-3.5" aria-hidden /></Button>
              </div>
            </div>
          </>
        ) : null}

        {/* STEP 5 ------------------------------------------------------------ */}
        {step === 5 ? (
          <>
            <StepTitle n={5} title="CSV আপলোড" hint="ড্র্যাগ করে ছাড়ুন বা ফাইল বেছে নিন (.csv, সর্বোচ্চ ২ MB)।" />
            <label
              onDragOver={(event) => {
                event.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(event) => {
                event.preventDefault();
                setDragging(false);
                const file = event.dataTransfer.files?.[0];
                if (file) readFile(file);
              }}
              className={cn(
                "flex cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed px-3 py-7 text-center transition-colors",
                dragging ? "border-violet-400 bg-violet-50 dark:bg-violet-500/10" : "border-[var(--border-strong)] hover:bg-[var(--surface-muted)]",
              )}
            >
              <FileSpreadsheet className="size-6 text-[var(--text-subtle)]" aria-hidden />
              <span className="text-[0.6875rem] font-semibold text-[var(--text)]">CSV ফাইল এখানে ছাড়ুন</span>
              <span className="text-[0.5625rem] text-[var(--text-subtle)]">অথবা ক্লিক করে বেছে নিন</span>
              <input
                type="file"
                accept=".csv,text/csv"
                className="sr-only"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) readFile(file);
                }}
              />
            </label>
            {fileName ? (
              <p className="flex items-center gap-1.5 text-[0.625rem] text-mint-700 dark:text-mint-400">
                <CheckCircle2 className="size-3" aria-hidden /> {fileName} · {(fileSize / 1024).toFixed(1)} KB
              </p>
            ) : null}
            <div className="flex justify-between">
              <Button size="sm" variant="ghost" onClick={() => setStep(4)}><ArrowLeft className="size-3.5" aria-hidden /> পূর্ববর্তী</Button>
              <Button size="sm" onClick={() => setStep(6)} disabled={!content}>
                পরবর্তী <ArrowRight className="size-3.5" aria-hidden />
              </Button>
            </div>
          </>
        ) : null}

        {/* STEP 6 ------------------------------------------------------------ */}
        {step === 6 ? (
          <>
            <StepTitle n={6} title="কলাম ম্যাপিং" hint="শনাক্ত করা কলামগুলো নিচে — অচেনা কলাম বাতিল হবে না, উপেক্ষা করা হবে।" />
            <div className="flex flex-wrap gap-1">
              {columns.map((column) => (
                <Badge key={column} tone="accent">{column}</Badge>
              ))}
            </div>
            <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
              <table className="w-full min-w-[36rem] text-[0.625rem]">
                <thead className="bg-[var(--surface-muted)] text-[0.5625rem] uppercase text-[var(--text-subtle)]">
                  <tr>
                    {["CSV কলাম", "যে ফিল্ডে যাবে", "আবশ্যক"].map((head) => (
                      <th key={head} className="px-2 py-1 text-left font-semibold">{head}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {columns.map((column) => {
                    const key = column.toLowerCase().replace(/\s+/g, "_");
                    const mapping = MAP_HINTS[key] ?? null;
                    return (
                      <tr key={column}>
                        <td className="px-2 py-1 font-medium text-[var(--text)]">{column}</td>
                        <td className="px-2 py-1 text-[var(--text-muted)]">{mapping?.field ?? "উপেক্ষিত"}</td>
                        <td className="px-2 py-1">
                          {mapping?.required ? <Badge tone="warning">হ্যাঁ</Badge> : <span className="text-[var(--text-subtle)]">—</span>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="flex justify-between">
              <Button size="sm" variant="ghost" onClick={() => setStep(5)}><ArrowLeft className="size-3.5" aria-hidden /> পূর্ববর্তী</Button>
              <Button size="sm" loading={busy} onClick={runDryRun}>
                <Upload className="size-3.5" aria-hidden /> যাচাই করে প্রিভিউ দেখুন
              </Button>
            </div>
          </>
        ) : null}

        {/* STEP 7 + 8 -------------------------------------------------------- */}
        {step === 7 && dryRun ? (
          <>
            <StepTitle n={7} title="ইমপোর্ট প্রিভিউ ও যাচাই" hint="সার্ভার যা যাচাই করেছে ঠিক তা-ই কমিটে হবে।" />
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
              <Stat label="মোট সারি" value={dryRun.total} />
              <Stat label="বৈধ" value={dryRun.valid} tone="success" />
              <Stat label="বাতিল" value={dryRun.rejected} tone={dryRun.rejected > 0 ? "danger" : undefined} />
              <Stat label="বাদ (আগেই আছে)" value={dryRun.skipped} />
              <Stat label="যোগ হবে" value={dryRun.toInsert} tone="success" />
              <Stat label="হালনাগাদ হবে" value={dryRun.toUpdate} />
              <Stat label="মোট সময়" value={0} hidden />
              {dryRun.dateRange ? (
                <div className="col-span-2 rounded-lg border border-[var(--border)] px-2 py-1">
                  <p className="text-[0.5rem] uppercase tracking-[0.06em] text-[var(--text-subtle)]">তারিখ পরিসর</p>
                  <p className="text-[0.625rem] font-semibold text-[var(--text)]">{dryRun.dateRange[0]} → {dryRun.dateRange[1]}</p>
                </div>
              ) : null}
            </div>

            <div className="max-h-64 overflow-auto rounded-lg border border-[var(--border)]">
              <table className="w-full min-w-[40rem] text-[0.625rem]">
                <thead className="sticky top-0 bg-[var(--surface-muted)] text-[0.5625rem] uppercase text-[var(--text-subtle)]">
                  <tr>
                    {["সারি", "তারিখ", "বিষয়", "টপিক", "প্রায়োরিটি", "স্লট", "সময়"].map((head) => (
                      <th key={head} className="px-2 py-1 text-left font-semibold">{head}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {dryRun.preview.map((row) => (
                    <tr key={`${row.row}-${row.date}`}>
                      <td className="px-2 py-0.5 tabular-nums text-[var(--text-subtle)]">{row.row}</td>
                      <td className="whitespace-nowrap px-2 py-0.5">{row.date}</td>
                      <td className="max-w-40 truncate px-2 py-0.5">{row.subject}</td>
                      <td className="max-w-40 truncate px-2 py-0.5">{row.topic}</td>
                      <td className="px-2 py-0.5">{row.priority ?? "—"}</td>
                      <td className="px-2 py-0.5">{row.slot}</td>
                      <td className="whitespace-nowrap px-2 py-0.5">{formatMinutes(row.minutes)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {dryRun.rejectedRows.length > 0 ? (
              <div className="rounded-lg border border-red-100 bg-red-50/70 p-2 dark:border-red-500/30 dark:bg-red-500/10">
                <p className="flex items-center gap-1 text-[0.625rem] font-bold text-red-700 dark:text-red-300">
                  <TriangleAlert className="size-3" aria-hidden /> বাতিল হওয়া সারি ({dryRun.rejected})
                </p>
                <ul className="mt-1 max-h-32 space-y-0.5 overflow-auto">
                  {dryRun.rejectedRows.slice(0, 60).map((item, index) => (
                    <li key={index} className="text-[0.5625rem] text-red-700 dark:text-red-300">
                      সারি {item.row} · {item.field}: {item.message}
                    </li>
                  ))}
                </ul>
                <p className="mt-1 text-[0.5rem] text-red-700/80 dark:text-red-300/80">
                  বাতিল সারি কখনো নীরবে বাদ পড়ে না — ফাইল ঠিক করে আবার আপলোড করুন।
                </p>
              </div>
            ) : null}

            {dryRun.missingSubjects.length > 0 || dryRun.missingTopics.length > 0 ? (
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-2 text-[0.5625rem] text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
                {dryRun.missingSubjects.length > 0 ? (
                  <p>সিলেবাসে নেই এমন বিষয়: {dryRun.missingSubjects.join(", ")}</p>
                ) : null}
                {dryRun.missingTopics.length > 0 ? (
                  <p className="mt-0.5">সিলেবাসে নেই এমন টপিক: {dryRun.missingTopics.slice(0, 8).join(", ")}</p>
                ) : null}
              </div>
            ) : null}

            <div className="flex flex-wrap justify-between gap-1.5">
              <Button size="sm" variant="ghost" onClick={() => setStep(6)}><ArrowLeft className="size-3.5" aria-hidden /> পূর্ববর্তী</Button>
              <Button size="sm" loading={busy} onClick={() => setStep(8)} disabled={dryRun.toInsert + dryRun.toUpdate === 0}>
                ইমপোর্ট নিশ্চিত করুন <ArrowRight className="size-3.5" aria-hidden />
              </Button>
            </div>
          </>
        ) : null}

        {/* STEP 8/9 ---------------------------------------------------------- */}
        {step === 8 && dryRun ? (
          <>
            <StepTitle n={8} title="নিশ্চিত করুন" hint="ইমপোর্ট ড্রাফট হিসেবে যাবে — প্রকাশ আলাদা ধাপ।" />
            <ul className="space-y-0.5 text-[0.625rem] text-[var(--text-muted)]">
              <li>কোর্স: <strong className="text-[var(--text)]">{course?.title_bn}</strong></li>
              <li>প্ল্যান: <strong className="text-[var(--text)]">{plan?.title_bn}</strong></li>
              <li>মোড: <strong className="text-[var(--text)]">{MODE_LABELS[mode]}</strong></li>
              <li>যোগ হবে: <strong className="text-[var(--text)]">{dryRun.toInsert}</strong> · হালনাগাদ: <strong className="text-[var(--text)]">{dryRun.toUpdate}</strong> · বাতিল: <strong className="text-[var(--text)]">{dryRun.rejected}</strong></li>
            </ul>
            <div className="flex flex-wrap justify-between gap-1.5">
              <Button size="sm" variant="ghost" onClick={() => setStep(7)}><ArrowLeft className="size-3.5" aria-hidden /> পূর্ববর্তী</Button>
              <Button size="sm" loading={busy} onClick={commit}>
                <Upload className="size-3.5" aria-hidden /> এখন ইমপোর্ট করুন
              </Button>
            </div>
          </>
        ) : null}

        {step === 9 && result ? (
          <>
            <StepTitle n={9} title="ইমপোর্ট সম্পন্ন" hint="সব নতুন সেশন ড্রাফট — প্রকাশ করার আগে শিক্ষার্থীরা দেখবে না।" />
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
              <Stat label="যোগ হয়েছে" value={result.inserted} tone="success" />
              <Stat label="হালনাগাদ" value={result.updated} />
              <Stat label="বাতিল" value={result.rejected} tone={result.rejected > 0 ? "danger" : undefined} />
              <Stat label="বাদ" value={result.skipped} />
            </div>
            <div className="flex justify-end gap-1.5">
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  setContent("");
                  setDryRun(null);
                  setResult(null);
                  setFileName("");
                  setStep(5);
                }}
              >
                আরেকটি ফাইল
              </Button>
              <Button size="sm" onClick={onImported}>দিনভিত্তিক ভিউ দেখুন</Button>
            </div>
          </>
        ) : null}

        {busy && step !== 6 && step !== 7 && step !== 8 ? (
          <p className="flex items-center gap-1.5 text-[0.625rem] text-[var(--text-muted)]">
            <Loader2 className="size-3 animate-spin" aria-hidden /> কাজ চলছে…
          </p>
        ) : null}
      </div>
    </div>
  );
}

/** Column → field mapping the wizard shows. Mirrors `ALIASES` in routines/parse. */
const MAP_HINTS: Record<string, { field: string; required: boolean }> = {
  day: { field: "দিন নম্বর", required: false },
  "দিন": { field: "দিন নম্বর", required: false },
  date: { field: "তারিখ", required: false },
  "তারিখ": { field: "তারিখ", required: false },
  subject: { field: "বিষয়", required: true },
  "বিষয়": { field: "বিষয়", required: true },
  topic: { field: "টপিক", required: false },
  "টপিক": { field: "টপিক", required: false },
  subtopic: { field: "সাবটপিক", required: false },
  minutes: { field: "সময় (মিনিট)", required: false },
  slot: { field: "স্লট", required: false },
  note: { field: "নির্দেশনা", required: false },
};

function StepTitle({ n, title, hint }: { n: number; title: string; hint: string }) {
  return (
    <div>
      <p className="text-[0.8125rem] font-bold text-[var(--text)]">
        <span className="mr-1 text-violet-600 dark:text-violet-400">{n}.</span>{title}
      </p>
      <p className="mt-0.5 text-[0.625rem] leading-relaxed text-[var(--text-muted)]">{hint}</p>
    </div>
  );
}

function Stat({ label, value, tone, hidden }: { label: string; value: number; tone?: "success" | "danger"; hidden?: boolean }) {
  if (hidden) return null;
  return (
    <div className="rounded-lg border border-[var(--border)] px-2 py-1">
      <p className="text-[0.5rem] uppercase tracking-[0.06em] text-[var(--text-subtle)]">{label}</p>
      <p
        className={cn(
          "text-[0.8125rem] font-bold tabular-nums",
          tone === "success" ? "text-mint-700 dark:text-mint-400"
            : tone === "danger" ? "text-red-600 dark:text-red-400"
            : "text-[var(--text)]",
        )}
      >
        {value.toLocaleString("bn-BD")}
      </p>
    </div>
  );
}
