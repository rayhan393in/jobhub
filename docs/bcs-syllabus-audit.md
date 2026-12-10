# BCS Preliminary syllabus — audit against the printed book

Date: 2026-12-10
Source: three photographs of the printed "Syllabus for BCS Preliminary Test"
(Preceptors' BCS guide), supplied by the product owner.
Scope: course `bcs` only.

This file records what the book says, what the database held, and what was
changed. It is the decision trail for
`supabase/migrations/20270112000000_bcs_syllabus_book_alignment.sql`.

---

## 1 · Verdict

| Layer | Result |
| --- | --- |
| Subjects and marks | **Exact.** 10 subjects, 200 marks, in book order. No change. |
| Marks splits printed by the book | **Already present** as subtopics. No change. |
| Topics | **Exact** at 55. No topic added, renamed or retired. |
| Subtopics | 26 book lines were missing. **Added.** |
| Priorities | 2 rows carried none. **Fixed.** |

Before this change the tree was 10 subjects / 55 topics / 505 active
subtopics. After: 10 / 55 / 531.

---

## 2 · The traps in the photographs

Two things in the book look like data and are not.

**The right-hand numbers are page numbers, not marks.** In বাংলাদেশ বিষয়াবলি,
আন্তর্জাতিক বিষয়াবলি, গাণিতিক যুক্তি and সাধারণ বিজ্ঞান each block carries a
small numeral on the right. They are page references:

- the six গাণিতিক যুক্তি topics each read `০৪`, which would total 24 against a
  20-mark subject;
- বাংলাদেশ বিষয়াবলি reads ০৩ / ০৩ / ০৩ / ০৩ / ০২, where the final `02` sits in
  the gutter of a two-page spread.

So there is **no topic-level marks table to encode** other than the four real
splits below. `topics.metadata.marks` was deliberately not invented.

**The book offers Phrasal Verb twice** — once under A. Parts of Speech, once
under F. Words. English `Vocabulary` already owns `Phrasal Verbs`, and the repo's
standing rule is that a subject must not hold the same title twice
(`tests/db/bcs-taxonomy-unify.test.ts`). The second copy was not added.

---

## 3 · Subjects and marks — already exact

Book table, matched row for row against `subjects.weight`:

| # | Subject | Marks | weight | ✓ |
| --- | --- | --- | --- | --- |
| 1 | বাংলা ভাষা ও সাহিত্য | ৩০ | 30 | ✓ |
| 2 | English Language and Literature | ৩০ | 30 | ✓ |
| 3 | বাংলাদেশ বিষয়াবলি | ২৫ | 25 | ✓ |
| 4 | আন্তর্জাতিক বিষয়াবলি | ২৫ | 25 | ✓ |
| 5 | ভূগোল (বাংলাদেশ ও বিশ্ব), পরিবেশ ও দুর্যোগ ব্যবস্থাপনা | ১০ | 10 | ✓ |
| 6 | সাধারণ বিজ্ঞান | ১৫ | 15 | ✓ |
| 7 | কম্পিউটার ও তথ্য প্রযুক্তি | ১৫ | 15 | ✓ |
| 8 | গাণিতিক যুক্তি | ২০ | 20 | ✓ |
| 9 | মানসিক দক্ষতা | ১৫ | 15 | ✓ |
| 10 | নৈতিকতা, মূল্যবোধ ও সুশাসন | ১৫ | 15 | ✓ |
| | **মোট** | **২০০** | **200** | ✓ |

### The four real marks splits

| Block | Book | Present as |
| --- | --- | --- |
| বাংলা | ভাষা ১৫ / সাহিত্য ১৫ (প্রাচীন ও মধ্যযুগ ০৫ + আধুনিক ১০) | topics `বাংলা ভাষা ও ব্যাকরণ` + `প্রাচীন ও মধ্যযুগের বাংলা সাহিত্য` / `আধুনিক বাংলা সাহিত্য` |
| English | PART-I Language ১৫ / PART-II Literature ১৫ | topics `Grammar`+`Vocabulary`+`Composition` / `English Literature` |
| ICT | কম্পিউটার ১০ / তথ্যপ্রযুক্তি ০৫ | topics 1–5 (কম্পিউটার) / topic 6 `আধুনিক তথ্যপ্রযুক্তি` |
| গাণিতিক যুক্তি | ৬টি টপিক × ০৪ | six topics; the `04`s are **page numbers** — see §2 |

Bangla's ভাষা block enumerates প্রয়োগ-অপপ্রয়োগ, বানান ও বাক্য শুদ্ধি,
পারিভাষিক শব্দ, ধ্বনি/বর্ণ/শব্দ/পদ/বাক্য, প্রত্যয়, সন্ধি ও সমাস — all present.

---

## 4 · What was added (26 rows)

Every row lands under the topic the book puts it in, carries
`metadata.priority` (P1–P3) and `metadata.book_ref` (the exact book line it
answers), and gets a 60-day first-study assignment.

### English — PART-I Language, 15 marks (11 rows)

Under `Grammar`:

| Book line | Row | Priority |
| --- | --- | --- |
| A. Parts of Speech → The Noun: **The Determiner** | `Determiner` | P1 |
| A. → The Noun: **The Gender; The Number** | `Gender and Number` | P1 |
| A. → The Verb: **The Finite; The Non-finite** | `Finite and Non-finite Verb` | P1 |
| A. → The Non-finite: **participles** | `Participle` | P2 |
| A. → The Non-finite: **infinitives** | `Infinitive` | P2 |
| A. → The Non-finite: **gerund** | `Gerund` | P2 |
| A. → **The Linking Verb** | `Linking Verb` | P2 |
| A. → **Modals** | `Modals` | P1 |
| C. Clauses → The Subordinate Clause: **The Noun Clause** | `Noun Clause (Subordinate)` | P2 |
| C. → **The Adjective Clause** | `Adjective Clause (Subordinate)` | P2 |
| C. → **The Adverbial Clause & its types** | `Adverbial Clause (Subordinate)` | P2 |

Already covered, unchanged: Noun, Pronoun, Adjective, Adverb, Preposition,
Conjunction, Tense, Voice, Right Form of Verbs, Transformation, Sentence
Correction, Subject-Verb Agreement, Article, Idioms & Phrases, Corrections,
Words (Synonyms/Antonyms/Spelling/usage/word formation), Composition.

### ICT — কম্পিউটার ১০ / তথ্যপ্রযুক্তি ০৫ (9 rows)

| Book line | Row | Under | Priority |
| --- | --- | --- | --- |
| কম্পিউটার পেরিফেরালস (Keyboard, Mouse, Scanner, OCR) | `Computer Peripherals` | কম্পিউটার মৌলিক ধারণা | P2 |
| কম্পিউটারের পারফরম্যান্স | `Computer Performance` | কম্পিউটার মৌলিক ধারণা | P2 |
| দৈনন্দিন জীবনে কম্পিউটার | `Computer in Practical Fields` | কম্পিউটার মৌলিক ধারণা | P2 |
| এমবেডেড কম্পিউটার | `Embedded Computer` | কম্পিউটার মৌলিক ধারণা | P2 |
| ক্লায়েন্ট-সার্ভার ম্যানেজমেন্ট | `Client-Server Management` | Internet ও Networking | P2 |
| সেলুলার ডাটা নেটওয়ার্ক (2G/3G/4G) | `Cellular Data Network` | Internet ও Networking | P2 |
| স্মার্টফোন | `Smartphone Technology` | আধুনিক তথ্যপ্রযুক্তি | P2 |
| নিত্য প্রয়োজনীয় কম্পিউটিং (ই-মেইল, ফ্যাক্স) | `Daily-Use Computing Technology` | আধুনিক তথ্যপ্রযুক্তি | P2 |
| বড় প্রতিষ্ঠান ও সেবা (Google, Microsoft, IBM) | `Tech-Giant Services and News` | আধুনিক তথ্যপ্রযুক্তি | P3 |

Already covered, unchanged: CPU/ALU/Memory/Storage/History/Generations/Types,
number systems, OS, database, programming, virus/firewall, internet/WWW/LAN-MAN-WAN/
Wi-Fi, e-commerce, AI, robotics, cloud, social networking, cyber crime.

### Ethics — নৈতিকতা, মূল্যবোধ ও সুশাসন, 15 marks (6 rows)

The book's Ethics block is written as governance *outcomes*; the tree had five
topic buckets but none of these angles. All six land under `সুশাসন`:

| Book line | Row | Priority |
| --- | --- | --- |
| Relation between Values and Good Governance | `মূল্যবোধ ও সুশাসনের সম্পর্ক` | P1 |
| General Perception of Values and Good Governance | `মূল্যবোধ ও সুশাসন সম্পর্কে সাধারণ ধারণা` | P2 |
| Importance of Values and Good Governance in the life of an individual | `মূল্যবোধ ও সুশাসনের গুরুত্ব` | P1 |
| Impact of Values and Good Governance in national development | `জাতীয় উন্নয়নে সুশাসনের প্রভাব` | P1 |
| How the element of Good Governance can be established in society | `সমাজে সুশাসন প্রতিষ্ঠার উপায়` | P2 |
| The benefit of Good Governance and the cost of its absence | `সুশাসনের সুফল ও অবহেলার ক্ষতি` | P1 |

### Bangla (priority repair, no new rows)

`পদ` and `প্রয়োগ ও অপ্রয়োগ` were created by `20261219000000_bcs_taxonomy_unify.sql`
as targets for question classification but shipped without a priority, so they
never entered `priority_mix` or the first-read ordering. Both are now P1 — they
mirror `শব্দ ও পদ` (P1) and `প্রয়োগ ও অপ্রয়োগ` (P1) in the ভাষা block.
They are **not** duplicates and were not removed: the V4 migration relies on
them as filing targets.

---

## 5 · Deliberately not changed

**Mental Ability.** The book names six areas; the tree models five by skill
family:

| Book | Tree topic | Verdict |
| --- | --- | --- |
| Verbal Reasoning | Verbal Reasoning | direct match |
| Problem Solving | *(none)* | no home — spread across Numerical/Logical |
| Spelling and Language | partially Verbal Reasoning → Spelling | partial |
| Mechanical Reasoning | Mechanical Reasoning | direct match |
| Space Relation | Spatial Reasoning | same thing, different name |
| Numerical Ability | Numerical Reasoning | same thing, different name |

Restructuring would have meant retiring rows that questions already point at,
to gain nothing the exam engine can use. The 29 existing subtopics already cover
analogy, classification, series, coding-decoding, blood relation, direction,
mirror/water image and mechanical concepts. Left as is; noted here so the
mapping is not rediscovered later.

**BD, International, Geography, Science, Math.** The book's prose is broader in
places and the tree is denser in others; every book heading has a home. The
`Math 6 × 08` topic weights have no column to live in (topics carry no weight
field, and the 08s are page numbers), so they exist as marks knowledge only.

**No renames, retirements or deletions.** All references survived.

---

## 6 · Also fixed in this change

`src/app/api/admin/study-plan/route.ts` pinned BCS to the **retired** placeholder
shape `10 subjects / 137 topics / 366 subtopics`, so the study-plan publish
checklist had been failing for BCS since the 55-topic syllabus landed. It now
pins `10 / 55 / 531` and reads its denominators from the same constants it
checks against.

---

## 7 · How this is enforced

`tests/db/bcs-syllabus-book-alignment.test.ts` asserts: the shape stays
10/55/200, exactly 26 rows are added with a priority and a `book_ref`, the
English parts of speech and clause types exist by name, no subject holds a
duplicate title, every `priority_mix` caption matches its rows, the two Bangla
rows are prioritised, no study-plan unit is left unassigned, and a second run is
a no-op.

`tests/db/bcs-taxonomy-unify.test.ts` and `tests/db/petrobangla.test.ts` had
their pinned counts moved 505 → 531.
