"use client";

import * as React from "react";
import { cn } from "@/lib/cn";
import type { DisplayExamStatus, StatusTone } from "@/lib/exams/status";
import { DISPLAY_STATUS_LABELS, SYNC_STATUS_LABELS, type SyncStatus } from "@/lib/exams/status";

/**
 * Small presentational pieces shared by the exam screens.
 *
 * Kept out of the page components so the Live Exam Manager and the Automation
 * dashboard render a status identically — the same tone, the same word, in the
 * same order.
 */

const TONE_CLASSES: Record<StatusTone, string> = {
  neutral: "bg-[var(--surface-sunken)] text-[var(--text-muted)] ring-[var(--border)]",
  brand: "bg-[var(--brand-soft)] text-[var(--brand)] ring-violet-200/70",
  success: "bg-emerald-50 text-emerald-700 ring-emerald-200/70",
  warning: "bg-amber-50 text-amber-700 ring-amber-200/70",
  danger: "bg-red-50 text-red-700 ring-red-200/70",
  info: "bg-sky-50 text-sky-700 ring-sky-200/70",
  accent: "bg-fuchsia-50 text-fuchsia-700 ring-fuchsia-200/70",
};

export function StatusPill({ status, className }: { status: DisplayExamStatus; className?: string }) {
  const meta = DISPLAY_STATUS_LABELS[status];
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[0.625rem] font-semibold ring-1 ring-inset",
        TONE_CLASSES[meta.tone],
        className,
      )}
    >
      {status === "live" ? <span className="size-1.5 animate-pulse rounded-full bg-emerald-500" aria-hidden /> : null}
      {meta.bn}
    </span>
  );
}

export function SyncPill({ status }: { status: SyncStatus | string }) {
  const meta = SYNC_STATUS_LABELS[(status as SyncStatus) in SYNC_STATUS_LABELS ? (status as SyncStatus) : "not_linked"];
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-md px-1.5 py-0.5 text-[0.5625rem] font-semibold ring-1 ring-inset",
        TONE_CLASSES[meta.tone],
      )}
    >
      {meta.bn}
    </span>
  );
}

/** KPI tile, matching the reference design's icon + number + label row. */
export function Kpi({
  icon,
  value,
  label,
  tone = "brand",
  onClick,
  active,
}: {
  icon: React.ReactNode;
  value: React.ReactNode;
  label: string;
  tone?: StatusTone;
  onClick?: () => void;
  active?: boolean;
}) {
  const Comp = onClick ? "button" : "div";
  return (
    <Comp
      {...(onClick ? { type: "button" as const, onClick } : {})}
      className={cn(
        "flex min-w-0 items-center gap-2.5 rounded-2xl border bg-[var(--surface)] px-3 py-2.5 text-left shadow-[0_1px_2px_rgba(16,24,40,0.04)] transition",
        onClick ? "hover:border-[var(--brand)]/40 hover:shadow-[0_6px_18px_-12px_rgba(109,40,217,0.55)]" : "",
        active ? "border-[var(--brand)] ring-1 ring-[var(--brand)]/30" : "border-[var(--border)]",
      )}
    >
      <span className={cn("flex size-8 shrink-0 items-center justify-center rounded-xl ring-1 ring-inset", TONE_CLASSES[tone])}>
        {icon}
      </span>
      <span className="min-w-0">
        <span className="block text-[0.9375rem] font-extrabold leading-none text-[var(--text)]">{value}</span>
        <span className="mt-0.5 block truncate text-[0.5625rem] font-medium text-[var(--text-subtle)]">{label}</span>
      </span>
    </Comp>
  );
}

/** A modal shell with a fixed header and footer, used by every dialog here. */
export function Dialog({
  open,
  title,
  description,
  onClose,
  footer,
  children,
  width = "md",
}: {
  open: boolean;
  title: string;
  description?: string;
  onClose: () => void;
  footer?: React.ReactNode;
  children: React.ReactNode;
  width?: "sm" | "md" | "lg";
}) {
  React.useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-[#0f0c2e]/50 p-0 backdrop-blur-sm sm:items-center sm:p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={cn(
          "flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-3xl border border-[var(--border)] bg-[var(--surface)] shadow-2xl sm:rounded-3xl",
          width === "sm" ? "sm:max-w-md" : width === "lg" ? "sm:max-w-3xl" : "sm:max-w-xl",
        )}
      >
        <div className="flex items-start gap-3 border-b border-[var(--border)] px-4 py-3">
          <div className="min-w-0 flex-1">
            <h2 className="text-[0.875rem] font-bold text-[var(--text)]">{title}</h2>
            {description ? <p className="mt-0.5 text-[0.6875rem] text-[var(--text-muted)]">{description}</p> : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-[var(--text-subtle)] hover:bg-[var(--surface-muted)] hover:text-[var(--text)]"
            aria-label="বন্ধ করুন"
          >
            ✕
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">{children}</div>
        {footer ? <div className="border-t border-[var(--border)] px-4 py-2.5">{footer}</div> : null}
      </div>
    </div>
  );
}

/** Inline banner for an error or a confirmation, both of which the API returns
 *  as human-readable Bengali sentences rather than codes. */
export function Notice({ tone, children }: { tone: "error" | "success" | "info"; children: React.ReactNode }) {
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={cn(
        "rounded-xl border px-3 py-2 text-[0.6875rem] font-medium",
        tone === "error"
          ? "border-red-200 bg-red-50 text-red-700"
          : tone === "success"
            ? "border-emerald-200 bg-emerald-50 text-emerald-700"
            : "border-sky-200 bg-sky-50 text-sky-800",
      )}
    >
      {children}
    </div>
  );
}
