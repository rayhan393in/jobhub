import { NextResponse } from "next/server";
import { z } from "zod";
import { fail, fromDbError, requireApiPermissionSameOrigin } from "@/lib/api";
import { getServerClient } from "@/lib/supabase/server";
import { writeAudit } from "@/lib/audit";
import { listUntranslated } from "@/lib/translation-queries";
import {
  TRANSLATION_BATCH_SIZE,
  TRANSLATION_SYSTEM_PROMPT,
  buildTranslationPrompt,
  parseTranslationReply,
  type TranslationLevel,
} from "@/lib/translations";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * Drafts English titles with Gemini and parks them in `translation_queue`.
 *
 * Nothing here writes `title_en`. The route is the drafting half of a two-step
 * contract: drafts land as `status='pending'`, a human approves them on
 * /admin/translations, and only `jh_apply_translations` moves the approved text
 * into the taxonomy. Same shape as the question importer's pending_review.
 *
 * The call is chunked: 1,603 titles in one prompt would truncate, so the client
 * asks for one batch at a time and shows progress.
 */

const LEVELS = ["topic", "subtopic", "micro_topic"] as const;

const schema = z.object({
  level: z.enum(LEVELS),
  limit: z.number().int().min(1).max(TRANSLATION_BATCH_SIZE).default(TRANSLATION_BATCH_SIZE),
  /** Ask for a better English version of a title that is already English. */
  improveExisting: z.boolean().default(false),
  /** Explicit ids to (re)draft — used by the review screen's "re-draft" action. */
  ids: z.array(z.string().uuid()).max(TRANSLATION_BATCH_SIZE).optional(),
});

function getApiKey(): string | null {
  return process.env.GEMINI_API_KEY || process.env.GOOGLE_AI_API_KEY || null;
}

type GeminiReply = { candidates?: { content?: { parts?: { text?: string }[] } }[] };

export async function POST(request: Request) {
  const guard = await requireApiPermissionSameOrigin(request, "taxonomy.manage");
  if ("error" in guard) return guard.error;

  const apiKey = getApiKey();
  if (!apiKey) {
    return fail("AI কনফিগার করা নেই।", 503, {
      setup:
        "Vercel প্রজেক্টের Environment Variables-এ GEMINI_API_KEY যোগ করে redeploy করুন (ফ্রি key: aistudio.google.com/apikey)।",
    });
  }

  let body: unknown = {};
  try {
    body = await request.json();
  } catch {
    // An empty body is fine; the schema defaults fill in level=... no, level is
    // required, so a parse failure below returns a proper 422.
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return fail(parsed.error.issues[0]?.message ?? "অবৈধ ডেটা।", 422);
  }
  const { level, limit, improveExisting, ids } = parsed.data;

  const supabase = await getServerClient();
  if (!supabase) return fail("Supabase কনফিগার করা নেই।", 503);

  // 1. Pick the rows to draft.
  let rows = await listUntranslated(supabase, {
    levels: improveExisting ? (LEVELS as unknown as TranslationLevel[]) : [level],
    limitPerLevel: improveExisting ? limit : limit,
  });
  if (ids?.length) {
    rows = rows.filter((row) => ids.includes(row.entity_id));
  }
  rows = rows.slice(0, limit);

  if (rows.length === 0) {
    return NextResponse.json({
      drafted: 0,
      skipped: 0,
      message: "এই লেভেলে অনুবাদ করার মতো কিছু নেই।",
    });
  }

  // 2. Ask Gemini.
  const terms = rows.map((row) => ({
    key: row.entity_id,
    title_bn: row.title_bn,
    title_en: row.title_en,
    context: [row.subject_label_bn, row.topic_label_bn].filter(Boolean).join(" › "),
  }));

  const model = process.env.GEMINI_MODEL || "gemini-2.0-flash";
  let replyText = "";
  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: TRANSLATION_SYSTEM_PROMPT }] },
          contents: [{ parts: [{ text: buildTranslationPrompt(terms) }] }],
          // Low temperature: terminology should be reproducible, not creative.
          generationConfig: { temperature: 0.15, responseMimeType: "application/json" },
        }),
        signal: AbortSignal.timeout(100_000),
      },
    );
    if (!response.ok) {
      const detail = await response.text();
      console.error("[translations/draft] Gemini error", response.status, detail.slice(0, 400));
      return fail(
        response.status === 429
          ? "AI রেট লিমিটে পৌঁছেছে — এক মিনিট পরে আবার চেষ্টা করুন।"
          : "AI সার্ভিস থেকে উত্তর আসেনি — API Key ও মডেল নাম যাচাই করুন।",
        502,
      );
    }
    const payload = (await response.json()) as GeminiReply;
    replyText = payload.candidates?.[0]?.content?.parts?.map((part) => part.text ?? "").join("") ?? "";
  } catch (error) {
    console.error("[translations/draft] fetch failed", (error as Error).message);
    return fail("AI সার্ভিসে সংযোগ ব্যর্থ — আবার চেষ্টা করুন।", 502);
  }

  const translations = parseTranslationReply(replyText);
  if (!translations) {
    return fail("AI-এর উত্তর পার্স করা যায়নি — আবার চেষ্টা করুন।", 502);
  }

  // 3. Upsert drafts. Re-drafting a row that already has an open draft replaces
  //    it rather than failing on the unique constraint.
  const batchId = crypto.randomUUID();
  const draftRows = rows
    .filter((row) => translations.has(row.entity_id))
    .map((row) => ({
      entity_level: row.entity_level,
      entity_id: row.entity_id,
      subject_label_bn: row.subject_label_bn,
      topic_label_bn: row.topic_label_bn,
      title_bn: row.title_bn,
      source_title_en: row.title_en,
      proposed_en: translations.get(row.entity_id) as string,
      draft_reason: "bangla" as const,
      status: "pending" as const,
      model,
      batch_id: batchId,
      reviewed_by: null,
      reviewed_at: null,
      note: null,
    }));

  if (draftRows.length === 0) {
    return fail("AI কোনো বৈধ অনুবাদ দেয়নি — আবার চেষ্টা করুন।", 502);
  }

  const { error: upsertError } = await supabase
    .from("translation_queue")
    .upsert(draftRows, { onConflict: "entity_level,entity_id" });
  if (upsertError) return fromDbError(upsertError);

  await writeAudit(supabase, {
    action: "translation.draft",
    entityType: "translation_queue",
    entityId: batchId,
    details: { level, model, requested: rows.length, drafted: draftRows.length },
  });

  return NextResponse.json(
    {
      batch_id: batchId,
      model,
      requested: rows.length,
      drafted: draftRows.length,
      // Rows Gemini returned nothing usable for — usually truncation on a long list.
      skipped: rows.length - draftRows.length,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
