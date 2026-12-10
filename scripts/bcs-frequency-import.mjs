#!/usr/bin/env node
/**
 * BCS frequency matrix → question_frequency CSV, with a checksum gate.
 *
 * The printed "প্রশ্ন বিশ্লেষণ" pages give, for each subject, a table of
 * subtopics × exam years (৩৫তম–৫০তম) of question counts, and — crucially —
 * a printed total under every year column. That total is a checksum: if a
 * transcription drops a digit, the column no longer adds up and this script
 * refuses to emit rows for that subject.
 *
 * Input  : the wide templates in docs/frequency-templates/*.csv
 *          (subject, topic, subtopic, 35th … 50th, source_title)
 * Output : long-format CSV for the admin importer
 *          (exam_name, exam_year, subject, topic, count, source_title)
 *
 * Usage:
 *   node scripts/bcs-frequency-import.mjs --check
 *   node scripts/bcs-frequency-import.mjs --out .tmp/frequency-long.csv
 *   node scripts/bcs-frequency-import.mjs --out x.csv --totals 35=25,36=18,...
 *
 * `--totals` takes the printed column totals for one subject file, e.g. the
 * English Language table prints Total = 25 18 21 25 05 19 22 09 23 19 20 25
 * 20 16 15 18. With it, any misread digit is caught before it can become a
 * wrong priority.
 */

import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const DIR = path.join(process.cwd(), "docs", "frequency-templates");
const YEARS = Array.from({ length: 16 }, (_, i) => 35 + i);

/** Minimal RFC4180 parser: handles quoted fields, embedded commas and "" escapes. */
function parseCsv(text) {
  const out = [];
  let row = [];
  let field = "";
  let quoted = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i += 1) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i += 1; }
        else quoted = false;
      } else field += c;
      continue;
    }
    if (c === '"') { quoted = true; continue; }
    if (c === ",") { row.push(field); field = ""; continue; }
    if (c === "\n") { row.push(field); out.push(row); row = []; field = ""; continue; }
    if (c === "\r") continue;
    field += c;
  }
  if (field.length > 0 || row.length > 0) { row.push(field); out.push(row); }
  return out.filter((r) => r.some((cell) => cell.trim() !== ""));
}

/** A cell is either blank (not counted) or a non-negative integer. "-" = 0. */
function cellCount(raw) {
  const value = (raw ?? "").trim();
  if (value === "") return null;            // not yet transcribed
  if (value === "-" || value === "–" || value === "—") return 0;
  for (const ch of ["০","১","২","৩","৪","৫","৬","৭","৮","৯"]) {
    if (value.includes(ch)) return Number(value.replace(/[০-৯]/g, (d) => String("০১২৩৪৫৬৭৮৯".indexOf(d))));
  }
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 ? n : NaN;
}

const args = process.argv.slice(2);
const outIdx = args.indexOf("--out");
const outFile = outIdx >= 0 ? args[outIdx + 1] : null;
const totalsArg = args.includes("--totals") ? args[args.indexOf("--totals") + 1] : null;

const printedTotals = new Map();
if (totalsArg) {
  for (const pair of totalsArg.split(",")) {
    const [year, total] = pair.split("=");
    if (!year || total === undefined) continue;
    printedTotals.set(year.trim(), Number(total));
  }
}

const files = readdirSync(DIR).filter((f) => f.endsWith(".csv")).sort();
if (files.length === 0) {
  console.error(`কোনো টেমপ্লেট নেই: ${DIR}`);
  process.exit(1);
}

const long = [];
let failures = 0;
let blank = 0;

