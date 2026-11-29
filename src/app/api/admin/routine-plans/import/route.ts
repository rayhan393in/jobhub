import { NextResponse } from "next/server";
import { z } from "zod";
import { assertSameOrigin, requireApiPermission } from "@/lib/api";
import { getAdminClient } from "@/lib/supabase/admin";
import { parseCsvRows, toLatinDigits, validateRoutineRows, weekMeta } from "@/lib/routines/parse";
import { priorityFromSlot } from "@/lib/routines/plan";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * CSV import into a routine PLAN — the wizard's backend.
 *
 * Differences from `/api/admin/routines/import`, and why this is a separate
 * route rather than a flag on it:
 *
 *   * Course and plan come from the ADMIN'S SELECTION, re-validated on the
 *     server. The CSV cannot name a course, and a `courseId` in the body is
 *     checked against the plan row before anything is written.
 *   * Imports land as DRAFT. The legacy route publishes immediately; publishing
 *     is now a separate, gate-checked action, so a bad file cannot reach
 *     students by being uploaded.
 *   * Every import writes a `routine_import_batches` row, and every rejected row
 *     is reported with its row number — nothing is silently skipped.
 *   * "replace" deletes only this plan's rows, inside the imported date range,
 *     never another plan's.
 *
 * Two phases stay: `dry_run` resolves names and reports problems, `commit`
 * writes. The dry run is the wizard's preview step, so the admin always sees
 * the exact per-row verdict the commit will produce.
 */

const bodySchema = z.object({
  courseId: z.string().uuid(),
  planId: z.string().uuid(),
  mode: z.enum(["dry_run", "commit"]).default("dry_run"),
  /** create | append | update | replace — the wizard's Step 3. */
  importMode: z.enum(["create", "append", "update", "replace"]).default("append"),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  defaultMinutes: z.number().int().min(5).max(480).default(60),
  content: z.string().min(1).max(2_000_000),
  filename: z.string().trim().max(160).optional().default("routine.csv"),
  fileSize: z.number().int().min(0).optional(),
});

type SubjectRow = { id: string; title_bn: string; title_en: string | null };
type TopicRow = { id: string; subject_id: string; title_bn: string; title_en: string | null };
type SubtopicRow = { id: string; topic_id: string; title_bn: string };

/** Same folding as the legacy importer, so both accept the same files. */
const normalise = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/[\u200b-\u200d\u00ad]/g, "")
    .replace(/\s*[→←↔–—>-]+>?\s*/g, "-")
    .replace(/\s+/g, " ")
    .replace(/-+/g, "-")
    .trim();

const topicCandidates = (value: string): string[] => {
  const parts = value.split(/[→←↔]/).map((part) => part.trim()).filter(Boolean);
  return parts.length > 1 ? [...parts.reverse(), value.trim()] : [value.trim()];
};

type Planned = {
  row: number;
  date: string;
  subjectId: string;
  topicId: string | null;
  subtopicId: string | null;
  titleBn: string;
  minutes: number;
  note: string;
  slotLabel: string;
  priority: string | null;
};

