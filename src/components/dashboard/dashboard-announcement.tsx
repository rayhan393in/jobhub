import Link from "next/link";
import { ArrowUpRight, Megaphone } from "lucide-react";
import type { DashboardAnnouncement } from "@/lib/queries";

/** Admin-authored copy only; the card is omitted when no active setting exists. */
export function DashboardAnnouncementCard({ announcement }: { announcement: DashboardAnnouncement }) {
  return (
    <aside className="mt-4 overflow-hidden rounded-2xl border border-violet-200 bg-gradient-to-r from-violet-50 via-white to-indigo-50 dark:border-violet-400/20 dark:from-violet-500/[0.08] dark:via-[var(--surface)] dark:to-indigo-500/[0.08]" aria-label="ঘোষণা">
      <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:p-5">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-violet-600 text-white shadow-sm">
          <Megaphone className="size-5" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[0.625rem] font-extrabold uppercase tracking-[0.12em] text-violet-700 dark:text-violet-300">ঘোষণা</p>
          <h2 className="mt-0.5 whitespace-normal break-words [overflow-wrap:anywhere] font-bangla text-[0.9375rem] font-extrabold leading-relaxed text-[var(--text)]">
            {announcement.title_bn}
          </h2>
          <p className="mt-1 whitespace-pre-line break-words [overflow-wrap:anywhere] text-[0.8125rem] leading-relaxed text-[var(--text-muted)]">
            {announcement.body_bn}
          </p>
        </div>
        {announcement.href && announcement.link_label ? (
          <Link href={announcement.href} className="inline-flex shrink-0 items-center gap-1 self-start rounded-xl border border-violet-200 bg-white px-3 py-2 text-[0.75rem] font-bold text-violet-700 transition hover:border-violet-400 hover:bg-violet-50 dark:border-violet-300/20 dark:bg-[var(--surface)] dark:text-violet-200 dark:hover:bg-violet-400/10">
            {announcement.link_label}
            <ArrowUpRight className="size-3.5" aria-hidden />
          </Link>
        ) : null}
      </div>
    </aside>
  );
}
