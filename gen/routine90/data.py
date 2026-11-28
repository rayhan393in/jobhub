# -*- coding: utf-8 -*-
"""JobHub — ৯০ দিনের BCS Preliminary রুটিন (V4): source of truth.

স্পেসিফিকেশন: "BCS Preliminary — ৯০ দিনের পূর্ণাঙ্গ রুটিন, P3 অথবা P4"
(BCS_90_Day_Routine_One_of_P3_or_P4.pdf)।

দিন ১ = ২৮ নভেম্বর ২০২৬ (শনিবার) · দিন ৯০ = ২৫ ফেব্রুয়ারি ২০২৭।

প্রতিদিন তিনটি স্লট — MCQ/Revision কলাম নেই, মোট ৩ ঘণ্টা ৪৫ মিনিট:
    🔴 P1 Main      ২ ঘণ্টা        (120 min)  band = p1
    🟠 P2 Second    ১ ঘণ্টা        ( 60 min)  band = p2
    🟢 P3 অথবা P4   ৪৫ মিনিট       ( 45 min)  band = p3

নিয়ম (স্পেসিফিকেশন অনুযায়ী):
  * P1 ও P2-এর বিন্যাস অপরিবর্তিত, প্রতিদিন আলাদা Subject;
  * প্রথম ৬১ দিন P3, শেষ ২৯ দিন P4 — কোনো দিন P3 ও P4 একসঙ্গে নয়;
  * P4-এর ৫৫টি Topic ২৯ দিনে শেষ করতে দিন ৬২–৮৭-এ একই P4 ব্লকে
    দুটি করে Topic আছে (২৬ × ২ = ৫২) এবং দিন ৮৮–৯০-এ একটি করে (৩) = ৫৫;
    দুটিই P4-এর, P3 নয়।

P1/P2/P3-এর টপিক ও সাবটপিক স্পেসিফিকেশনের টেবিল থেকে হুবহু
ট্রান্সক্রাইব করা — em dash (—) দিয়ে টপিক ও সাবটপিক আলাদা করা।
"""

from datetime import date, timedelta

START = date(2026, 11, 28)
DAYS = 90

# রুটিনের সারিতে দেখানো নাম। DB-র subjects.slug ডান দিকে।
SUBJECT_LABEL = {
    "bangla": "বাংলা ভাষা ও সাহিত্য",
    "english": "English Language & Literature",
    "bd": "বাংলাদেশ বিষয়াবলি",
    "international": "আন্তর্জাতিক বিষয়াবলি",
    "math": "গাণিতিক যুক্তি",
    "mental": "মানসিক দক্ষতা",
    "ethics": "নৈতিকতা, মূল্যবোধ ও সুশাসন",
    "geography": "ভূগোল, পরিবেশ ও দুর্যোগ ব্যবস্থাপনা",
    "science": "সাধারণ বিজ্ঞান",
    "ict": "কম্পিউটার ও তথ্যপ্রযুক্তি",
}

SUBJECT_SLUGS = [k for k in SUBJECT_LABEL]

# slot_label-এর শুরু ("P1 Main" / "P2 Second" / "P3/P4 Third") অপরিবর্তিত রাখা
# হয়েছে, কারণ src/lib/routine-priorities.ts ওই prefix দিয়েই সারি গ্রুপ করে।
SLOTS = {
    "p1": {"label": "P1 Main · ২ ঘণ্টা", "minutes": 120},
    "p2": {"label": "P2 Second · ১ ঘণ্টা", "minutes": 60},
    "p3": {"label": "P3/P4 Third · ৪৫ মিনিট", "minutes": 45},
}

# ফেজ কেবল দিনের ব্যান্ড বোঝায় — বিষয়ের নাম নয়, কারণ প্রতিদিন বিষয় বদলায়।
PHASES = [
    (1, 30, "ফেজ ১"),
    (31, 60, "ফেজ ২"),
    (61, 90, "ফেজ ৩"),
]


