# BCS question-frequency data — how to feed it in

Date: 2026-12-10
Related: `docs/bcs-syllabus-audit.md` (what the syllabus should contain),
`supabase/migrations/20270113000000_evidence_driven_priority.sql` (what turns
counts into badges).

The printed **"প্রশ্ন বিশ্লেষণ (৩৫তম–৫০তম)"** pages in Preceptors' Digest are a
matrix: one row per subtopic, one column per exam (৩৫তম through ৫০তম), and a
question count in each cell. This document is the path from those pages to the
P1/P2/P3 badge a student sees.

---

## 1 · Why the order matters

Until this change, nothing connected the two halves:

```
question_frequency  ──✗──►  subtopics.metadata.priority  ──►  syllabus page badge
   (real counts)                (hand-assigned label)
```

So counting questions changed nothing visible. Now:

```
question_frequency ──► jh_subtopic_frequency() ──► jh_apply_derived_priorities()
                                                          │
                                                          ▼
                                          subtopics.metadata.priority
                                                          │
                                                          ▼
                                              syllabus page P1/P2/P3
```

The evidence is **never** invented: a subtopic with no counted rows is left
exactly as a human set it.

---

## 2 · Fill the templates

Ten files in `docs/frequency-templates/`, one per subject, already contain every
active subtopic in the live syllabus with the subject and topic names spelled
exactly as the database has them:

| File | Subject | Rows |
| --- | --- | --- |
| `01-bangla.csv` | বাংলা ভাষা ও সাহিত্য | 59 |
| `02-english.csv` | English Language & Literature | 58 |
| `03-bd.csv` | বাংলাদেশ বিষয়াবলি | 80 |
| `04-international.csv` | আন্তর্জাতিক বিষয়াবলি | 64 |
| `05-geography.csv` | ভূগোল, পরিবেশ ও দুর্যোগ | 42 |
| `06-science.csv` | সাধারণ বিজ্ঞান | 52 |
| `07-ict.csv` | কম্পিউটার ও তথ্যপ্রযুক্তি | 62 |
| `08-math.csv` | গাণিতিক যুক্তি | 44 |
| `09-mental.csv` | মানসিক দক্ষতা | 29 |
| `10-ethics.csv` | নৈতিকতা, মূল্যবোধ ও সুশাসন | 41 |

Columns: `subject, topic, subtopic, 35th … 50th, source_title`.

Rules:

- **A cell is a number, `-` for zero, or blank for "not counted yet".**
  Blank and `-` are different: `-` means you looked and the answer was zero;
  blank means the page hasn't been entered.
- **Bangla numerals are fine** (`২`, `৪`) — the converter normalises them.
- Do not rename, merge or reorder rows. `subject`/`topic`/`subtopic` are the join
  key; if a name stops matching, that row is reported rather than guessed.
- One row per subtopic. The book's grouped rows (e.g. "শব্দ, শব্দভাণ্ডার") map to
  the closest subtopic; where the book has no match, leave the cells blank and
  tell me — that is a syllabus gap, not a data gap.

> The ৩৫তম–৫০তম columns are **not** one exam per column in the newer sense:
> they are the 16 papers from the 35th to the 50th BCS. The converter writes
> `exam_name = "<n>তম বিসিএস প্রিলিমিনারি"`.

---

## 3 · Check it before importing

```bash
node scripts/bcs-frequency-import.mjs --check
```

Then, for any subject where you can read the printed total row (most of these
pages print one under each year column), pass it in. This is the whole point of
the checksum — a misread digit makes a column stop adding up:

```bash
node scripts/bcs-frequency-import.mjs --check --totals 35=25,36=18,37=21,38=25,39=5,40=19,41=22,42=9,43=23,44=19,45=20,46=25,47=20,48=16,49=15,50=18
```

For English Language those are the totals actually printed on the page. If your
transcription and the book disagree, the script exits non-zero and names the
column — **fix it before importing**.

---

## 4 · Import

```bash
node scripts/bcs-frequency-import.mjs --out .tmp/frequency-long.csv
```

Then, in the admin UI at **/admin/frequency**, upload that file. The importer:

- resolves `subject` → `topic` → `subtopic` against the live syllabus and
  **reports** any name it cannot place (it never drops a row silently);
- accepts up to 2,000 rows per upload, so import one subject at a time — the
  ten files are already split that way for this reason;
- upserts on `(course, exam, year, subject, topic, subtopic)`, so re-importing
  a corrected file replaces rather than doubles the counts.

---

## 5 · Apply the badges

Badges only move when you ask. The safe default fills gaps and leaves every
hand-assigned badge alone:

```bash
# action: "derive_priorities", overwriteHuman: false
```

Review the result on `/syllabus/bcs`. When you are satisfied that the measured
data is better than the hand labels, re-run with `overwriteHuman: true`.

Both return a summary — `updated`, `skipped_human`, `no_signal` — so nothing is
applied blind.

### How a band becomes a badge

| Papers a subtopic appeared in | Total questions | Badge |
| --- | --- | --- |
| 8 or more | 12 or more | **P1** |
| 4 or more | any | **P2** |
| 2–3 | any | **P3** |
| 0–1 | any | *none — the human badge stands* |

Thresholds are absolute, not in-course tertiles, so a thinly-counted subject
yields no P1s rather than a forced third of them. They live in one place
(`src/lib/exams/priority-derivation.ts`) and are mirrored in the SQL function;
both are unit-tested against the same cases.

---

## 6 · What was observed while reading the photos

English Language is the one table legible enough to sanity-check, and its
existing hand labels hold up:

| Row | Counted (partial read) | Badge today | Verdict |
| --- | --- | --- | --- |
| Vocabularies/Words | heaviest row, 8 4 5 5 2 6 3 6 3 5 | P1 (synonyms/antonyms/word) | correct |
| Corrections | 4 3 5 3 3 2 3 4 1 2 4 | P1 | correct |
| Idioms & phrases | 4 1 3 3 5 2 3 5 1 3 | P1 | correct |
| The Adverb | 4s and 2s across 46th–49th | P2 (`Adjective and Adverb`) | probably P1 once counted |
| Gerund / Participle | 1s, absent in most papers | — | correctly low |
| Clause | appears late, 1s and a 3 | P2 | about right |

That is why this work is a data-entry problem and not a redesign: the existing
labels are broadly aligned with the evidence, and the few rows that look
under-weighted need a full, checksummed count before anything is changed.
