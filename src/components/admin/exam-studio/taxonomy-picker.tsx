"use client";

import * as React from "react";
import { ChevronDown, ChevronRight, CircleDot, Layers, Sparkles } from "lucide-react";
import { cn } from "@/lib/cn";
import type { DraftSection, MicroTopic, Subtopic, Topic } from "./types";

/**
 * Four-level cascading drill-down: subject → topic → subtopic → micro-topic.
 *
 * Every level is optional and the selection semantics are explicit, because
 * this is where a "narrow" paper silently becomes a "wide" one:
 *
 *   subject only           → sample from the whole subject
 *   + topic                → all subtopics under that topic
 *   + subtopic, no micro   → the whole subtopic
 *   + micro topic          → strictly that branch
 *
 * The component therefore never enforces "fill every level"; it only records
 * what was picked and hands ids back to the parent section, which the SQL
 * selector treats as an AND of the levels that are present.
 */
export function TaxonomyPicker({
  section,
  subjectTitle,
  topics,
  subtopics,
  microTopics,
  onChange,
  disabled,
}: {
  section: DraftSection;
  subjectTitle: string;
  topics: Topic[];
  subtopics: Subtopic[];
  microTopics: MicroTopic[];
  onChange: (patch: Partial<DraftSection>) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = React.useState(false);
  const [openTopics, setOpenTopics] = React.useState<Set<string>>(() => new Set());
  const [openSubtopics, setOpenSubtopics] = React.useState<Set<string>>(() => new Set());

  const subjectTopics = React.useMemo(
    () => topics.filter((topic) => topic.subject_id === section.subjectId),
    [topics, section.subjectId],
  );

  const subtopicsOf = React.useCallback(
    (topicId: string) => subtopics.filter((subtopic) => subtopic.topic_id === topicId),
    [subtopics],
  );
  const microsOf = React.useCallback(
    (subtopicId: string) => microTopics.filter((micro) => micro.subtopic_id === subtopicId),
    [microTopics],
  );

  const toggleTopic = (topicId: string) => {
    const selected = section.topicIds.includes(topicId);
    const nextTopics = selected
      ? section.topicIds.filter((id) => id !== topicId)
      : [...section.topicIds, topicId];

    // Deselecting a topic drops its subtopics and micro topics: keeping them
    // would widen the paper by accident — the opposite of what "remove" means.
    const removedSubtopics = new Set(subtopicsOf(topicId).map((subtopic) => subtopic.id));
    const nextSubtopics = section.subtopicIds.filter((id) => !removedSubtopics.has(id));
    const removedMicros = new Set(
      microTopics.filter((micro) => removedSubtopics.has(micro.subtopic_id)).map((micro) => micro.id),
    );
    const nextMicros = section.microTopicIds.filter((id) => !removedMicros.has(id));

    onChange({ topicIds: nextTopics, subtopicIds: nextSubtopics, microTopicIds: nextMicros });
  };

  const toggleSubtopic = (subtopicId: string, topicId: string) => {
    const active = section.subtopicIds.includes(subtopicId);
    if (active) {
      const nextSubtopics = section.subtopicIds.filter((id) => id !== subtopicId);
      const removedMicros = new Set(microsOf(subtopicId).map((micro) => micro.id));
      onChange({
        subtopicIds: nextSubtopics,
        microTopicIds: section.microTopicIds.filter((id) => !removedMicros.has(id)),
      });
      return;
    }
    // Picking a subtopic implies its topic, so the AND never contradicts itself.
    const nextTopics = section.topicIds.includes(topicId)
      ? section.topicIds
      : [...section.topicIds, topicId];
    onChange({ topicIds: nextTopics, subtopicIds: [...section.subtopicIds, subtopicId] });
  };

  const toggleMicro = (microId: string, subtopicId: string, topicId: string) => {
    const active = section.microTopicIds.includes(microId);
    if (active) {
      onChange({ microTopicIds: section.microTopicIds.filter((id) => id !== microId) });
      return;
    }
    const nextTopics = section.topicIds.includes(topicId) ? section.topicIds : [...section.topicIds, topicId];
    const nextSubtopics = section.subtopicIds.includes(subtopicId)
      ? section.subtopicIds
      : [...section.subtopicIds, subtopicId];
    onChange({ topicIds: nextTopics, subtopicIds: nextSubtopics, microTopicIds: [...section.microTopicIds, microId] });
  };

  const depthLabel =
    section.microTopicIds.length > 0
      ? `মাইক্রো-টপিক · ${section.microTopicIds.length}`
      : section.subtopicIds.length > 0
        ? `সাবটপিক · ${section.subtopicIds.length}`
        : section.topicIds.length > 0
          ? `টপিক · ${section.topicIds.length}`
          : "সম্পূর্ণ বিষয়";

  const scopeHint =
    section.microTopicIds.length > 0
      ? "শুধু নির্বাচিত মাইক্রো-টপিক থেকে প্রশ্ন আসবে"
      : section.subtopicIds.length > 0
        ? "নির্বাচিত সাবটপিকের সব প্রশ্ন থেকে নেওয়া হবে"
        : section.topicIds.length > 0
          ? "নির্বাচিত টপিকের সব সাবটপিক থেকে প্রশ্ন আসবে"
          : "পুরো বিষয় থেকে প্রশ্ন আসবে";

  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)]">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-2 px-2.5 py-2 text-left"
        aria-expanded={open}
        disabled={disabled}
      >
        {open ? (
          <ChevronDown className="size-3.5 shrink-0 text-[var(--text-subtle)]" aria-hidden />
        ) : (
          <ChevronRight className="size-3.5 shrink-0 text-[var(--text-subtle)]" aria-hidden />
        )}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[0.75rem] font-semibold text-[var(--text)]">{subjectTitle}</span>
          <span className="mt-0.5 flex items-center gap-1 text-[0.625rem] text-[var(--text-subtle)]">
            <Layers className="size-2.5" aria-hidden /> {depthLabel}
          </span>
        </span>
        <span className="shrink-0 rounded-full bg-[var(--brand-soft)] px-2 py-0.5 text-[0.625rem] font-bold tabular-nums text-[var(--brand)]">
          {section.count} নম্বর
        </span>
      </button>

      {open ? (
        <div className="border-t border-[var(--border)] px-2 py-2">
          <p className="mb-1.5 flex items-start gap-1 text-[0.5625rem] leading-relaxed text-[var(--text-subtle)]">
            <Sparkles className="mt-px size-2.5 shrink-0" aria-hidden />
            {scopeHint}। কোনো স্তর না বাছলে উপরের স্তরই প্রযোজ্য।
          </p>

          <ul className="max-h-64 space-y-0.5 overflow-y-auto pr-1">
            {subjectTopics.length === 0 ? (
              <li className="px-1 py-1.5 text-[0.625rem] text-[var(--text-subtle)]">এই বিষয়ে কোনো টপিক নেই।</li>
            ) : null}
            {subjectTopics.map((topic) => {
              const topicSelected = section.topicIds.includes(topic.id);
              const topicOpen = openTopics.has(topic.id);
              const children = subtopicsOf(topic.id);
              return (
                <li key={topic.id}>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() =>
                        setOpenTopics((current) => {
                          const next = new Set(current);
                          if (next.has(topic.id)) next.delete(topic.id);
                          else next.add(topic.id);
                          return next;
                        })
                      }
                      className="rounded p-0.5 text-[var(--text-subtle)] hover:text-[var(--text)]"
                      aria-label={topicOpen ? "সাবটপিক গোপন করুন" : "সাবটপিক দেখান"}
                      disabled={disabled || children.length === 0}
                    >
                      {children.length === 0 ? (
                        <span className="block size-3" />
                      ) : topicOpen ? (
                        <ChevronDown className="size-3" aria-hidden />
                      ) : (
                        <ChevronRight className="size-3" aria-hidden />
                      )}
                    </button>
                    <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-lg px-1 py-0.5 hover:bg-[var(--surface-muted)]">
                      <input
                        type="checkbox"
                        checked={topicSelected}
                        onChange={() => toggleTopic(topic.id)}
                        disabled={disabled}
                        className="size-3 shrink-0 rounded accent-[var(--brand)]"
                      />
                      <span
                        className={cn(
                          "truncate text-[0.6875rem]",
                          topicSelected ? "font-semibold text-[var(--text)]" : "text-[var(--text-muted)]",
                        )}
                      >
                        {topic.title_bn}
                      </span>
                      <span className="shrink-0 text-[0.5625rem] text-[var(--text-subtle)]">{children.length}</span>
                    </label>
                  </div>

                  {topicOpen ? (
                    <ul className="ml-5 space-y-0.5 border-l border-dashed border-[var(--border)] pl-1.5">
                      {children.map((subtopic) => {
                        const subtopicSelected = section.subtopicIds.includes(subtopic.id);
                        const subtopicOpen = openSubtopics.has(subtopic.id);
                        const micros = microsOf(subtopic.id);
                        return (
                          <li key={subtopic.id}>
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() =>
                                  setOpenSubtopics((current) => {
                                    const next = new Set(current);
                                    if (next.has(subtopic.id)) next.delete(subtopic.id);
                                    else next.add(subtopic.id);
                                    return next;
                                  })
                                }
                                className="rounded p-0.5 text-[var(--text-subtle)] hover:text-[var(--text)]"
                                aria-label={subtopicOpen ? "মাইক্রো-টপিক গোপন করুন" : "মাইক্রো-টপিক দেখান"}
                                disabled={disabled || micros.length === 0}
                              >
                                {micros.length === 0 ? (
                                  <span className="block size-2.5" />
                                ) : subtopicOpen ? (
                                  <ChevronDown className="size-2.5" aria-hidden />
                                ) : (
                                  <ChevronRight className="size-2.5" aria-hidden />
                                )}
                              </button>
                              <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-lg px-1 py-0.5 hover:bg-[var(--surface-muted)]">
                                <input
                                  type="checkbox"
                                  checked={subtopicSelected}
                                  onChange={() => toggleSubtopic(subtopic.id, topic.id)}
                                  disabled={disabled}
                                  className="size-3 shrink-0 rounded accent-[var(--brand)]"
                                />
                                <span
                                  className={cn(
                                    "truncate text-[0.625rem]",
                                    subtopicSelected ? "font-semibold text-[var(--text)]" : "text-[var(--text-muted)]",
                                  )}
                                >
                                  {subtopic.title_bn}
                                </span>
                                {micros.length > 0 ? (
                                  <span className="shrink-0 text-[0.5625rem] text-[var(--text-subtle)]">
                                    {micros.length} মাইক্রো
                                  </span>
                                ) : null}
                              </label>
                            </div>

                            {subtopicOpen ? (
                              <ul className="ml-4 space-y-0.5 border-l border-dashed border-[var(--border)] pl-1.5">
                                {micros.map((micro) => {
                                  const microSelected = section.microTopicIds.includes(micro.id);
                                  return (
                                    <li key={micro.id}>
                                      <label className="flex min-w-0 cursor-pointer items-center gap-1.5 rounded-lg px-1 py-0.5 hover:bg-[var(--surface-muted)]">
                                        <input
                                          type="checkbox"
                                          checked={microSelected}
                                          onChange={() => toggleMicro(micro.id, subtopic.id, topic.id)}
                                          disabled={disabled}
                                          className="size-3 shrink-0 rounded accent-[var(--brand)]"
                                        />
                                        <CircleDot className="size-2.5 shrink-0 text-[var(--text-subtle)]" aria-hidden />
                                        <span
                                          className={cn(
                                            "truncate text-[0.625rem]",
                                            microSelected ? "font-semibold text-[var(--text)]" : "text-[var(--text-muted)]",
                                          )}
                                        >
                                          {micro.title_bn}
                                        </span>
                                      </label>
                                    </li>
                                  );
                                })}
                              </ul>
                            ) : null}
                          </li>
                        );
                      })}
                    </ul>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
