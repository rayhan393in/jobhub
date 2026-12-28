"use client";

import * as React from "react";
import { AlertTriangle, BadgeCheck, ClipboardList, Database, RefreshCcw, Sparkles, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { formatNumber } from "@/lib/format";

type Choice = { id: string; title_bn: string };
type Topic = Choice & { subject_id: string };
type Subtopic = Choice & { topic_id: string };
type Section = { subject_id: string; topic_ids: string[]; subtopic_ids: string[]; count: number; previous_max: number; hard_count: number };
type Pool = { scope?: string; subject_id?: string; requested?: number; available: number; ready: number; unreviewed: number; previous_hard: number; previous_easy: number; editorial_hard: number; editorial_easy: number };
type Inventory = { mode: "manual" | "automatic"; sections?: Pool[]; scopes?: Pool[] };
type Question = { id: string; subject_id?: string | null; topic_id?: string | null; subtopic_id?: string | null; statement: string; statement_bn: string | null; option_a: string; option_b: string; option_c: string; option_d: string; correct_option: number; explanation: string; exam_name: string | null; source_title: string | null; source_class: string; difficulty_class: string; today?: boolean };
type Preview = { valid: boolean; items?: Question[]; reviewed_available?: number; reason?: string; editable?: boolean; status?: string; schedule_id?: string };
type Validation = { valid: boolean; reasons: string[]; count?: number; publication_enabled?: boolean; published?: boolean; status?: string };
type DraftSchedule = { id: string; title_bn: string; starts_at: string; status?: string; lifecycle_version?: number };

const validationLabels: Record<string, string> = {
  draft_locked: "পরীক্ষার সময় শুরু হয়েছে, ড্রাফট বন্ধ, বা অংশগ্রহণ শুরু হয়েছে।",
  paper_count: "ড্রাফটে ঠিক একটি প্রশ্নপত্র নেই।",
  not_advanced: "এটি এখনো অ্যাডভান্সড বিল্ডারের প্রশ্নপত্র হিসেবে সংরক্ষিত হয়নি — আগে ড্রাফটে সংরক্ষণ করুন।",
  incomplete_or_duplicate: "১০০টি আলাদা প্রশ্ন নেই।",
  ineligible_question: "এক বা একাধিক প্রশ্ন অযোগ্য বা অপ্রকাশিত।",
  review_required: "এক বা একাধিক প্রশ্নের উৎস বা কঠিনতার রিভিউ পুরোনো বা অনুপস্থিত।",
  automatic_source_quota: "স্বয়ংক্রিয় উৎসের অনুপাত পূরণ হচ্ছে না।",
  outside_routine_scope: "এক বা একাধিক প্রশ্ন বর্তমান প্রকাশিত রুটিনের বাইরে।",
  invalid_sections: "ম্যানুয়াল বিভাগের বিষয় বা টপিকের তথ্য সঠিক নয়।",
  manual_section_mismatch: "কোনো বিভাগের সংখ্যা বা বরাদ্দ মিলছে না।",
  outside_manual_scope: "এক বা একাধিক প্রশ্ন নির্বাচিত বিভাগের বাইরে।",
};

const initial: Section[] = [30, 30, 40].map((count) => ({
  subject_id: "",
  topic_ids: [],
  subtopic_ids: [],
  count,
  previous_max: Math.floor(count * 0.6),
  hard_count: Math.round(count * 0.7),
}));

const selectClass = "w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 text-sm text-[var(--text)] focus:border-[var(--brand)] focus:outline-none";

function selected(event: React.ChangeEvent<HTMLSelectElement>) {
  return Array.from(event.currentTarget.selectedOptions, (option) => option.value);
}

function defaultFutureExamDate(): string {
  const now = new Date();
  const dhakaHour = Number(new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Dhaka", hour: "numeric", hour12: false }).format(now));
  const target = dhakaHour >= 18 ? new Date(now.getTime() + 24 * 60 * 60 * 1000) : now;
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka", year: "numeric", month: "2-digit", day: "2-digit" }).format(target);
}

export function AdvancedBuilder({ courseId, planId }: { courseId: string; planId: string | null }) {
  const [mode, setMode] = React.useState<"automatic" | "manual">("automatic");
  const [date, setDate] = React.useState(defaultFutureExamDate);
  const [taxonomy, setTaxonomy] = React.useState<{ subjects: Choice[]; topics: Topic[]; subtopics: Subtopic[] }>({ subjects: [], topics: [], subtopics: [] });
  const [sections, setSections] = React.useState(initial);
  const [sourceUnits, setSourceUnits] = React.useState<Array<"count" | "percent">>(["count", "count", "count"]);
  const [sourcePercent, setSourcePercent] = React.useState([60, 60, 60]);
  const [inventory, setInventory] = React.useState<Inventory | null>(null);
  const [validation, setValidation] = React.useState<Validation | null>(null);
  const [preview, setPreview] = React.useState<Preview | null>(null);
  const [drafts, setDrafts] = React.useState<DraftSchedule[]>([]);
  const [draftId, setDraftId] = React.useState("");
  const [saved, setSaved] = React.useState("");
  const [paperScheduleId, setPaperScheduleId] = React.useState("");
  const [replacing, setReplacing] = React.useState("");
  const [alternatives, setAlternatives] = React.useState<Question[]>([]);
  const [error, setError] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const revision = React.useRef(0);
  const regenerationKey = React.useRef<string | null>(null);

  function invalidate() {
    regenerationKey.current = null;
    revision.current += 1;
    setBusy(false);
    setInventory(null);
    setPreview(null);
    setSaved("");
    setPaperScheduleId("");
    setReplacing("");
    setAlternatives([]);
    setValidation(null);
  }

  React.useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/admin/exam-builder?courseId=${encodeURIComponent(courseId)}`, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("বিষয় ও টপিক লোড হয়নি।");
        return response.json();
      })
      .then((value) => {
        setTaxonomy(value);
        setSections(initial);
        setInventory(null);
        setPreview(null);
      })
      .catch((caught) => {
        if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : "তথ্য লোড হয়নি।");
      });
    return () => controller.abort();
  }, [courseId]);

  React.useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ courseId, date, ...(planId ? { planId } : {}) });
    fetch(`/api/admin/exam-builder/drafts?${params}`, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("ড্রাফট লোড হয়নি।");
        return response.json();
      })
      .then((data) => {
        const list: DraftSchedule[] = data.drafts ?? [];
        setDrafts(list);
        setDraftId(list[0]?.id ?? "");
      })
      .catch((caught) => {
        if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : "ড্রাফট লোড হয়নি।");
      });
    return () => controller.abort();
  }, [courseId, planId, date]);

  function change(index: number, patch: Partial<Section>) {
    setSections((current) => current.map((section, i) => (i === index ? { ...section, ...patch } : section)));
    invalidate();
  }

  async function check(action: "inventory" | "preview" | "save" | "create" | "regenerate" | "publish") {
    const currentRevision = ++revision.current;
    const effectiveAction = action === "save" && !draftId ? "create" : action === "create" && draftId ? "save" : action;
    if (effectiveAction === "regenerate" && !regenerationKey.current) regenerationKey.current = crypto.randomUUID();
    setBusy(true);
    setError("");
    setSaved("");
    setValidation(null);
    if (effectiveAction === "inventory") setInventory(null);
    else if (effectiveAction === "preview") setPreview(null);
    try {
      let targetScheduleId = draftId || paperScheduleId;
      if ((effectiveAction === "regenerate" || effectiveAction === "publish") && !targetScheduleId) {
        const createRes = await fetch("/api/admin/exam-builder", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ courseId, planId, date, sections: mode === "manual" ? sections : null, action: "create" }),
        });
        const created = await createRes.json();
        if (!createRes.ok) throw new Error(created.error ?? "ড্রাফট তৈরি করা যায়নি।");
        if (!created.valid) {
          if (currentRevision === revision.current) setPreview(created);
          return;
        }
        targetScheduleId = created.schedule_id;
        setDraftId(created.schedule_id);
        setPaperScheduleId(created.schedule_id);
        setDrafts((current) =>
          current.some((d) => d.id === created.schedule_id)
            ? current
            : [...current, { id: created.schedule_id, title_bn: `দৈনিক লাইভ পরীক্ষা — ${date}`, starts_at: `${date}T18:00:00+06:00`, status: "draft", lifecycle_version: 2 }]
        );
      }

      if (effectiveAction === "publish") {
        const selectedDraft = drafts.find((d) => d.id === targetScheduleId);
        if (preview?.valid && (!paperScheduleId || selectedDraft?.lifecycle_version !== 2)) {
          const saveRes = await fetch("/api/admin/exam-builder", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ courseId, planId, date, sections: mode === "manual" ? sections : null, action: "save", scheduleId: targetScheduleId }),
          });
          const saveVal = await saveRes.json();
          if (!saveRes.ok) throw new Error(saveVal.error ?? "ড্রাফট সংরক্ষণ করা যায়নি।");
          if (!saveVal.valid) {
            if (currentRevision === revision.current) setPreview(saveVal);
            return;
          }
        }
      }

      const response = await fetch("/api/admin/exam-builder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          courseId,
          planId,
          date,
          sections: mode === "manual" ? sections : null,
          action: effectiveAction,
          ...(effectiveAction === "save" || effectiveAction === "regenerate" || effectiveAction === "publish" ? { scheduleId: targetScheduleId } : {}),
          ...(effectiveAction === "regenerate" ? { requestKey: regenerationKey.current } : {}),
        }),
      });
      const value = await response.json();
      if (!response.ok) throw new Error(value.error ?? "প্রশ্ন যাচাই করা যায়নি।");
      if (currentRevision !== revision.current) return;
      if (effectiveAction === "inventory") {
        setInventory(value);
      } else if (effectiveAction === "preview") {
        setPreview(value);
        setPaperScheduleId("");
        setReplacing("");
      } else if (effectiveAction === "publish") {
        setValidation(value);
        if (value.published) {
          if (value.preview) setPreview({ ...value.preview, editable: true });
          setPaperScheduleId(value.schedule_id);
          setDrafts((current) => current.map((d) => (d.id === value.schedule_id ? { ...d, status: "published", lifecycle_version: 2 } : d)));
          setSaved("পরীক্ষাটি সফলভাবে অনুমোদিত ও প্রকাশিত হয়েছে (শুরুর আগ পর্যন্ত সম্পাদনাযোগ্য, শুরুর মুহূর্তে ফ্রোজেন হবে)।");
        }
      } else if (value.valid) {
        if (effectiveAction === "regenerate") regenerationKey.current = null;
        setPreview({ ...value.preview, editable: true, status: "draft" });
        setPaperScheduleId(value.schedule_id);
        setReplacing("");
        setDraftId(value.schedule_id);
        setDrafts((current) =>
          current.some((d) => d.id === value.schedule_id)
            ? current.map((d) => (d.id === value.schedule_id ? { ...d, status: "draft", lifecycle_version: 2 } : d))
            : [...current, { id: value.schedule_id, title_bn: `দৈনিক লাইভ পরীক্ষা — ${date}`, starts_at: `${date}T18:00:00+06:00`, status: "draft", lifecycle_version: 2 }]
        );
        setSaved(value.unchanged ? "এই প্রশ্নপত্র ইতিমধ্যে ড্রাফটে সংরক্ষিত আছে।" : "১০০টি প্রশ্ন সফলভাবে ড্রাফটে সংরক্ষিত হয়েছে।");
      } else {
        setPreview(value);
      }
    } catch (caught) {
      if (currentRevision === revision.current) setError(caught instanceof Error ? caught.message : "প্রশ্ন যাচাই করা যায়নি।");
    } finally {
      if (currentRevision === revision.current) setBusy(false);
    }
  }

  async function openDraft() {
    if (!draftId) return;
    const current = ++revision.current;
    setBusy(true);
    setError("");
    setSaved("");
    setReplacing("");
    setValidation(null);
    try {
      const response = await fetch(`/api/admin/exam-builder/paper?${new URLSearchParams({ scheduleId: draftId })}`, { cache: "no-store" });
      const value = await response.json();
      if (!response.ok) throw new Error(value.error ?? "ড্রাফট পড়া যায়নি।");
      if (current === revision.current) {
        setPreview(value);
        setPaperScheduleId(draftId);
      }
    } catch (caught) {
      if (current === revision.current) setError(caught instanceof Error ? caught.message : "ড্রাফট পড়া যায়নি।");
    } finally {
      if (current === revision.current) setBusy(false);
    }
  }

  async function validateDraft() {
    const targetId = paperScheduleId || draftId;
    if (!targetId) return;
    const current = ++revision.current;
    setBusy(true);
    setError("");
    setValidation(null);
    try {
      const response = await fetch(`/api/admin/exam-builder/paper?${new URLSearchParams({ scheduleId: targetId, validate: "1" })}`, { cache: "no-store" });
      const value = await response.json();
      if (!response.ok) throw new Error(value.error ?? "ড্রাফট যাচাই করা যায়নি।");
      if (current === revision.current) setValidation(value);
    } catch (caught) {
      if (current === revision.current) setError(caught instanceof Error ? caught.message : "ড্রাফট যাচাই করা যায়নি।");
    } finally {
      if (current === revision.current) setBusy(false);
    }
  }

  async function ensureSavedSchedule(): Promise<string | null> {
    if (paperScheduleId) return paperScheduleId;
    const targetAction = draftId ? "save" : "create";
    const res = await fetch("/api/admin/exam-builder", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        courseId,
        planId,
        date,
        sections: mode === "manual" ? sections : null,
        action: targetAction,
        ...(draftId ? { scheduleId: draftId } : {}),
      }),
    });
    const val = await res.json();
    if (!res.ok || !val.valid) {
      throw new Error(val.error ?? "প্রশ্ন পরিবর্তনের আগে ড্রাফট সংরক্ষণ করা যায়নি।");
    }
    setPaperScheduleId(val.schedule_id);
    setDraftId(val.schedule_id);
    return val.schedule_id as string;
  }

  async function findAlternatives(questionId: string) {
    const current = ++revision.current;
    setBusy(true);
    setError("");
    setReplacing(questionId);
    setAlternatives([]);
    try {
      const schedId = await ensureSavedSchedule();
      if (!schedId) return;
      const response = await fetch(`/api/admin/exam-builder/paper?${new URLSearchParams({ scheduleId: schedId, questionId })}`, { cache: "no-store" });
      const value = await response.json();
      if (!response.ok) throw new Error(value.error ?? "বিকল্প পাওয়া যায়নি।");
      if (current === revision.current) setAlternatives(value.items ?? []);
    } catch (caught) {
      if (current === revision.current) setError(caught instanceof Error ? caught.message : "বিকল্প পাওয়া যায়নি।");
    } finally {
      if (current === revision.current) setBusy(false);
    }
  }

  async function replaceQuestion(oldQuestionId: string, newQuestionId: string) {
    const current = ++revision.current;
    setBusy(true);
    setError("");
    setSaved("");
    setValidation(null);
    try {
      const schedId = await ensureSavedSchedule();
      if (!schedId) return;
      const response = await fetch("/api/admin/exam-builder/paper", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scheduleId: schedId, oldQuestionId, newQuestionId }),
      });
      const value = await response.json();
      if (!response.ok) throw new Error(value.error ?? "প্রশ্ন বদলানো যায়নি।");
      if (current === revision.current) {
        setPreview(value);
        setReplacing("");
        setAlternatives([]);
        setSaved("প্রশ্ন প্রতিস্থাপন করে ড্রাফটে সংরক্ষণ করা হয়েছে (মোট ১০০টি অক্ষুণ্ণ)।");
      }
    } catch (caught) {
      if (current === revision.current) setError(caught instanceof Error ? caught.message : "প্রশ্ন বদলানো যায়নি।");
    } finally {
      if (current === revision.current) setBusy(false);
    }
  }

  async function removeAndAutoReplaceQuestion(questionId: string) {
    const current = ++revision.current;
    setBusy(true);
    setError("");
    setSaved("");
    setValidation(null);
    try {
      const schedId = await ensureSavedSchedule();
      if (!schedId) return;
      const candRes = await fetch(`/api/admin/exam-builder/paper?${new URLSearchParams({ scheduleId: schedId, questionId })}`, { cache: "no-store" });
      const candVal = await candRes.json();
      if (!candRes.ok) throw new Error(candVal.error ?? "বিকল্প পাওয়া যায়নি।");
      const firstCandidate: Question | undefined = (candVal.items ?? [])[0];
      if (!firstCandidate) {
        throw new Error("এই প্রশ্নের সমমর্যাদার (একই বিষয়/উৎস/কঠিনতা) কোনো অতিরিক্ত প্রশ্ন না থাকায় ১০০ প্রশ্ন অক্ষুণ্ণ রেখে অপসারণ করা যাচ্ছে না।");
      }
      const response = await fetch("/api/admin/exam-builder/paper", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scheduleId: schedId, oldQuestionId: questionId, newQuestionId: firstCandidate.id }),
      });
      const value = await response.json();
      if (!response.ok) throw new Error(value.error ?? "প্রশ্ন অপসারণ ও প্রতিস্থাপন করা যায়নি।");
      if (current === revision.current) {
        setPreview(value);
        setReplacing("");
        setAlternatives([]);
        setSaved("প্রশ্নটি অপসারণ করে একই পরিধি ও মানের নতুন প্রশ্ন দ্বারা প্রতিস্থাপন করা হয়েছে (১০০টি প্রশ্ন অক্ষুণ্ণ)।");
      }
    } catch (caught) {
      if (current === revision.current) setError(caught instanceof Error ? caught.message : "প্রশ্ন অপসারণ করা যায়নি।");
    } finally {
      if (current === revision.current) setBusy(false);
    }
  }

  const total = sections.reduce((sum, section) => sum + section.count, 0);
  const manualValid =
    total === 100 &&
    sections.every((s) => s.subject_id && s.count > 0 && s.previous_max <= s.count && s.hard_count <= s.count) &&
    new Set(sections.map((s) => s.subject_id)).size === 3;
  const pools = inventory?.mode === "automatic" ? inventory.scopes ?? [] : inventory?.sections ?? [];
  const activeDraft = drafts.find((d) => d.id === (paperScheduleId || draftId));

  return (
    <section className="space-y-4 rounded-2xl border border-[var(--brand)]/25 bg-[var(--surface)] p-4 shadow-sm sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[var(--border)] pb-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-bold text-[var(--text)]">অ্যাডভান্সড পরীক্ষা বিল্ডার</h2>
            <span className="rounded-full bg-[var(--brand-soft)] px-2.5 py-0.5 text-xs font-semibold text-[var(--brand)]">
              স্বয়ংক্রিয় ও ম্যানুয়াল · ১০০ প্রশ্ন
            </span>
          </div>
          <p className="mt-1 text-sm text-[var(--text-muted)]">
            প্রশ্নব্যাংকের যাচাইকৃত উৎস (Previous / Editorial) ও কঠিনতা (Hard / Easy) অনুযায়ী ১০০ প্রশ্নের প্রশ্নপত্র প্রিভিউ, প্রতিস্থাপন, ড্রাফট সংরক্ষণ ও অনুমোদন/প্রকাশ করুন।
          </p>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        {(
          [
            ["automatic", "স্বয়ংক্রিয় দৈনিক পরীক্ষা (রুটিনভিত্তিক)", "আজকের প্রকাশিত রুটিনের টপিক/সাবটপিক অগ্রাধিকার, ঘাটতিতে পূর্ববর্তী কভারকৃত রুটিন", Sparkles],
            ["manual", "ম্যানুয়াল লাইভ পরীক্ষা (৩ বিষয়)", "তিনটি ভিন্ন বিষয়ে টপিক, সাবটপিক, উৎস ও কঠিনতার লক্ষ্য নির্ধারণ", ClipboardList],
          ] as const
        ).map(([key, title, description, Icon]) => (
          <button
            type="button"
            key={key}
            onClick={() => {
              setMode(key);
              invalidate();
              setError("");
            }}
            aria-pressed={mode === key}
            className={cn(
              "flex items-center gap-3 rounded-xl border p-4 text-left transition",
              mode === key
                ? "border-[var(--brand)] bg-[var(--brand-soft)] shadow-xs"
                : "border-[var(--border)] bg-[var(--surface)] hover:border-[var(--brand)]/50"
            )}
          >
            <Icon className="size-6 shrink-0 text-[var(--brand)]" aria-hidden />
            <span>
              <b className="block text-sm text-[var(--text)]">{title}</b>
              <span className="text-xs text-[var(--text-muted)]">{description}</span>
            </span>
          </button>
        ))}
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-sm font-semibold text-[var(--text)]">
          পরীক্ষার তারিখ
          <input
            type="date"
            value={date}
            onChange={(e) => {
              setDate(e.target.value);
              invalidate();
            }}
            className={cn(selectClass, "mt-1")}
          />
        </label>
        <label className="block text-sm font-semibold text-[var(--text)]">
          এই দিনের নির্ধারিত পরীক্ষা / ড্রাফট
          <select
            value={draftId}
            onChange={(e) => {
              setDraftId(e.target.value);
              regenerationKey.current = null;
              setSaved("");
              setPaperScheduleId("");
              setReplacing("");
              setValidation(null);
            }}
            className={cn(selectClass, "mt-1")}
          >
            <option value="">{drafts.length === 0 ? "নতুন ড্রাফট তৈরি হবে" : "ড্রাফট / পরীক্ষা বাছুন"}</option>
            {drafts.map((draft) => (
              <option key={draft.id} value={draft.id}>
                {draft.title_bn} · {draft.status === "published" ? "প্রকাশিত" : "ড্রাফট"} ·{" "}
                {new Date(draft.starts_at).toLocaleString("bn-BD", { timeZone: "Asia/Dhaka" })}
              </option>
            ))}
          </select>
        </label>
      </div>

      {mode === "automatic" ? (
        <div className="rounded-xl border border-[var(--brand)]/20 bg-[var(--brand-soft)]/50 p-3 text-sm text-[var(--text-muted)]">
          <b className="text-[var(--text)]">স্বয়ংক্রিয় নির্বাচন নীতি:</b> নির্বাচিত প্ল্যানের এই দিনের প্রকাশিত রুটিনের টপিক ও সাবটপিক প্রথমে নেওয়া হবে; ১০০ পূরণে ঘাটতি থাকলে কেবল পূর্ববর্তী দিনগুলোর কভারকৃত রুটিন থেকে কম ব্যবহৃত টপিক অগ্রাধিকার পাবে। সম্পর্কহীন কোনো টপিক কখনোই নেওয়া হবে না।{" "}
          <b>Previous সর্বোচ্চ ৬০% (≤৬০টি), Editorial ন্যূনতম ৪০% (≥৪০টি)</b> এবং <b>লক্ষ্য ৭০টি Hard / ৩০টি Easy</b>।
        </div>
      ) : (
        <div className="space-y-2.5">
          {sections.map((section, index) => {
            const topics = taxonomy.topics.filter((t) => t.subject_id === section.subject_id);
            const subtopics = taxonomy.subtopics.filter(
              (s) => topics.some((t) => t.id === s.topic_id) && (!section.topic_ids.length || section.topic_ids.includes(s.topic_id))
            );
            return (
              <details key={index} open className="rounded-xl border border-[var(--border)] bg-[var(--surface-sunken)] p-3.5">
                <summary className="cursor-pointer font-semibold text-[var(--text)]">
                  বিভাগ {formatNumber(index + 1)} · {taxonomy.subjects.find((s) => s.id === section.subject_id)?.title_bn ?? "বিষয় নির্বাচন করুন"} ·{" "}
                  {formatNumber(section.count)}টি প্রশ্ন
                </summary>
                <div className="mt-3 grid gap-3 md:grid-cols-3">
                  <label className="text-xs font-semibold">
                    বিষয়
                    <select
                      className={cn(selectClass, "mt-1")}
                      value={section.subject_id}
                      onChange={(e) => change(index, { subject_id: e.target.value, topic_ids: [], subtopic_ids: [] })}
                    >
                      <option value="">বিষয় বাছুন</option>
                      {taxonomy.subjects.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.title_bn}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="text-xs font-semibold">
                    টপিক (একাধিক বাছাইযোগ্য)
                    <select
                      multiple
                      className={cn(selectClass, "mt-1 min-h-24")}
                      value={section.topic_ids}
                      onChange={(e) => change(index, { topic_ids: selected(e), subtopic_ids: [] })}
                    >
                      {topics.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.title_bn}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="text-xs font-semibold">
                    সাবটপিক (একাধিক বাছাইযোগ্য)
                    <select
                      multiple
                      className={cn(selectClass, "mt-1 min-h-24")}
                      value={section.subtopic_ids}
                      onChange={(e) => change(index, { subtopic_ids: selected(e) })}
                    >
                      {subtopics.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.title_bn}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="text-xs font-semibold">
                    প্রশ্ন সংখ্যা
                    <input
                      type="number"
                      min={1}
                      max={100}
                      className={cn(selectClass, "mt-1")}
                      value={section.count}
                      onChange={(e) => {
                        const count = Number(e.target.value);
                        change(index, {
                          count,
                          ...(sourceUnits[index] === "percent" ? { previous_max: Math.floor((count * sourcePercent[index]) / 100) } : {}),
                        });
                      }}
                    />
                  </label>
                  <label className="text-xs font-semibold">
                    Previous সর্বোচ্চ{" "}
                    <select
                      className="ml-1 rounded border border-[var(--border)] bg-[var(--surface)] px-1 py-0.5"
                      value={sourceUnits[index]}
                      onChange={(e) => {
                        const unit = e.target.value as "count" | "percent";
                        setSourceUnits((old) => old.map((v, i) => (i === index ? unit : v)));
                        if (unit === "percent") {
                          const percent = section.count > 0 ? Math.round((section.previous_max * 100) / section.count) : 0;
                          setSourcePercent((old) => old.map((v, i) => (i === index ? percent : v)));
                          change(index, { previous_max: Math.floor((section.count * percent) / 100) });
                        } else invalidate();
                      }}
                    >
                      <option value="count">সংখ্যা</option>
                      <option value="percent">শতাংশ</option>
                    </select>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      className={cn(selectClass, "mt-1")}
                      value={sourceUnits[index] === "percent" ? sourcePercent[index] : section.previous_max}
                      onChange={(e) => {
                        const value = Number(e.target.value);
                        if (sourceUnits[index] === "percent") {
                          setSourcePercent((old) => old.map((v, i) => (i === index ? value : v)));
                          change(index, { previous_max: Math.floor((section.count * value) / 100) });
                        } else change(index, { previous_max: value });
                      }}
                    />
                  </label>
                  <label className="text-xs font-semibold">
                    Hard লক্ষ্য (সংখ্যা)
                    <input
                      type="number"
                      min={0}
                      max={100}
                      className={cn(selectClass, "mt-1")}
                      value={section.hard_count}
                      onChange={(e) => change(index, { hard_count: Number(e.target.value) })}
                    />
                  </label>
                </div>
                <p className="mt-2 text-xs text-[var(--text-muted)]">
                  টপিক না বাছলে পুরো বিষয়; সাবটপিক না বাছলে নির্বাচিত টপিকের সব প্রশ্ন। Previous সর্বোচ্চ {formatNumber(section.previous_max)}টি, ন্যূনতম Editorial{" "}
                  {formatNumber(Math.max(0, section.count - section.previous_max))}টি। Hard লক্ষ্য: {formatNumber(section.hard_count)}টি, Easy লক্ষ্য:{" "}
                  {formatNumber(Math.max(0, section.count - section.hard_count))}টি।
                </p>
              </details>
            );
          })}
          <p className={cn("text-sm font-semibold", manualValid ? "text-green-700" : "text-amber-700")}>
            মোট বরাদ্দ: {formatNumber(total)} / ১০০ · তিনটি ভিন্ন বিষয় প্রয়োজন
          </p>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2.5">
        <Button
          size="sm"
          onClick={() => void check("inventory")}
          disabled={busy || !date || (mode === "automatic" ? !planId : !manualValid)}
        >
          <Database className="size-4" aria-hidden /> প্রাপ্যতা যাচাই
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() => void check("preview")}
          disabled={busy || !date || (mode === "automatic" ? !planId : !manualValid)}
        >
          <ClipboardList className="size-4" aria-hidden /> ১০০ প্রশ্নের প্রিভিউ তৈরি
        </Button>
        {draftId ? (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void openDraft()}>
            সংরক্ষিত প্রশ্নপত্র দেখুন
          </Button>
        ) : null}
        <span className="text-xs text-[var(--text-muted)]">
          পরীক্ষার সময়সূচি: সন্ধ্যা ৬:০০–রাত ৯:৩০ (বাংলাদেশ), পূর্ণ সময় ৬০ মিনিট, ফলাফল প্রকাশ রাত ১০:৩০।
        </span>
      </div>

      {error ? (
        <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm font-medium text-red-700">
          {error}
        </p>
      ) : null}

      {inventory ? (
        <div className="space-y-2 rounded-xl border border-[var(--border)] bg-[var(--surface-sunken)] p-3.5">
          <h3 className="font-semibold text-[var(--text)]">প্রশ্নব্যাংকের প্রাপ্যতা ও বণ্টন</h3>
          {pools.length === 0 ? (
            <p className="text-sm">নির্বাচিত রুটিনে কোনো প্রশ্ন পাওয়া যায়নি।</p>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2">
              {pools.map((pool, index) => (
                <div key={pool.scope ?? pool.subject_id} className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-2.5 text-sm">
                  <b>
                    {pool.scope === "today"
                      ? "এই দিনের রুটিন পরিধি"
                      : pool.scope === "earlier"
                        ? "আগের কভারকৃত রুটিন পরিধি"
                        : taxonomy.subjects.find((s) => s.id === pool.subject_id)?.title_bn ?? `বিষয় ${index + 1}`}
                  </b>
                  : মোট {formatNumber(pool.available)}টি · প্রস্তুত (পর্যালোচিত) {formatNumber(pool.ready)}টি · অপর্যালোচিত{" "}
                  {formatNumber(pool.unreviewed)}টি
                  <p className="mt-1 text-xs text-[var(--text-muted)]">
                    Previous Hard/Easy: {formatNumber(pool.previous_hard)} / {formatNumber(pool.previous_easy)} · Editorial Hard/Easy:{" "}
                    {formatNumber(pool.editorial_hard)} / {formatNumber(pool.editorial_easy)}
                  </p>
                </div>
              ))}
            </div>
          )}
          <p className="flex gap-2 text-xs text-amber-700">
            <AlertTriangle className="size-4 shrink-0" aria-hidden />
            অপর্যালোচিত বা অনুপস্থিত উৎসের প্রশ্ন কখনোই অনুমান করে শ্রেণিবিন্যাস করা হয় না।
          </p>
        </div>
      ) : null}

      {saved ? (
        <p role="status" className="rounded-xl border border-green-200 bg-green-50 p-3 text-sm font-medium text-green-800">
          {saved}
        </p>
      ) : null}

      {validation ? (
        <div
          role="status"
          className={cn(
            "rounded-xl border p-3 text-sm",
            validation.valid ? "border-green-200 bg-green-50 text-green-800" : "border-amber-200 bg-amber-50 text-amber-800"
          )}
        >
          <p className="font-semibold">
            {validation.valid
              ? "প্রশ্নপত্রের ১০০টি অনন্য প্রশ্ন, উৎস ও কঠিনতার অনুপাত এবং রুটিন/বিভাগ পরিধি সম্পূর্ণ বৈধ।"
              : "প্রকাশের আগে নিচের বিষয়গুলো সমাধান করুন:"}
          </p>
          {validation.reasons?.map((reason, index) => (
            <p key={`${reason}-${index}`}>• {validationLabels[reason] ?? "প্রশ্নপত্রের তথ্য যাচাই করুন।"}</p>
          ))}
        </div>
      ) : null}

      {preview && !preview.valid ? (
        <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
          নির্বাচিত উৎস ও কঠিনতার লক্ষ্য পূরণ করা যাচ্ছে না। পর্যালোচিত ও মেলানো প্রশ্ন: {formatNumber(preview.reviewed_available ?? 0)}টি। প্রশ্নব্যাংকে আরও প্রশ্ন পর্যালোচনা করুন বা বরাদ্দ পরিবর্তন করুন। কোনো আংশিক প্রশ্নপত্র তৈরি বা সংরক্ষিত হয়নি।
        </p>
      ) : null}

      {preview?.valid && preview.items ? (
        <div className="space-y-3 rounded-xl border border-[var(--brand)]/30 bg-[var(--surface)] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] pb-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-bold text-[var(--text)]">শেয়ারড প্রশ্নপত্র প্রিভিউ · {formatNumber(preview.items.length)}টি প্রশ্ন</h3>
                <span className="rounded-full bg-green-100 px-2.5 py-0.5 text-xs font-semibold text-green-800">
                  {new Set(preview.items.map((q) => q.id)).size === preview.items.length
                    ? "০ ডুপ্লিকেট · ১০০টি অনন্য প্রশ্ন"
                    : "সতর্কতা: ডুপ্লিকেট প্রশ্ন আছে"}
                </span>
                {activeDraft?.status === "published" || preview.status === "published" ? (
                  <span className="rounded-full bg-[var(--brand-soft)] px-2.5 py-0.5 text-xs font-semibold text-[var(--brand)]">প্রকাশিত</span>
                ) : (
                  <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-800">ড্রাফট / প্রিভিউ</span>
                )}
              </div>
              <p className="mt-1 text-xs text-[var(--text-muted)]">
                Previous: {formatNumber(preview.items.filter((q) => q.source_class === "previous").length)}টি (
                {formatNumber(preview.items.filter((q) => q.source_class === "previous").length)}%) · Editorial:{" "}
                {formatNumber(preview.items.filter((q) => q.source_class === "editorial").length)}টি (
                {formatNumber(preview.items.filter((q) => q.source_class === "editorial").length)}%) · Hard:{" "}
                {formatNumber(preview.items.filter((q) => q.difficulty_class === "hard").length)}টি · Easy:{" "}
                {formatNumber(preview.items.filter((q) => q.difficulty_class === "easy").length)}টি
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void check("regenerate")}>
                <RefreshCcw className="size-4" aria-hidden /> পুনরায় তৈরি
              </Button>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void check(draftId ? "save" : "create")}>
                ড্রাফটে সংরক্ষণ
              </Button>
              {paperScheduleId || draftId ? (
                <Button size="sm" variant="outline" disabled={busy} onClick={() => void validateDraft()}>
                  প্রাক-প্রকাশ যাচাই
                </Button>
              ) : null}
              <Button size="sm" disabled={busy} onClick={() => void check("publish")}>
                <BadgeCheck className="size-4" aria-hidden /> অনুমোদন ও প্রকাশ
              </Button>
            </div>
          </div>

          <div className="grid gap-2 text-xs text-[var(--text-muted)] sm:grid-cols-3">
            {(
              [
                ["subject_id", "বিষয়", taxonomy.subjects],
                ["topic_id", "টপিক", taxonomy.topics],
                ["subtopic_id", "সাবটপিক", taxonomy.subtopics],
              ] as const
            ).map(([field, label, options]) => {
              const counts = new Map<string, number>();
              for (const q of preview.items ?? []) {
                const id = q[field] ?? "";
                counts.set(id, (counts.get(id) ?? 0) + 1);
              }
              return (
                <div key={field} className="rounded-lg border border-[var(--border)] bg-[var(--surface-sunken)] p-2.5">
                  <b className="text-[var(--text)]">{label}ভিত্তিক বণ্টন</b>
                  <div className="mt-1 max-h-28 space-y-0.5 overflow-y-auto">
                    {Array.from(counts, ([id, count]) => (
                      <p key={id || "none"}>
                        {options.find((o) => o.id === id)?.title_bn ?? "সাধারণ / অনির্ধারিত"}: {formatNumber(count)}টি
                      </p>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>

          <ol className="max-h-[38rem] space-y-3 overflow-y-auto pr-1">
            {preview.items.map((q, i) => (
              <li key={q.id} className="rounded-xl border border-[var(--border)] bg-[var(--surface-sunken)] p-3 text-sm">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <p className="font-semibold text-[var(--text)]">
                    {formatNumber(i + 1)}. {q.statement_bn || q.statement}
                  </p>
                  <div className="flex shrink-0 items-center gap-1.5 text-[11px]">
                    <span className="rounded bg-[var(--brand-soft)] px-2 py-0.5 font-semibold text-[var(--brand)]">
                      {q.source_class === "previous" ? "Previous (PYQ)" : "Editorial"}
                    </span>
                    <span className="rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 font-semibold text-[var(--text)]">
                      {q.difficulty_class === "hard" ? "Hard" : "Easy"}
                    </span>
                  </div>
                </div>
                <p className="mt-1.5 text-xs text-[var(--text-muted)]">
                  {[q.option_a, q.option_b, q.option_c, q.option_d]
                    .map((option, index) => `${["ক", "খ", "গ", "ঘ"][index]}. ${option}`)
                    .join("  ·  ")}
                </p>
                <p className="mt-1 text-xs text-[var(--text-muted)]">
                  <b>সঠিক উত্তর: {["ক", "খ", "গ", "ঘ"][q.correct_option]}</b>
                  {q.exam_name ? ` · পরীক্ষা: ${q.exam_name}` : ""}
                  {q.source_title ? ` · উৎস: ${q.source_title}` : ""}
                  {taxonomy.subjects.find((s) => s.id === q.subject_id)?.title_bn
                    ? ` · বিষয়: ${taxonomy.subjects.find((s) => s.id === q.subject_id)?.title_bn}`
                    : ""}
                </p>
                {q.explanation ? <p className="mt-1 text-xs text-[var(--text)]">ব্যাখ্যা: {q.explanation}</p> : null}

                {preview.editable !== false ? (
                  <div className="mt-2.5 flex flex-wrap items-center gap-2">
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => void findAlternatives(q.id)}>
                      এই প্রশ্ন বদলান
                    </Button>
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => void removeAndAutoReplaceQuestion(q.id)}>
                      <Trash2 className="size-3.5" aria-hidden /> অপসারণ ও নতুন প্রশ্ন বসান
                    </Button>
                  </div>
                ) : null}

                {replacing === q.id && !busy ? (
                  <div className="mt-2.5 space-y-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-2.5">
                    <p className="text-xs font-semibold text-[var(--text-muted)]">
                      একই পরিধি, উৎস ও কঠিনতার যোগ্য বিকল্প প্রশ্ন{alternatives.length > 50 ? " (প্রথম ৫০টি)" : ""}:
                    </p>
                    {alternatives.length === 0 ? (
                      <p className="text-xs text-amber-700">এই মুহূর্তে একই ক্যাটাগরিতে অতিরিক্ত বিকল্প প্রশ্ন নেই।</p>
                    ) : (
                      <div className="max-h-52 space-y-1.5 overflow-y-auto">
                        {alternatives.slice(0, 50).map((alt) => (
                          <button
                            type="button"
                            key={alt.id}
                            disabled={busy}
                            onClick={() => void replaceQuestion(q.id, alt.id)}
                            className="block w-full rounded-lg border border-[var(--border)] bg-[var(--surface-sunken)] p-2 text-left text-xs transition hover:border-[var(--brand)] hover:bg-[var(--brand-soft)]/40"
                          >
                            <span className="font-medium text-[var(--text)]">{alt.statement_bn || alt.statement}</span>
                            {alt.exam_name ? <span className="ml-2 text-[var(--brand)]">({alt.exam_name})</span> : null}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ) : null}
              </li>
            ))}
          </ol>
        </div>
      ) : null}
    </section>
  );
}