def phase_for_day(day: int) -> str:
    for lo, hi, label in PHASES:
        if lo <= day <= hi:
            return label
    raise ValueError(day)


def date_for_day(day: int) -> date:
    return START + timedelta(days=day - 1)


# ── P1 (Main) — (দিন, subject_key, টপিক, [সাবটপিক]) ───────────────────────
MAIN = [
    (1, "bangla", "বাংলা ব্যাকরণ", ["ধ্বনি ও বর্ণ"]),
    (2, "bangla", "বাংলা ব্যাকরণ", ["শব্দ ও পদ"]),
    (3, "bangla", "বাংলা ব্যাকরণ", ["সন্ধি"]),
    (4, "bangla", "বাংলা ব্যাকরণ", ["সমাস"]),
    (5, "bangla", "রবীন্দ্রনাথ", ["জীবনী", "কাব্যগ্রন্থ", "উপন্যাস", "নাটক", "ছোটগল্প"]),
    (6, "bangla", "কাজী নজরুল ইসলাম", ["জীবনী", "কাব্যগ্রন্থ", "কবিতা", "গান"]),
    (7, "bangla", "প্রাচীন ও মধ্যযুগ", ["চর্যাপদ", "মঙ্গলকাব্য", "বৈষ্ণব পদাবলি"]),
    (8, "bangla", "অন্যান্য সাহিত্যিক", ["মাইকেল", "বঙ্কিমচন্দ্র", "শরৎচন্দ্র", "বেগম রোকেয়া"]),
    (9, "english", "Parts of Speech", []),
    (10, "english", "Tense", []),
    (11, "english", "Subject-Verb Agreement", []),
    (12, "english", "Articles", []),
    (13, "english", "Prepositions", []),
    (14, "english", "Idioms & Phrases", []),
    (15, "english", "Spelling", []),
    (16, "bd", "ভাষা আন্দোলন", ["১৯৫২", "রাষ্ট্রভাষা আন্দোলন", "শহিদ"]),
    (17, "bd", "মুক্তিযুদ্ধ", ["পটভূমি", "সেক্টর", "কমান্ডার", "মুজিবনগর সরকার", "অভিযান", "বিজয়"]),
    (18, "bd", "বঙ্গবন্ধু ও স্বাধীনতা", ["স্বাধীনতার ঘোষণা", "ঐতিহাসিক ভাষণ"]),
    (19, "bd", "বাংলাদেশের সংবিধান ও রাষ্ট্রব্যবস্থা", ["রাষ্ট্রপতি", "প্রধানমন্ত্রী", "সংসদ", "বিচার বিভাগ"]),
    (20, "bd", "মুক্তিযুদ্ধের আন্তর্জাতিক প্রেক্ষাপট", ["বিশ্বশক্তি", "স্বীকৃতি", "আন্তর্জাতিক সহায়তা"]),
    (21, "international", "জাতিসংঘ", ["UNGA", "Security Council", "ICJ", "Secretariat"]),
    (22, "international", "আন্তর্জাতিক সংস্থা", ["WHO", "UNESCO", "UNICEF", "ILO", "FAO"]),
    (23, "international", "আঞ্চলিক সংস্থা", ["SAARC", "ASEAN", "EU", "OIC"]),
    (24, "international", "আন্তর্জাতিক চুক্তি", ["Paris Agreement", "জলবায়ু চুক্তি"]),
    (25, "geography", "বাংলাদেশের ভূগোল", ["অবস্থান", "সীমানা", "আয়তন", "বিভাগ", "জেলা"]),
    (26, "geography", "বাংলাদেশের নদ-নদী", ["প্রধান নদী", "উপনদী", "শাখানদী"]),
    (27, "geography", "পরিবেশ দূষণ", ["বায়ু", "পানি", "মাটি", "শব্দ"]),
    (28, "geography", "জলবায়ু পরিবর্তন", ["Global Warming", "Greenhouse Effect"]),
    (29, "geography", "প্রাকৃতিক দুর্যোগ", ["বন্যা", "ঘূর্ণিঝড়", "জলোচ্ছ্বাস", "ভূমিকম্প"]),
    (30, "science", "মানবদেহ", ["রক্ত", "হৃদপিণ্ড", "শ্বাসতন্ত্র", "পরিপাকতন্ত্র"]),
    (31, "science", "রোগ ও স্বাস্থ্য", ["সংক্রামক রোগ", "রোগজীবাণু", "টিকা", "রোগ প্রতিরোধ"]),
    (32, "science", "ভিটামিন ও পুষ্টি", ["ভিটামিন", "খনিজ", "অভাবজনিত রোগ"]),
    (33, "science", "বিদ্যুৎ ও চুম্বকত্ব", ["কারেন্ট", "ভোল্টেজ", "রোধ", "চৌম্বকত্ব"]),
    (34, "science", "আলো ও শব্দ", ["প্রতিফলন", "প্রতিসরণ", "তরঙ্গ"]),
    (35, "ict", "কম্পিউটার মৌলিক ধারণা", ["Hardware", "Software", "CPU"]),
    (36, "ict", "কম্পিউটার মেমোরি", ["RAM", "ROM", "Cache", "Storage"]),
    (37, "ict", "Internet ও Networking", ["LAN", "MAN", "WAN", "IP", "DNS"]),
    (38, "ict", "Cyber Security", ["Virus", "Malware", "Phishing", "Encryption"]),
    (39, "ict", "Web Technology", ["WWW", "Browser", "Search Engine", "URL"]),
    (40, "math", "শতকরা", ["শতকরা নির্ণয়", "বৃদ্ধি", "হ্রাস"]),
    (41, "math", "অনুপাত ও সমানুপাত", []),
    (42, "math", "লাভ-ক্ষতি ও ছাড়", []),
    (43, "math", "গড় ও বয়স", []),
    (44, "math", "সময় ও কাজ", []),
    (45, "math", "সময়, দূরত্ব ও গতি", []),
    (46, "math", "ভগ্নাংশ ও সরলীকরণ", []),
    (47, "mental", "Number Series", []),
    (48, "mental", "Analogy", []),
    (49, "mental", "Classification", []),
    (50, "mental", "Missing Number", []),
    (51, "ethics", "সুশাসন", ["সংজ্ঞা", "বৈশিষ্ট্য", "মূলনীতি"]),
    (52, "ethics", "স্বচ্ছতা ও জবাবদিহিতা", []),
    (53, "ethics", "নৈতিকতা", ["সংজ্ঞা", "প্রকৃতি", "নৈতিক মূল্যবোধ"]),
    (54, "ethics", "জনসেবা ও পেশাগত নৈতিকতা", []),
    (55, "ethics", "সততা ও নিরপেক্ষতা", []),
    (56, "bangla", "Revision + previous BCS questions", []),
    (57, "english", "Revision + previous BCS questions", []),
    (58, "international", "Revision + previous BCS questions", []),
    (59, "science", "Revision + previous BCS questions", []),
    (60, "math", "Revision + previous BCS questions", []),
    (61, "ethics", "Revision + previous BCS questions", []),
    (62, "english", "Revision + previous BCS questions", []),
    (63, "international", "Revision + previous BCS questions", []),
    (64, "science", "Revision + previous BCS questions", []),
    (65, "math", "Revision + previous BCS questions", []),
    (66, "ethics", "Revision + previous BCS questions", []),
    (67, "english", "Revision + previous BCS questions", []),
    (68, "international", "Revision + previous BCS questions", []),
    (69, "science", "Revision + previous BCS questions", []),
    (70, "math", "Revision + previous BCS questions", []),
    (71, "ethics", "Revision + previous BCS questions", []),
    (72, "english", "Revision + previous BCS questions", []),
    (73, "international", "Revision + previous BCS questions", []),
    (74, "science", "Revision + previous BCS questions", []),
    (75, "math", "Revision + previous BCS questions", []),
    (76, "ethics", "Revision + previous BCS questions", []),
    (77, "english", "Revision + previous BCS questions", []),
    (78, "international", "Revision + previous BCS questions", []),
    (79, "science", "Revision + previous BCS questions", []),
    (80, "math", "Revision + previous BCS questions", []),
    (81, "ethics", "Revision + previous BCS questions", []),
    (82, "english", "Revision + previous BCS questions", []),
    (83, "international", "Revision + previous BCS questions", []),
    (84, "science", "Revision + previous BCS questions", []),
    (85, "math", "Revision + previous BCS questions", []),
    (86, "ethics", "Revision + previous BCS questions", []),
    (87, "english", "Revision + previous BCS questions", []),
    (88, "international", "Revision + previous BCS questions", []),
    (89, "science", "Revision + previous BCS questions", []),
    (90, "math", "Revision + previous BCS questions", []),
]

