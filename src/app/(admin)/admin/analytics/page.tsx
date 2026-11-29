import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

/**
 * `/admin/analytics` was the flat question-bank analytics screen. Performance &
 * Analytics supersedes it and lives inside the "রুটিন ও পরীক্ষা ব্যবস্থাপনা"
 * group, so this route is kept as a redirect rather than deleted: bookmarks,
 * the old sidebar entry and any pasted link must still resolve.
 */
export default function AdminAnalyticsRedirect() {
  redirect("/admin/performance");
}
