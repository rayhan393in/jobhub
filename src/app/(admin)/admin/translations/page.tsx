import type { Metadata } from "next";
import { requirePermission } from "@/lib/permissions";
import { getServerClient } from "@/lib/supabase/server";
import { AdminNote, AdminPageHeader } from "@/components/admin/admin-ui";
import { getTranslationCoverage, listTranslationDrafts } from "@/lib/translation-queries";
import { TranslationWorkbench } from "./translation-workbench";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "কনটেন্ট অনুবাদ" };

/**
 * Review queue for `title_en`.
 *
 * The screen exists because 1,603 taxonomy titles still hold Bangla in the
 * English column (34 topics / 577 subtopics / 992 micro topics). AI drafts are
 * staged here so a human reads every line before it reaches the taxonomy —
 * bulk machine translation of exam terminology is exactly the kind of change
 * that looks fine in a diff and wrong to a student.
 */
export default async function TranslationsAdminPage() {
  await requirePermission("taxonomy.manage");
  const supabase = await getServerClient();

  const configured = Boolean(process.env.GEMINI_API_KEY || process.env.GOOGLE_AI_API_KEY);

  let coverage = await getTranslationCoverageOrEmpty(supabase);
  let drafts = await listDraftsOrEmpty(supabase);

  async function getTranslationCoverageOrEmpty(client: Awaited<ReturnType<typeof getServerClient>>) {
    if (!client) return [];
    try {
      return await getTranslationCoverage(client);
    } catch {
      // The function ships with the migration; an older database simply has no
      // counters yet. The screen still works, it just cannot show progress.
      return [];
    }
  }

  async function listDraftsOrEmpty(client: Awaited<ReturnType<typeof getServerClient>>) {
    if (!client) return [];
    try {
      return await listTranslationDrafts(client, { status: "open", limit: 200 });
    } catch {
      return [];
    }
  }

  const totalMissing = coverage.reduce((sum, row) => sum + row.missing_rows, 0);
  const totalQueued = coverage.reduce((sum, row) => sum + row.queued_rows, 0);

  return (
    <div className="mx-auto w-full max-w-6xl">
      <AdminPageHeader
        eyebrow="দ্বিভাষিক কনটেন্ট"
        title="ইংরেজি অনুবাদ রিভিউ"
        description="টপিক, সাবটপিক ও মাইক্রো টপিকের title_en কলামে এখনো বাংলা লেখা আছে এমন সারিগুলোর AI খসড়া এখানে জমা হয়। আপনি অনুমোদন না দেওয়া পর্যন্ত কোনো অনুবাদ সাইটে যায় না।"
      />

      {!configured ? (
        <div className="mb-4">
          <AdminNote tone="warning">
            <strong>Gemini কনফিগার করা নেই।</strong> খসড়া তৈরি করতে{" "}
            <span className="font-mono text-[0.6875rem]">GEMINI_API_KEY</span> দরকার — Vercel-এর
            Environment Variables-এ যোগ করে redeploy করুন। রিভিউ ও apply আগের খসড়াগুলোতে কাজ করবে।
          </AdminNote>
        </div>
      ) : null}

      {totalMissing === 0 && coverage.length > 0 ? (
        <div className="mb-4">
          <AdminNote tone="brand">
            <strong>সব অনুবাদ সম্পন্ন।</strong> কোনো title_en-এ আর বাংলা অক্ষর নেই।
          </AdminNote>
        </div>
      ) : null}

      <TranslationWorkbench
        coverage={coverage}
        initialDrafts={drafts}
        configured={configured}
        totalMissing={totalMissing}
        totalQueued={totalQueued}
      />
    </div>
  );
}