# ── P2 (Second) — (দিন, subject_key, টপিক, [সাবটপিক]) ─────────────────────
SECOND = [
    (1, "science", "পদার্থের অবস্থা ও ধর্ম", []),
    (2, "english", "Voice", []),
    (3, "math", "বীজগণিত", ["সূত্র", "উৎপাদক", "রাশি"]),
    (4, "english", "Narration", []),
    (5, "mental", "Coding-Decoding", []),
    (6, "science", "পরমাণু ও অণু", []),
    (7, "math", "সূচক ও লগারিদম", []),
    (8, "mental", "Direction Sense", []),
    (9, "bangla", "কারক ও বিভক্তি", ["কর্তৃ", "কর্ম", "করণ", "সম্প্রদান", "অপাদান", "অধিকরণ"]),
    (10, "bd", "সংবিধান", ["প্রস্তাবনা", "মূলনীতি", "সংশোধনী", "তফসিল"]),
    (11, "international", "বিশ্বযুদ্ধ", ["প্রথম ও দ্বিতীয় বিশ্বযুদ্ধ"]),
    (12, "ict", "Number System", ["Binary", "Decimal", "Octal", "Hexadecimal"]),
    (13, "ethics", "আইনের শাসন", ["Rule of Law"]),
    (14, "science", "রাসায়নিক বিক্রিয়া", ["অম্ল", "ক্ষার", "লবণ", "pH"]),
    (15, "math", "সরল ও দ্বিঘাত সমীকরণ", []),
    (16, "mental", "Blood Relation", []),
    (17, "english", "Transformation of Sentences", []),
    (18, "geography", "বিশ্ব ভূগোল", ["মহাদেশ", "মহাসাগর", "দেশ", "রাজধানী"]),
    (19, "bangla", "উপসর্গ ও প্রত্যয়", ["বাংলা ও সংস্কৃত উপসর্গ", "কৃৎ ও তদ্ধিত প্রত্যয়"]),
    (20, "international", "স্নায়ুযুদ্ধ", ["Cold War", "দ্বিমেরু বিশ্ব"]),
    (21, "ict", "Operating System", []),
    (22, "bd", "ছয় দফা ও গণঅভ্যুত্থান", ["১৯৬৬", "১৯৬৯"]),
    (23, "ethics", "গণতন্ত্র ও নাগরিকত্ব", []),
    (24, "english", "Right Form of Verbs", []),
    (25, "science", "মৌল ও পর্যায় সারণি", []),
    (26, "math", "জ্যামিতি", ["ত্রিভুজ", "চতুর্ভুজ", "বৃত্ত"]),
    (27, "mental", "Ranking & Arrangement", []),
    (28, "bangla", "বাক্যতত্ত্ব", ["বাক্যের শ্রেণিবিভাগ", "গঠন", "রূপান্তর"]),
    (29, "bd", "১৯৭০ সালের নির্বাচন", []),
    (30, "international", "IMF ও World Bank", []),
    (31, "geography", "পাহাড়, পর্বত ও মালভূমি", []),
    (32, "ict", "Input ও Output Devices", []),
    (33, "ethics", "দুর্নীতি", ["কারণ", "প্রভাব", "প্রতিরোধ"]),
    (34, "english", "Synonyms & Antonyms", []),
    (35, "math", "পরিমিতি", ["ক্ষেত্রফল", "পরিসীমা", "আয়তন"]),
    (36, "science", "বল, গতি ও নিউটনের সূত্র", []),
    (37, "mental", "Letter Series", []),
    (38, "geography", "বাংলাদেশের বন ও প্রাকৃতিক সম্পদ", []),
    (39, "bangla", "শুদ্ধ বানান ও বাক্য শুদ্ধিকরণ", []),
    (40, "bd", "প্রশাসন ও স্থানীয় সরকার", []),
    (41, "international", "NATO ও সামরিক জোট", []),
    (42, "ict", "Logic Gates ও Boolean Algebra", []),
    (43, "ethics", "নাগরিক সনদ", ["Citizen Charter"]),
    (44, "english", "Error Correction", []),
    (45, "science", "কাজ, শক্তি ও ক্ষমতা", []),
    (46, "mental", "Mathematical Operations", []),
    (47, "geography", "উপকূলীয় অঞ্চল ও সুন্দরবন", []),
    (48, "math", "ল.সা.গু ও গ.সা.গু", []),
    (49, "bangla", "লিঙ্গ ও বচন", []),
    (50, "international", "বিপ্লব ও রাজনৈতিক পরিবর্তন", []),
    (51, "bd", "নির্বাচন ব্যবস্থা ও সাংবিধানিক প্রতিষ্ঠান", []),
    (52, "ict", "Computer Software", []),
    (53, "english", "Analogy", []),
    (54, "science", "তাপ ও তাপগতিবিদ্যা", []),
    (55, "math", "মিশ্রণ ও ঐকিক নিয়ম", []),
    (56, "mental", "Puzzle & Seating Arrangement", []),
    (57, "ethics", "অংশগ্রহণমূলক শাসন", []),
    (58, "geography", "Revision of P2 topics", []),
    (59, "bangla", "Revision of P2 topics", []),
    (60, "bd", "Revision of P2 topics", []),
    (61, "international", "Revision of P2 topics", []),
    (62, "ict", "Revision of P2 topics", []),
    (63, "geography", "Revision of P2 topics", []),
    (64, "ethics", "Revision of P2 topics", []),
    (65, "bangla", "Revision of P2 topics", []),
    (66, "bd", "Revision of P2 topics", []),
    (67, "international", "Revision of P2 topics", []),
    (68, "geography", "Revision of P2 topics", []),
    (69, "ict", "Revision of P2 topics", []),
    (70, "english", "Revision of P2 topics", []),
    (71, "bangla", "Revision of P2 topics", []),
    (72, "ethics", "Revision of P2 topics", []),
    (73, "bd", "Revision of P2 topics", []),
    (74, "geography", "Revision of P2 topics", []),
    (75, "international", "Revision of P2 topics", []),
    (76, "science", "Revision of P2 topics", []),
    (77, "math", "Revision of P2 topics", []),
    (78, "ict", "Revision of P2 topics", []),
    (79, "mental", "Revision of P2 topics", []),
    (80, "english", "Revision of P2 topics", []),
    (81, "bangla", "Revision of P2 topics", []),
    (82, "ethics", "Revision of P2 topics", []),
    (83, "bd", "Revision of P2 topics", []),
    (84, "geography", "Revision of P2 topics", []),
    (85, "international", "Revision of P2 topics", []),
    (86, "science", "Revision of P2 topics", []),
    (87, "math", "Revision of P2 topics", []),
    (88, "ict", "Revision of P2 topics", []),
    (89, "mental", "Revision of P2 topics", []),
    (90, "ethics", "Revision of P2 topics", []),
]