export async function POST(request: Request) {
  const guard = await requireApiPermission("routine.manage");
  if ("error" in guard) return guard.error;
  const { user } = guard;

  if (!assertSameOrigin(request)) return NextResponse.json({ error: "অবৈধ অনুরোধ।" }, { status: 403 });

  const parsedBody = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsedBody.success) {
    return NextResponse.json({ error: "অবৈধ ডেটা।", issues: parsedBody.error.issues }, { status: 422 });
  }
  const body = parsedBody.data;
  const supabase = getAdminClient();

  // ---- Ownership: plan must exist and belong to the course that was selected.
  const { data: plan } = await supabase
    .from("routine_plans")
    .select("id, course_id, title_bn, start_date, status")
    .eq("id", body.planId)
    .maybeSingle();
  if (!plan) return NextResponse.json({ error: "প্ল্যান পাওয়া যায়নি।" }, { status: 404 });
  if (plan.course_id !== body.courseId) {
    return NextResponse.json(
      { error: "প্ল্যানটি নির্বাচিত কোর্সের নয় — কোর্স বদলে আবার চেষ্টা করুন।" },
      { status: 409 },
    );
  }

  const startDate = body.startDate ?? plan.start_date ?? null;
  if (!startDate) {
    return NextResponse.json(
      { error: "শুরুর তারিখ নেই — প্ল্যানের শুরুর তারিখ দিন বা CSV-তে date কলাম রাখুন।" },
      { status: 422 },
    );
  }

  // ---- Parse and validate rows (shared parser, no second implementation).
  const rawRows = parseCsvRows(body.content);
  const parsed = validateRoutineRows(rawRows, { startDate, defaultMinutes: body.defaultMinutes });

  // ---- Syllabus of THIS course only.
  const [{ data: subjectRows }, { data: topicRows }] = await Promise.all([
    supabase.from("subjects").select("id, title_bn, title_en").eq("course_id", body.courseId),
    supabase
      .from("topics")
      .select("id, subject_id, title_bn, title_en, subjects!inner(course_id)")
      .eq("subjects.course_id", body.courseId),
  ]);
  const subjects = (subjectRows ?? []) as SubjectRow[];
  const topics = (topicRows ?? []) as TopicRow[];
  const { data: subtopicRows } = await supabase
    .from("subtopics")
    .select("id, topic_id, title_bn")
    .in("topic_id", topics.map((topic) => topic.id).slice(0, 500));

  const subjectByName = new Map<string, SubjectRow>();
  for (const subject of subjects) {
    subjectByName.set(normalise(subject.title_bn), subject);
    if (subject.title_en) subjectByName.set(normalise(subject.title_en), subject);
  }
  const topicByName = new Map<string, TopicRow>();
  for (const topic of topics) {
    topicByName.set(`${topic.subject_id}::${normalise(topic.title_bn)}`, topic);
    if (topic.title_en) topicByName.set(`${topic.subject_id}::${normalise(topic.title_en)}`, topic);
  }
  const subtopicByName = new Map<string, SubtopicRow>();
  for (const subtopic of (subtopicRows ?? []) as SubtopicRow[]) {
    subtopicByName.set(`${subtopic.topic_id}::${normalise(subtopic.title_bn)}`, subtopic);
  }

  const rejects: { row: number; field: string; message: string }[] = parsed.invalid.flatMap((item) =>
    item.issues.map((issue) => ({ row: issue.row, field: issue.field, message: issue.message })),
  );
  const unresolvedSubjects = new Set<string>();
  const unresolvedTopics = new Set<string>();
  const planned: Planned[] = [];

  for (const row of parsed.valid) {
    const subject = subjectByName.get(normalise(row.subject));
    if (!subject) {
      unresolvedSubjects.add(row.subject);
      rejects.push({ row: row.row, field: "subject", message: `এই কোর্সে "${row.subject}" বিষয়টি নেই।` });
      continue;
    }

    let topicId: string | null = null;
    if (row.topic) {
      const found = topicCandidates(row.topic)
        .map((candidate) => topicByName.get(`${subject.id}::${normalise(candidate)}`))
        .find(Boolean);
      if (!found) {
        unresolvedTopics.add(`${subject.title_bn} → ${row.topic}`);
        rejects.push({ row: row.row, field: "topic", message: `বিষয়ের অধীনে "${row.topic}" টপিকটি নেই।` });
        continue;
      }
      topicId = found.id;
    }

    let subtopicId: string | null = null;
    if (row.subtopic && topicId) {
      const found = subtopicByName.get(`${topicId}::${normalise(row.subtopic)}`);
      if (!found) {
        rejects.push({ row: row.row, field: "subtopic", message: `টপিকের অধীনে "${row.subtopic}" সাবটপিকটি নেই।` });
        continue;
      }
      subtopicId = found.id;
    }

    // Slot label from the file's slot number + any time range in the note,
    // exactly as the legacy importer does, so both produce the same labels.
    const label = row.slot
      ? `${["১ম", "২য়", "৩য়", "৪র্থ", "৫ম", "৬ষ্ঠ", "৭ম", "৮ম"][row.slot - 1] ?? `${row.slot} নং`} স্লট`
      : "১ম স্লট";
    planned.push({
      row: row.row,
      date: row.routineDate as string,
      subjectId: subject.id,
      topicId,
      subtopicId,
      titleBn: row.topic || subject.title_bn,
      minutes: row.minutes,
      note: row.note,
      slotLabel: label,
      priority: priorityFromSlot(label),
    });
  }

  // ---- Duplicates inside the file itself (same day + subject + topic + slot).
  const seen = new Set<string>();
  const deduped: Planned[] = [];
  for (const row of planned) {
    const key = [row.date, row.subjectId, row.topicId ?? "-", row.slotLabel].join("|");
    if (seen.has(key)) {
      rejects.push({ row: row.row, field: "duplicate", message: "একই দিনে একই স্লটে একই বিষয়/টপিক দুইবার আছে।" });
      continue;
    }
    seen.add(key);
    deduped.push(row);
  }

  // ---- Conflicts with what the plan already holds.
  const { data: existingRows } = await supabase
    .from("routines")
    .select("id, routine_date, subject_id, topic_id, slot_label")
    .eq("plan_id", plan.id);
  const existing = existingRows ?? [];
  const existingByKey = new Map(
    existing.map((row) => [
      [row.routine_date, row.subject_id ?? "-", row.topic_id ?? "-", row.slot_label ?? "-"].join("|"),
      row.id as string,
    ]),
  );

  const toInsert: Planned[] = [];
  const toUpdate: { id: string; row: Planned }[] = [];
  let skipped = 0;
  for (const row of deduped) {
    const key = [row.date, row.subjectId, row.topicId ?? "-", row.slotLabel].join("|");
    const match = existingByKey.get(key);
    if (match) {
      if (body.importMode === "update" || body.importMode === "replace") {
        toUpdate.push({ id: match, row });
      } else {
        skipped += 1;
      }
      continue;
    }
    toInsert.push(row);
  }

  const summary = {
    fileName: body.filename,
    courseId: body.courseId,
    planId: plan.id,
    planTitle: plan.title_bn,
    startDate,
    total: rawRows.length,
    valid: deduped.length,
    rejected: rejects.length,
    rejectedRows: rejects.slice(0, 200),
    skipped,
    toInsert: toInsert.length,
    toUpdate: toUpdate.length,
    missingSubjects: [...unresolvedSubjects],
    missingTopics: [...unresolvedTopics],
    dateRange: deduped.length
      ? [
          deduped.map((row) => row.date).sort()[0],
          deduped.map((row) => row.date).sort().at(-1),
        ]
      : null,
    /** First 50 resolved rows, for the wizard's preview table. */
    preview: deduped.slice(0, 50).map((row) => ({
      row: row.row,
      day: null as number | null,
      date: row.date,
      subject: subjects.find((subject) => subject.id === row.subjectId)?.title_bn ?? "",
      topic: row.titleBn,
      priority: row.priority,
      slot: row.slotLabel,
      minutes: row.minutes,
    })),
  };

  if (body.mode === "dry_run") {
    return NextResponse.json({ mode: "dry_run", ...summary }, { headers: { "Cache-Control": "no-store" } });
  }

  if (toInsert.length === 0 && toUpdate.length === 0) {
    return NextResponse.json(
      { error: "নতুন বা হালনাগাদ করার মতো কোনো বৈধ সারি নেই।", ...summary },
      { status: 422 },
    );
  }

  // ---- Batch record first, so a failed write still leaves a trace.
  const { data: batch } = await supabase
    .from("routine_import_batches")
    .insert({
      course_id: body.courseId,
      plan_id: plan.id,
      file_name: body.filename,
      file_size: body.fileSize ?? null,
      mode: body.importMode,
      status: "pending",
      total_rows: rawRows.length,
      rejected_rows: rejects.length,
      skipped_rows: skipped,
      errors: rejects.slice(0, 200),
      created_by: user.id,
    })
    .select("id")
    .single();
  const batchId = batch?.id as string | undefined;

  const payload = toInsert.map((row) => {
    const meta = weekMeta(row.date);
    return {
      course_id: plan.course_id,
      plan_id: plan.id,
      kind: "daily" as const,
      routine_date: row.date,
      week_start: meta.weekStart,
      week_index: meta.weekIndex,
      slot_label: row.slotLabel,
      target_bn: row.note || null,
      task_kind: "study" as const,
      title_bn: row.titleBn,
      title_en: row.titleBn,
      subject_id: row.subjectId,
      topic_id: row.topicId,
      subtopic_id: row.subtopicId,
      minutes: row.minutes,
      focus_note_bn: row.note || null,
      // Draft by default: an upload must never become student-visible on its own.
      status: "draft" as const,
      created_by: user.id,
    };
  });

  try {
    if (body.importMode === "replace" && existing.length > 0) {
      // Only THIS plan's rows, and only inside the file's own date window — a
      // replacement must not reach into another plan or another month.
      const dates = deduped.map((row) => row.date).sort();
      const { error: deleteError } = await supabase
        .from("routines")
        .delete()
        .eq("plan_id", plan.id)
        .gte("routine_date", dates[0])
        .lte("routine_date", dates.at(-1));
      if (deleteError) throw new Error(deleteError.message);
    }

    if (payload.length > 0) {
      const { error } = await supabase.from("routines").insert(payload);
      if (error) throw new Error(error.message);
    }

    for (const item of toUpdate) {
      const meta = weekMeta(item.row.date);
      const { error } = await supabase
        .from("routines")
        .update({
          minutes: item.row.minutes,
          focus_note_bn: item.row.note || null,
          target_bn: item.row.note || null,
          topic_id: item.row.topicId,
          subtopic_id: item.row.subtopicId,
          week_start: meta.weekStart,
          week_index: meta.weekIndex,
        })
        .eq("id", item.id)
        .eq("plan_id", plan.id);
      if (error) throw new Error(error.message);
    }
  } catch (error) {
    if (batchId) {
      await supabase
        .from("routine_import_batches")
        .update({ status: "failed", notes: (error as Error).message, completed_at: new Date().toISOString() })
        .eq("id", batchId);
    }
    return NextResponse.json(
      { error: `ইমপোর্ট ব্যর্থ: ${(error as Error).message}` },
      { status: 500 },
    );
  }

  if (batchId) {
    await supabase
      .from("routine_import_batches")
      .update({
        status: "completed",
        imported_rows: payload.length + toUpdate.length,
        completed_at: new Date().toISOString(),
      })
      .eq("id", batchId);
  }

  // Keep the plan's declared window honest with what actually landed.
  const dates = deduped.map((row) => row.date).sort();
  await supabase
    .from("routine_plans")
    .update({
      start_date: plan.start_date ?? dates[0],
      end_date: existing.length === 0 ? dates.at(-1) : undefined,
      updated_by: user.id,
    })
    .eq("id", plan.id);

  await supabase.from("audit_logs").insert({
    actor_id: user.id,
    action: "routine_plan.import",
    entity_type: "routine_plans",
    entity_id: plan.id,
    details: {
      batch_id: batchId,
      mode: body.importMode,
      inserted: payload.length,
      updated: toUpdate.length,
      rejected: rejects.length,
      skipped,
    },
  });

  return NextResponse.json({
    ok: true,
    batchId,
    inserted: payload.length,
    updated: toUpdate.length,
    rejected: rejects.length,
    skipped,
    rejectedRows: rejects.slice(0, 200),
    status: "draft",
  });
}

/** GET — the downloadable course-aware template, so the wizard never invents one. */
export async function GET(request: Request) {
  const guard = await requireApiPermission("routine.manage");
  if ("error" in guard) return guard.error;

  const url = new URL(request.url);
  const courseId = url.searchParams.get("courseId");
  if (!courseId) return NextResponse.json({ error: "courseId প্রয়োজন।" }, { status: 422 });

  const supabase = getAdminClient();
  const { data: subjects } = await supabase
    .from("subjects")
    .select("id, title_bn")
    .eq("course_id", courseId)
    .order("sort_order")
    .limit(3);

  const header = "day,date,subject,topic,subtopic,minutes,slot,note";
  const rows = (subjects ?? []).map((subject, index) =>
    [
      index + 1,
      "",
      subject.title_bn,
      "",
      "",
      60,
      index + 1,
      "নমুনা সারি — বিষয় ও টপিক আপনার সিলেবাস থেকে বসিয়ে নিন",
    ].join(","),
  );

  return new NextResponse([header, ...rows].join("\n"), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="routine-template-${courseId.slice(0, 8)}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}

/** Exported for the unit tests; keeps the digit normaliser in one place. */
export { toLatinDigits };
