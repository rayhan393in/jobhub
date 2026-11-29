import { redirect } from "next/navigation";

/**
 * The schedule list is now the exam registry inside the Live Exam Manager,
 * where a schedule can be filtered by course, plan and derived status
 * (scheduled / live / result pending) instead of a bare timestamp list.
 */
export default function LegacySchedulesPage() {
  redirect("/admin/live-exams?tab=registry");
}