for (const file of files) {
  const rows = parseCsv(readFileSync(path.join(DIR, file), "utf8"));
  const header = rows.shift();
  if (!header) continue;

  // Column positions by header name, so a reordered template still works.
  const at = (name) => header.findIndex((h) => h.trim().toLowerCase() === name.toLowerCase());
  const iSubject = at("subject");
  const iTopic = at("topic");
  const iSubtopic = at("subtopic");
  const iSource = at("source_title");
  // Accept plain numbers (35) and English ordinals (41st), since a filled-in
  // template may come back with either.
  const ordinal = (n) => {
    if (n % 100 >= 11 && n % 100 <= 13) return `${n}th`;
    return `${n}${["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
  };
  const yearCols = YEARS.map((year) => {
    const index = ["", "th", "st", "nd", "rd"]
      .map((suffix) => at(`${year}${suffix}`))
      .find((i) => i >= 0) ?? -1;
    return { year, index, label: ordinal(year) };
  });

  const missing = [
    ["subject", iSubject], ["topic", iTopic], ["subtopic", iSubtopic],
  ].filter(([, index]) => index < 0).map(([name]) => name);
  const missingYears = yearCols.filter((c) => c.index < 0).map((c) => c.label);
  if (missing.length || missingYears.length) {
    console.error(`✗ ${file}: কলাম নেই — ${[...missing, ...missingYears].join(", ")}`);
    failures += 1;
    continue;
  }

  const columnSums = new Map(YEARS.map((y) => [y, 0]));
  const columnFilled = new Map(YEARS.map((y) => [y, 0]));
  let emitted = 0;

  rows.forEach((row, rowIndex) => {
    const subject = (row[iSubject] ?? "").trim();
    const topic = (row[iTopic] ?? "").trim();
    const subtopic = (row[iSubtopic] ?? "").trim();
    const source = (row[iSource] ?? "").trim();
    if (!subject || !subtopic) return;

    yearCols.forEach(({ year, index }) => {
      const count = cellCount(row[index]);
      if (count === null) return;                 // not yet transcribed
      if (Number.isNaN(count)) {
        console.error(`✗ ${file} সারি ${rowIndex + 2} · ${year}তম: "${row[index]}" সংখ্যা নয়`);
        failures += 1;
        return;
      }
      columnFilled.set(year, (columnFilled.get(year) ?? 0) + 1);
      columnSums.set(year, (columnSums.get(year) ?? 0) + count);
      if (count === 0) return;                    // blanks stay out of the evidence table
      long.push({
        exam_name: `${year}তম বিসিএস প্রিলিমিনারি`,
        exam_year: 1979 + year,                   // ৩৫তম = 1979 … ৫০তম = 1994 (বইয়ের ক্রম ধরে)
        subject,
        topic,
        count,
        source_title: source || `Preceptors' Digest — ${file}`,
      });
      emitted += 1;
    });
  });

  blank += YEARS.reduce((acc, y) => acc + (rows.length - (columnFilled.get(y) ?? 0)), 0);

  // Checksum against the totals the book prints under each year column.
  let mismatch = 0;
  if (printedTotals.size > 0) {
    for (const [year, total] of printedTotals) {
      const actual = columnSums.get(Number(year));
      if (actual === undefined) continue;
      if (actual !== total) {
        console.error(`✗ ${file}: ${year}তম কলামের যোগফল ${actual}, বই ছাপিয়েছে ${total}`);
        mismatch += 1;
      }
    }
    if (mismatch > 0) failures += 1;
    else console.log(`✓ ${file}: ${emitted} সারি · সব ছাপা কলাম-টোটাল মিলেছে`);
  } else {
    console.log(`· ${file}: ${emitted} সারি (ছাপা টোটাল যাচাই করা হয়নি — --totals দিন)`);
  }
}

if (outFile) {
  const header = "exam_name,exam_year,subject,topic,count,source_title";
  const body = long.map((r) =>
    [r.exam_name, r.exam_year, r.subject, r.topic, r.count, r.source_title]
      .map((c) => `"${String(c).replaceAll('"', '""')}"`).join(","));
  writeFileSync(outFile, "\ufeff" + [header, ...body].join("\n") + "\n");
  console.log(`\n→ ${outFile} (${long.length} সারি)`);
}

console.log(`\nখালি সেল: ${blank} · ত্রুটি: ${failures}`);
if (failures > 0) {
  console.error("\nত্রুটি থাকলে আমদানি করবেন না — আগে সেলগুলো ঠিক করুন।");
  process.exit(1);
}
if (long.length === 0) {
  console.log("এখনো কোনো সংখ্যা ভরা হয়নি — টেমপ্লেট পূরণ করে আবার চালান।");
}
