import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { MAX_PENDING_FETCH, type TranslationCoverage, type TranslationDraft, type TranslationLevel } from "./translations";

/**
 * Reads for the translation review screen.
 *
 * Kept out of `@/lib/translations` because that module is imported by client
 * components and unit tests; this one talks to the database.
 */

const BANGLA_RANGE = "[\u0980-\u09FF]";

export type UntranslatedRow = {
  entity_level: TranslationLevel;
  entity_id: string;
  subject_label_bn: string;
  topic_label_bn: string;
  title_bn: string;
  title_en: string;
};

/**
 * The rows still carrying Bangla in `title_en`, with enough context for the
 * model to pick the right English term.
 *
 * Three queries instead of one: there is no common parent table across the four
 * taxonomy levels, and a PostgREST embedded select over three joins per level
 * would return the whole taxonomy to filter 1,603 rows in the browser.
 *
 * `limit` is per level, so asking for 40 never starves one level because another
 * had more rows.
 */
export async function listUntranslated(
  supabase: SupabaseClient,
  options: { levels?: TranslationLevel[]; limitPerLevel?: number } = {},
): Promise<UntranslatedRow[]> {
  const levels = options.levels ?? ["topic", "subtopic", "micro_topic"];
  const limit = Math.max(1, Math.min(options.limitPerLevel ?? MAX_PENDING_FETCH, 2000));
  const wants = (level: TranslationLevel) => levels.includes(level);

  const jobs: Promise<UntranslatedRow[]>[] = [];

  if (wants("topic")) {
    jobs.push(
      (async () => {
        const { data } = await supabase
          .from("topics")
          .select("id, title_bn, title_en, subjects!inner(title_bn)")
          .filter("title_en", "imatch", BANGLA_RANGE)
          .limit(limit);
        return (data ?? []).map((row) => {
          const subject = row.subjects as unknown as { title_bn: string } | null;
          return {
            entity_level: "topic" as const,
            entity_id: row.id as string,
            subject_label_bn: subject?.title_bn ?? "",
            topic_label_bn: "",
            title_bn: row.title_bn as string,
            title_en: row.title_en as string,
          };
        });
      })(),
    );
  }

  if (wants("subtopic")) {
    jobs.push(
      (async () => {
        const { data } = await supabase
          .from("subtopics")
          .select("id, title_bn, title_en, topics!inner(title_bn, subjects!inner(title_bn))")
          .filter("title_en", "imatch", BANGLA_RANGE)
          .limit(limit);
        return (data ?? []).map((row) => {
          const topic = row.topics as unknown as { title_bn: string; subjects: { title_bn: string } | null } | null;
          return {
            entity_level: "subtopic" as const,
            entity_id: row.id as string,
            subject_label_bn: topic?.subjects?.title_bn ?? "",
            topic_label_bn: topic?.title_bn ?? "",
            title_bn: row.title_bn as string,
            title_en: row.title_en as string,
          };
        });
      })(),
    );
  }

  if (wants("micro_topic")) {
    jobs.push(
      (async () => {
        const { data } = await supabase
          .from("micro_topics")
          .select("id, title_bn, title_en, subtopics!inner(title_bn, topics!inner(title_bn, subjects!inner(title_bn)))")
          .filter("title_en", "imatch", BANGLA_RANGE)
          .limit(limit);
        return (data ?? []).map((row) => {
          const subtopic = row.subtopics as unknown as {
            title_bn: string;
            topics: { title_bn: string; subjects: { title_bn: string } | null } | null;
          } | null;
          const topic = subtopic?.topics;
          return {
            entity_level: "micro_topic" as const,
            entity_id: row.id as string,
            subject_label_bn: topic?.subjects?.title_bn ?? "",
            // Shows the subtopic too, because a micro topic's meaning depends on it.
            topic_label_bn: [topic?.title_bn, subtopic?.title_bn].filter(Boolean).join(" › "),
            title_bn: row.title_bn as string,
            title_en: row.title_en as string,
          };
        });
      })(),
    );
  }

  const settled = await Promise.all(jobs);
  return settled.flat();
}

/** Coverage counters straight from the database (one round trip). */
export async function getTranslationCoverage(supabase: SupabaseClient): Promise<TranslationCoverage[]> {
  const { data, error } = await supabase.rpc("jh_count_missing_translations");
  if (error) throw new Error(error.message);
  return ((data ?? []) as TranslationCoverage[]).map((row) => ({
    entity_level: row.entity_level,
    total_rows: Number(row.total_rows),
    missing_rows: Number(row.missing_rows),
    queued_rows: Number(row.queued_rows),
  }));
}

/** Drafts for the review table. */
export async function listTranslationDrafts(
  supabase: SupabaseClient,
  options: { status?: TranslationDraft["status"] | "open"; level?: TranslationLevel; limit?: number } = {},
): Promise<TranslationDraft[]> {
  const limit = Math.max(1, Math.min(options.limit ?? 200, 2000));
  let query = supabase
    .from("translation_queue")
    .select(
      "id, entity_level, entity_id, subject_label_bn, topic_label_bn, title_bn, source_title_en, proposed_en, draft_reason, status, model, batch_id, note, created_at",
    )
    .order("created_at", { ascending: false })
    .limit(limit);

  if (options.status === "open") {
    query = query.in("status", ["pending", "approved"]);
  } else if (options.status) {
    query = query.eq("status", options.status);
  }
  if (options.level) query = query.eq("entity_level", options.level);

  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return (data ?? []) as TranslationDraft[];
}