# ── P3 (দিন ১–৬১) অথবা P4 (দিন ৬২–৯০) — (দিন, [(subject_key, টপিক, [সাবটপিক])])
# দিন ৬২–৮৭-এ দুটি entry, বাকিতে একটি।
THIRD = [
    (1, [("english", "Clauses & Phrases", [])]),
    (2, [("bd", "বাংলাদেশের অর্থনীতি", ["GDP", "GNI", "মাথাপিছু আয়", "প্রবৃদ্ধি"])]),
    (3, [("international", "আন্তর্জাতিক বাণিজ্য", ["WTO", "বাণিজ্য চুক্তি"])]),
    (4, [("mental", "Statement & Conclusion", [])]),
    (5, [("english", "Modifiers", [])]),
    (6, [("bd", "বাজেট ও রাজস্ব", ["জাতীয় বাজেট", "কর", "উন্নয়ন ব্যয়"])]),
    (7, [("geography", "জলবায়ু", ["মৌসুমি বায়ু", "বৃষ্টিপাত", "ঋতু"])]),
    (8, [("ict", "Database ও DBMS", [])]),
    (9, [("international", "আন্তর্জাতিক মানবাধিকার", [])]),
    (10, [("mental", "Syllogism", [])]),
    (11, [("bd", "কৃষি ও শিল্প", ["কৃষি উৎপাদন", "RMG", "রপ্তানি"])]),
    (12, [("bangla", "পারিভাষিক শব্দ", ["বাংলা পরিভাষা", "ইংরেজি পরিভাষা"])]),
    (13, [("math", "সেট ও ফাংশন", [])]),
    (14, [("ethics", "মানবাধিকার ও মৌলিক স্বাধীনতা", [])]),
    (15, [("geography", "বায়ুমণ্ডল ও বায়ুপ্রবাহ", [])]),
    (16, [("english", "Gerund, Infinitive & Participle", [])]),
    (17, [("ict", "Programming Language", [])]),
    (18, [("international", "শরণার্থী ও অভিবাসন", [])]),
    (19, [("mental", "Cause & Effect", [])]),
    (20, [("english", "Sentence Completion", [])]),
    (21, [("bd", "ব্যাংকিং ও আর্থিক ব্যবস্থা", ["বাংলাদেশ ব্যাংক", "বাণিজ্যিক ব্যাংক"])]),
    (22, [("science", "উদ্ভিদবিজ্ঞান", ["সালোকসংশ্লেষণ", "উদ্ভিদ কোষ"])]),
    (23, [("bangla", "শব্দার্থ", ["সমার্থক", "বিপরীতার্থক", "এক কথায় প্রকাশ"])]),
    (24, [("math", "ধারার যোগফল", ["Sequence & Series"])]),
    (25, [("ethics", "সামাজিক ন্যায়বিচার", [])]),
    (26, [("ict", "Algorithm ও Flowchart", [])]),
    (27, [("international", "নিরস্ত্রীকরণ ও পারমাণবিক চুক্তি", [])]),
    (28, [("mental", "Logical Deduction", [])]),
    (29, [("english", "Pronoun Reference", [])]),
    (30, [("geography", "জীববৈচিত্র্য ও বাস্তুতন্ত্র", [])]),
    (31, [("bd", "জনসংখ্যা ও মানবসম্পদ", ["শিক্ষা", "স্বাস্থ্য", "জনসংখ্যা"])]),
    (32, [("bangla", "বাগধারা ও প্রবাদ-প্রবচন", [])]),
    (33, [("math", "পরিসংখ্যান", ["গড়", "মধ্যক", "প্রচুরক"])]),
    (34, [("ethics", "নারী ও পুরুষের সমতা", [])]),
    (35, [("science", "জেনেটিক্স", ["DNA", "RNA", "বংশগতি"])]),
    (36, [("geography", "দুর্যোগ ব্যবস্থাপনা", ["প্রস্তুতি", "সতর্কীকরণ", "পুনর্বাসন"])]),
    (37, [("international", "আন্তর্জাতিক সংঘাত ও চলমান ঘটনা", [])]),
    (38, [("mental", "Statement & Assumption", [])]),
    (39, [("english", "Conjunctions", [])]),
    (40, [("ict", "AI ও Machine Learning", [])]),
    (41, [("bd", "জ্বালানি ও প্রাকৃতিক সম্পদ", [])]),
    (42, [("science", "পরিবেশবিজ্ঞান ও বাস্তুতন্ত্র", [])]),
    (43, [("bangla", "সাহিত্যিক পরিচিতি", ["ছদ্মনাম", "উপাধি", "সাহিত্য পুরস্কার"])]),
    (44, [("ethics", "অন্তর্ভুক্তিমূলক উন্নয়ন", [])]),
    (45, [("geography", "ভূমিধস, খরা ও নদীভাঙন", [])]),
    (46, [("ict", "IoT", [])]),
    (47, [("math", "সম্ভাবনা", [])]),
    (48, [("international", "আন্তর্জাতিক সম্মেলন ও সামিট", [])]),
    (49, [("english", "Poetry & Poets", [])]),
    (50, [("bd", "বৈদেশিক সম্পর্ক ও উন্নয়ন পরিকল্পনা", [])]),
    (51, [("mental", "Course of Action", [])]),
    (52, [("science", "ধাতু, অধাতু ও সংকর ধাতু", [])]),
    (53, [("bangla", "ছোটগল্প ও নাট্যসাহিত্য", ["গল্পকার", "নাট্যকার", "বিখ্যাত রচনা"])]),
    (54, [("math", "করণী", [])]),
    (55, [("geography", "দুর্যোগ ঝুঁকি হ্রাস", [])]),
    (56, [("ethics", "সরকারি নীতি ও প্রশাসন", [])]),
    (57, [("ict", "E-governance ও ডিজিটাল সেবা", [])]),
    (58, [("mental", "Word Formation", [])]),
    (59, [("international", "আফ্রিকান ইউনিয়ন ও অন্যান্য সংস্থা", [])]),
    (60, [("english", "Novelists & Novels", [])]),
    (61, [("bd", "মেগা প্রকল্প", [])]),
    (62, [("geography", "মানচিত্র ও সময় অঞ্চল", []), ("bd", "প্রাচীন ও মধ্যযুগের বাংলা", ["রাজবংশ", "শাসনব্যবস্থা"])]),
    (63, [("english", "Literary Movements", []), ("science", "জৈবপ্রযুক্তি", [])]),
    (64, [("english", "Literary Terms", []), ("ict", "Cloud Computing", [])]),
    (65, [("mental", "Paper Folding & Cutting", []), ("geography", "অক্ষাংশ ও দ্রাঘিমাংশ", [])]),
    (66, [("english", "Literary Quotations", []), ("bangla", "ভাষার ইতিহাস", ["বাংলা ভাষার উৎপত্তি ও ক্রমবিকাশ"])]),
    (67, [("bd", "ব্রিটিশ শাসন", ["পলাশীর যুদ্ধ", "স্থায়ী বন্দোবস্ত"]), ("science", "বিবর্তন", [])]),
    (68, [("ict", "Blockchain", []), ("mental", "Mirror & Water Image", [])]),
    (69, [("geography", "সমুদ্র, প্রণালি ও দ্বীপ", []), ("english", "Literary Awards", [])]),
    (70, [("ethics", "আন্তর্জাতিক নৈতিক মানদণ্ড", []), ("bangla", "ভাষা ও উপভাষা", ["আঞ্চলিক ভাষা", "সাধু ও চলিত রীতি"])]),
    (71, [("math", "স্থানাঙ্ক জ্যামিতি", []), ("bd", "বঙ্গভঙ্গ ও নবজাগরণ", [])]),
    (72, [("science", "শিল্প রসায়ন", []), ("ict", "Big Data", [])]),
    (73, [("mental", "Embedded Figures", []), ("geography", "মরুভূমি ও তৃণভূমি", [])]),
    (74, [("english", "Literary Periods", []), ("international", "উপনিবেশবাদ ও স্বাধীনতা আন্দোলন", [])]),
    (75, [("ethics", "টেকসই উন্নয়ন", []), ("bangla", "অনুবাদ", ["বাংলা থেকে ইংরেজি", "ইংরেজি থেকে বাংলা"])]),
    (76, [("math", "অসমতা", []), ("bd", "জাতীয় প্রতীক ও দিবস", [])]),
    (77, [("science", "পলিমার ও দৈনন্দিন রসায়ন", []), ("ict", "Robotics", [])]),
    (78, [("mental", "Cube & Dice", []), ("geography", "আন্তর্জাতিক পরিবেশ সংস্থা", [])]),
    (79, [("english", "Major Literary Works", []), ("international", "বিশ্ব ভূরাজনীতি", ["Geopolitics"])]),
    (80, [("ethics", "নৈতিক দর্শন", []), ("bangla", "সাময়িকী ও পত্রিকা", ["সম্পাদক", "প্রকাশকাল"])]),
    (81, [("math", "বিন্যাস ও সমাবেশ", []), ("bd", "সংস্কৃতি ও ঐতিহ্য", [])]),
    (82, [("science", "পারমাণবিক শক্তি", []), ("ict", "বাংলাদেশের ICT নীতি", [])]),
    (83, [("mental", "Figure Rotation", []), ("geography", "পরিবেশ সংরক্ষণ আইন", [])]),
    (84, [("english", "Drama & Dramatists", []), ("international", "সমুদ্রপথ ও কৌশলগত অঞ্চল", [])]),
    (85, [("ethics", "সামাজিক দায়িত্ব", []), ("bangla", "সাহিত্য আন্দোলন", ["নবজাগরণ", "আধুনিক সাহিত্য আন্দোলন"])]),
    (86, [("math", "তথ্য বিশ্লেষণ", []), ("bd", "পরিবহন ও যোগাযোগ", [])]),
    (87, [("science", "জ্বালানি ও পেট্রোকেমিক্যাল", []), ("ict", "Cyber Law", [])]),
    (88, [("mental", "Spatial Reasoning", [])]),
    (89, [("geography", "SDGs ও পরিবেশ", [])]),
    (90, [("english", "Major Authors", [])]),
]


