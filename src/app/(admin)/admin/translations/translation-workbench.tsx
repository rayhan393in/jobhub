"use client";

import * as React from "react";
import { Check, Loader2, RefreshCw, RotateCcw, Sparkles, Trash2, Wand2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import { formatNumber } from "@/lib/format";
import {
  LEVEL_LABELS_BN,
  TRANSLATION_BATCH_SIZE,
  type TranslationCoverage,
  type TranslationDraft,
  type TranslationLevel,
} from "@/lib/translations";

/**
 * The review surface.
 *
 * Deliberately table-first: the reviewer's job is to read forty Bangla/English
 * pairs and decide, so every control sits on the row it affects and the batch
 * actions only ever act on what is currently selected and visible.
 */

type TabKey = "pending" | "approved" | "applied" | "rejected";

const TABS: { key: TabKey; label: string }[] = [
  { key: "pending", label: "রিভিউ অপেক্ষায়" },
  { key: "approved", label: "অনুমোদিত" },
  { key: "applied", label: "সাইটে গেছে" },
  { key: "rejected", label: "বাতিল" },
];

const LEVELS: TranslationLevel[] = ["topic", "subtopic", "micro_topic"];

export function TranslationWorkbench({
  coverage,
  initialDrafts,
  configured,
}: {
  coverage: TranslationCoverage[];
  initialDrafts: TranslationDraft[];
  configured: boolean;
  totalMissing: number;
  totalQueued: number;
}) {
  const { toast } = useToast();
  const [drafts, setDrafts] = React.useState<TranslationDraft[]>(initialDrafts);
  const [tab, setTab] = React.useState<TabKey>("pending");
  const [levelFilter, setLevelFilter] = React.useState<TranslationLevel | "all">("all");
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [busy, setBusy] = React.useState<string | null>(null);
  const [edits, setEdits] = React.useState<Record<string, string>>({});
  const [counts, setCounts] = React.useState<TranslationCoverage[]>(coverage);

  const visible = React.useMemo(
    () =>
      drafts.filter((draft) => draft.status === tab && (levelFilter === "all" || draft.entity_level === levelFilter)),
    [drafts, tab, levelFilter],
  );

  const selectedVisible = visible.filter((draft) => selected.has(draft.id));
  const allVisibleSelected = visible.length > 0 && selectedVisible.length === visible.length;

  function toggleAll() {
    setSelected((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        visible.forEach((draft) => next.delete(draft.id));
      } else {
        visible.forEach((draft) => next.add(draft.id));
      }
      return next;
    });
  }

  function toggleOne(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  /** Re-reads the queue and the counters after any mutation. */
  async function refresh() {
    const response = await fetch(`/api/admin/translations/list?status=open`, { cache: "no-store" });
    if (response.ok) {
      const payload = (await response.json()) as { drafts: TranslationDraft[]; coverage: TranslationCoverage[] };
      setDrafts((prev) => {
        // Keep already-applied/batched rows the reviewer has scrolled past.
        const openIds = new Set(payload.drafts.map((draft) => draft.id));
        return [...payload.drafts, ...prev.filter((draft) => !openIds.has(draft.id))];
      });
      setCounts(payload.coverage);
    }
    setSelected(new Set());
    setEdits({});
  }

  /** Drafts one batch. The button is per level so a long run is interruptible. */
  async function draft(level: TranslationLevel) {
    setBusy(`draft:${level}`);
    try {
      const response = await fetch("/api/admin/translations/draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ level, limit: TRANSLATION_BATCH_SIZE }),
      });
      const payload = (await response.json()) as { drafted?: number; skipped?: number; error?: string; message?: string };
      if (!response.ok) {
        toast(payload.error ?? "খসড়া তৈরি ব্যর্থ হয়েছে।", "error");
        return;
      }
      toast(
        payload.drafted
          ? `${payload.drafted}টি খসড়া তৈরি হয়েছে${payload.skipped ? `, ${payload.skipped}টি বাদ পড়েছে` : ""}।`
          : (payload.message ?? "নতুন কিছু নেই।"),
        payload.drafted ? "success" : "info",
      );
      await refresh();
    } catch {
      toast("সংযোগ ব্যর্থ — আবার চেষ্টা করুন।", "error");
    } finally {
      setBusy(null);
    }
  }

  /** Approve / reject / reset, sending any inline edits along with the decision. */
  async function decide(action: "approve" | "reject" | "reset") {
    const ids = [...selected];
    if (ids.length === 0) return;
    setBusy(action);
    try {
      const corrections = ids
        .filter((id) => edits[id] !== undefined)
        .map((id) => ({ id, proposed_en: edits[id] }));
      const response = await fetch("/api/admin/translations", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids, action, corrections }),
      });
      const payload = (await response.json()) as { updated?: number; error?: string };
      if (!response.ok) {
        toast(payload.error ?? "সিদ্ধান্ত সংরক্ষণ ব্যর্থ।", "error");
        return;
      }
      toast(
        action === "approve"
          ? `${payload.updated}টি অনুমোদিত — এখন “সাইটে পাঠান” চাপলে title_en বদলাবে।`
          : `${payload.updated}টি ${action === "reject" ? "বাতিল" : "পেন্ডিংয়ে ফেরানো"} হয়েছে।`,
        "success",
      );
      await refresh();
    } catch {
      toast("সংযোগ ব্যর্থ — আবার চেষ্টা করুন।", "error");
    } finally {
      setBusy(null);
    }
  }

  /** The only call that writes title_en. */
  async function apply() {
    const ids = [...selected];
    if (ids.length === 0) return;
    setBusy("apply");
    try {
      const response = await fetch("/api/admin/translations/apply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids }),
      });
      const payload = (await response.json()) as { applied?: number; failed?: number; error?: string };
      if (!response.ok) {
        toast(payload.error ?? "লেখা যায়নি।", "error");
        return;
      }
      toast(
        payload.failed
          ? `${payload.applied}টি সাইটে গেছে, ${payload.failed}টি হয়নি (title_en বদলে গিয়েছিল)।`
          : `${payload.applied}টি title_en আপডেট হয়েছে।`,
        payload.failed ? "info" : "success",
      );
      await refresh();
      setTab("applied");
    } catch {
      toast("সংযোগ ব্যর্থ — আবার চেষ্টা করুন।", "error");
    } finally {
      setBusy(null);
    }
  }

  async function revert(id: string) {
    setBusy(`revert:${id}`);
    try {
      const response = await fetch("/api/admin/translations/revert", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      });
      const payload = (await response.json()) as { reverted?: boolean; error?: string };
      if (!response.ok || !payload.reverted) {
        toast(payload.error ?? "ফেরানো যায়নি।", "error");
        return;
      }
      toast("আগের মান ফিরিয়ে দেওয়া হয়েছে।", "success");
      await refresh();
    } catch {
      toast("সংযোগ ব্যর্থ।", "error");
    } finally {
      setBusy(null);
    }
  }

  const remaining = counts.reduce((sum, row) => sum + Math.max(row.missing_rows - row.queued_rows, 0), 0);

  return (
    <div className="space-y-4">
      {/* ---------------------------------------------------------------- */}
      {/* Progress per level                                               */}
      {/* ---------------------------------------------------------------- */}
      <section className="grid gap-2 sm:grid-cols-3">
        {LEVELS.map((level) => {
          const row = counts.find((entry) => entry.entity_level === level);
          const missing = row?.missing_rows ?? 0;
          const queued = row?.queued_rows ?? 0;
          const total = row?.total_rows ?? 0;
          const done = Math.max(total - missing, 0);
          const percent = total ? Math.round((done / total) * 100) : 100;
          return (
            <div key={level} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
              <div className="flex items-baseline justify-between gap-2">
                <p className="text-[0.6875rem] font-semibold text-[var(--text-muted)]">{LEVEL_LABELS_BN[level]}</p>
                <p className="font-mono text-[0.625rem] text-[var(--text-subtle)]">{percent}%</p>
              </div>
              <p className="mt-1 text-[1.125rem] font-bold leading-none text-[var(--text)]">
                {formatNumber(missing)}
                <span className="ml-1 text-[0.6875rem] font-medium text-[var(--text-subtle)]">
                  / {formatNumber(total)} বাকি
                </span>
              </p>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[var(--surface-muted)]">
                <div className="h-full rounded-full bg-[var(--brand)]" style={{ width: `${percent}%` }} />
              </div>
              <div className="mt-2 flex items-center justify-between gap-2">
                <span className="text-[0.625rem] text-[var(--text-subtle)]">{formatNumber(queued)}টি রিভিউ কিউতে</span>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 px-2 text-[0.6875rem]"
                  onClick={() => draft(level)}
                  loading={busy === `draft:${level}`}
                  disabled={!configured || missing === 0 || busy !== null}
                >
                  <Sparkles className="size-3" aria-hidden />
                  খসড়া
                </Button>
              </div>
            </div>
          );
        })}
      </section>

      {remaining > 0 ? (
        <p className="text-[0.6875rem] text-[var(--text-subtle)]">
          মোট {formatNumber(remaining)}টি সারিতে এখনো বাংলা আছে। প্রতি ক্লিকে{" "}
          {TRANSLATION_BATCH_SIZE}টি করে খসড়া হবে — চাইলে একাধিকবার চাপুন।
        </p>
      ) : null}

      {/* ---------------------------------------------------------------- */}
      {/* Tabs + batch controls                                             */}
      {/* ---------------------------------------------------------------- */}
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)]">
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border)] px-2 py-2">
          <div className="flex flex-wrap gap-1">
            {TABS.map((entry) => {
              const count = drafts.filter((draft) => draft.status === entry.key).length;
              return (
                <button
                  key={entry.key}
                  type="button"
                  onClick={() => {
                    setTab(entry.key);
                    setSelected(new Set());
                  }}
                  className={cn(
                    "rounded-lg px-2.5 py-1.5 text-[0.6875rem] font-semibold transition-colors",
                    tab === entry.key
                      ? "bg-[var(--brand)] text-white"
                      : "text-[var(--text-muted)] hover:bg-[var(--surface-muted)]",
                  )}
                >
                  {entry.label}
                  {count > 0 ? <span className="ml-1 opacity-70">({count})</span> : null}
                </button>
              );
            })}
          </div>

          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            <select
              value={levelFilter}
              onChange={(event) => setLevelFilter(event.target.value as TranslationLevel | "all")}
              className="h-8 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-[0.6875rem] text-[var(--text)]"
              aria-label="লেভেল ফিল্টার"
            >
              <option value="all">সব লেভেল</option>
              {LEVELS.map((level) => (
                <option key={level} value={level}>
                  {LEVEL_LABELS_BN[level]}
                </option>
              ))}
            </select>
            <Button size="sm" variant="secondary" className="h-8 px-2" onClick={refresh} loading={busy === "refresh"}>
              <RefreshCw className="size-3" aria-hidden />
            </Button>
          </div>
        </div>

        {/* Batch bar */}
        {selectedVisible.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border)] bg-[var(--surface-muted)] px-3 py-2">
            <span className="text-[0.6875rem] font-semibold text-[var(--text)]">
              {selectedVisible.length}টি নির্বাচিত
            </span>
            {tab === "pending" ? (
              <>
                <Button size="sm" className="h-8 px-2 text-[0.6875rem]" onClick={() => decide("approve")} loading={busy === "approve"} disabled={busy !== null}>
                  <Check className="size-3" aria-hidden />
                  অনুমোদন
                </Button>
                <Button size="sm" variant="ghost" className="h-8 px-2 text-[0.6875rem]" onClick={() => decide("reject")} loading={busy === "reject"} disabled={busy !== null}>
                  <Trash2 className="size-3" aria-hidden />
                  বাতিল
                </Button>
              </>
            ) : null}
            {tab === "approved" ? (
              <>
                <Button size="sm" className="h-8 px-2 text-[0.6875rem]" onClick={apply} loading={busy === "apply"} disabled={busy !== null}>
                  <Wand2 className="size-3" aria-hidden />
                  সাইটে পাঠান (title_en আপডেট)
                </Button>
                <Button size="sm" variant="ghost" className="h-8 px-2 text-[0.6875rem]" onClick={() => decide("reset")} disabled={busy !== null}>
                  পেন্ডিংয়ে ফেরান
                </Button>
              </>
            ) : null}
            {tab === "rejected" ? (
              <Button size="sm" variant="ghost" className="h-8 px-2 text-[0.6875rem]" onClick={() => decide("reset")} disabled={busy !== null}>
                পেন্ডিংয়ে ফেরান
              </Button>
            ) : null}
          </div>
        ) : null}

        {/* -------------------------------------------------------------- */}
        {/* Rows                                                           */}
        {/* -------------------------------------------------------------- */}
        {visible.length === 0 ? (
          <div className="px-4 py-10 text-center">
            <p className="text-[0.8125rem] font-semibold text-[var(--text)]">
              {tab === "pending" ? "কোনো খসড়া অপেক্ষায় নেই।" : "এই তালিকায় কিছু নেই।"}
            </p>
            {tab === "pending" ? (
              <p className="mx-auto mt-1 max-w-md text-[0.6875rem] leading-relaxed text-[var(--text-muted)]">
                উপরের লেভেল কার্ডে <strong>“খসড়া”</strong> চাপলে AI {TRANSLATION_BATCH_SIZE}টি সারির
                ইংরেজি প্রস্তাব তৈরি করবে। সেই খসড়াগুলো এখানে রিভিউয়ের জন্য আসবে।
              </p>
            ) : null}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[52rem] border-collapse text-left">
              <thead>
                <tr className="border-b border-[var(--border)] text-[0.625rem] uppercase tracking-wide text-[var(--text-subtle)]">
                  <th className="w-8 px-2 py-2">
                    <input
                      type="checkbox"
                      checked={allVisibleSelected}
                      onChange={toggleAll}
                      aria-label="সব নির্বাচন"
                      className="size-3.5 accent-[var(--brand)]"
                    />
                  </th>
                  <th className="px-2 py-2 font-semibold">কোথায়</th>
                  <th className="px-2 py-2 font-semibold">বাংলা (title_bn)</th>
                  <th className="px-2 py-2 font-semibold">ইংরেজি প্রস্তাব (title_en)</th>
                  <th className="w-20 px-2 py-2 font-semibold">{tab === "applied" ? "" : ""}</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((draft) => {
                  const value = edits[draft.id] ?? draft.proposed_en;
                  const changed = value !== draft.proposed_en;
                  return (
                    <tr key={draft.id} className="border-b border-[var(--border)] align-top last:border-0">
                      <td className="px-2 py-2">
                        <input
                          type="checkbox"
                          checked={selected.has(draft.id)}
                          onChange={() => toggleOne(draft.id)}
                          aria-label="নির্বাচন"
                          className="mt-0.5 size-3.5 accent-[var(--brand)]"
                        />
                      </td>
                      <td className="px-2 py-2">
                        <Badge tone="neutral">{LEVEL_LABELS_BN[draft.entity_level]}</Badge>
                        <p className="mt-1 max-w-[11rem] text-[0.625rem] leading-snug text-[var(--text-subtle)]">
                          {[draft.subject_label_bn, draft.topic_label_bn].filter(Boolean).join(" › ") || "—"}
                        </p>
                      </td>
                      <td className="max-w-[14rem] px-2 py-2 text-[0.75rem] leading-snug text-[var(--text)]">
                        {draft.title_bn}
                        {draft.draft_reason === "improve" ? (
                          <p className="mt-1 text-[0.625rem] text-[var(--text-subtle)]">আগের: {draft.source_title_en}</p>
                        ) : null}
                      </td>
                      <td className="px-2 py-2">
                        <textarea
                          value={value}
                          rows={1}
                          onChange={(event) =>
                            setEdits((prev) => ({ ...prev, [draft.id]: event.target.value }))
                          }
                          readOnly={draft.status === "applied"}
                          className={cn(
                            "w-full min-w-[14rem] resize-y rounded-lg border px-2 py-1 text-[0.75rem] leading-snug",
                            "bg-[var(--surface)] text-[var(--text)]",
                            changed ? "border-[var(--brand)]" : "border-[var(--border)]",
                            draft.status === "applied" && "opacity-70",
                          )}
                          aria-label={`${draft.title_bn} এর ইংরেজি`}
                        />
                        {draft.status === "applied" && draft.source_title_en !== draft.proposed_en ? (
                          <p className="mt-1 text-[0.625rem] text-[var(--text-subtle)]">
                            আগের মান: <span className="line-through">{draft.source_title_en}</span>
                          </p>
                        ) : null}
                        {draft.note ? (
                          <p className="mt-1 text-[0.625rem] text-amber-600 dark:text-amber-400">{draft.note}</p>
                        ) : null}
                      </td>
                      <td className="px-2 py-2 text-right">
                        {draft.status === "applied" ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 px-1.5 text-[0.625rem]"
                            onClick={() => revert(draft.id)}
                            loading={busy === `revert:${draft.id}`}
                            disabled={busy !== null}
                            title="আগের মান ফিরিয়ে দিন"
                          >
                            <RotateCcw className="size-3" aria-hidden />
                          </Button>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <p className="flex items-center gap-1.5 text-[0.625rem] leading-relaxed text-[var(--text-subtle)]">
        {busy ? <Loader2 className="size-3 animate-spin" aria-hidden /> : null}
        title_en শুধু “সাইটে পাঠান” চাপলে বদলায়। ভুল হলে প্রতিটি সারির ↺ বাটনে আগের মান ফিরে আসে।
      </p>
    </div>
  );
}