def _index(rows, label):
    by_day = {}
    for row in rows:
        assert row[0] not in by_day, f"{label}: day {row[0]} appears twice"
        by_day[row[0]] = row
    missing = [d for d in range(1, DAYS + 1) if d not in by_day]
    assert not missing, f"{label}: missing days {missing}"
    return by_day


MAIN_BY_DAY = _index(MAIN, "MAIN")
SECOND_BY_DAY = _index(SECOND, "SECOND")
THIRD_BY_DAY = _index(THIRD, "THIRD")


# স্পেসিফিকেশনের নিয়ম — import হলেই ভাঙা রুটিন ধরা পড়বে।
assert sum(len(THIRD_BY_DAY[d][1]) for d in range(62, 91)) == 55, "P4 must cover 55 topics"
assert all(len(THIRD_BY_DAY[d][1]) == 1 for d in range(1, 62)), "days 1-61 are P3 only"
assert sum(len(THIRD_BY_DAY[d][1]) == 2 for d in range(62, 91)) == 26, "26 days carry two P4 topics"
for _day in range(1, DAYS + 1):
    _subjects = [MAIN_BY_DAY[_day][1], SECOND_BY_DAY[_day][1]]
    _subjects += [entry[0] for entry in THIRD_BY_DAY[_day][1]]
    assert len(_subjects) == len(set(_subjects)), f"day {_day}: subject repeated across slots"


def subject_for_day(day: int) -> str:
    """Which subject owns the P1 (Main) slot on a given day."""
    return MAIN_BY_DAY[day][1]
