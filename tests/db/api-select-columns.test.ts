import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { actAsService, createDatabase, migrate } from "./harness";

/**
 * Guard against a class of bug that is invisible until a page is opened:
 * a PostgREST `.select("a, b, c")` naming a column the table does not have.
 *
 * PostgREST rejects the whole request with 42703 (`column ... does not exist`)
 * as soon as ONE name is wrong, so a single stale column turns an entire
 * dashboard into an error banner — which is exactly what happened to
 * /admin/exam-automation (`config_version`, `resolved_at` on `exam_sync_logs`).
 *
 * This test parses the route handlers, resolves `.from("t").select(...)` pairs
 * and asserts every plain column name exists on the migrated schema. Embedded
 * resources (`subjects(title_bn)`), aliases, casts and aggregates are skipped
 * because their outer name is not a column on the from() table.
 */

const API_DIR = path.join(process.cwd(), "src", "app", "api");

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (full.endsWith(".ts") && !full.endsWith(".test.ts")) out.push(full);
  }
  return out;
}

/** Remove comments so `// .select("x")` in prose cannot create phantom calls. */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

/** A single quoted string literal: "..." , '...' or a backtick template. */
const LITERAL = String.raw`["\x60](?:\\.|(?!["\x60])[^\\])*["\x60]`;

/**
 * Read `const NAME = "a" + "b";` declarations into a lookup map. Done by hand
 * rather than with one clever regex: the literals may be double quoted, single
 * quoted or backticked, and the declaration may span several lines.
 */
function stringConstants(source: string): Map<string, string> {
  const map = new Map<string, string>();
  const decl = /const\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*/g;
  for (const match of source.matchAll(decl)) {
    const start = match.index! + match[0].length;
    let depth = 0;
    let end = start;
    let quote: string | null = null;
    for (; end < source.length; end += 1) {
      const ch = source[end];
      if (quote) {
        if (ch === "\\") end += 1;
        else if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") quote = ch;
      else if (ch === "(" || ch === "[" || ch === "{") depth += 1;
      else if (ch === ")" || ch === "]" || ch === "}") depth -= 1;
      else if (ch === ";" && depth === 0) break;
      else if (ch === "\n" && depth === 0) {
        // A declaration may continue on the next line with `+ "..."`, so only
        // stop when the following non-space character cannot continue it.
        const next = source.slice(end + 1).match(/^\s*([^\s])/);
        const cont = next && (next[1] === "+" || next[1] === '"' || next[1] === "'" || next[1] === "`");
        if (!cont) break;
      }
    }
    const value = collapse(source.slice(start, end));
    if (value) map.set(match[1], value);
  }
  return map;
}

/** Join the quoted literals of a concatenation expression into one string. */
function collapse(expression: string): string {
  const parts = [...expression.matchAll(new RegExp(LITERAL, "g"))];
  return parts.map((p) => p[0].slice(1, -1)).join("");
}


/** Extract the argument text of `.select(` starting at its index. */
function selectArguments(source: string, start: number): string {
  let depth = 0;
  for (let i = start; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return source.slice(start + 1, i);
    }
  }
  return "";
}

/** Extract the FIRST argument of `.select(...)` — later ones are options. */
function firstArgument(source: string, start: number): string {
  const all = selectArguments(source, start);
  let depth = 0;
  for (let i = 0; i < all.length; i += 1) {
    const ch = all[i];
    if (ch === "(" || ch === "[" || ch === "{") depth += 1;
    else if (ch === ")" || ch === "]" || ch === "}") depth -= 1;
    else if (ch === "," && depth === 0) return all.slice(0, i);
  }
  return all;
}

/**
 * Remove embedded-resource groups such as `courses(slug, title_bn)` or
 * `profiles:user_id (full_name)`: their inner names belong to another table,
 * and the outer alias is not a column, so both are out of scope here.
 */
function stripEmbedded(list: string): string {
  let out = "";
  let depth = 0;
  for (const ch of list) {
    if (ch === "(") {
      depth += 1;
      // Drop the alias that introduces the resource (e.g. `profiles:user_id `).
      out = out.replace(/[A-Za-z_][\w]*\s*:\s*[A-Za-z_][\w]*\s*$/, "");
      out = out.replace(/[A-Za-z_][\w]*\s*$/, "");
    } else if (ch === ")") {
      depth = Math.max(0, depth - 1);
    } else if (depth === 0) {
      out += ch;
    }
  }
  return out;
}

type Select = { file: string; table: string; columns: string[] };

function collectSelects(): Select[] {
  const found: Select[] = [];
  for (const file of walk(API_DIR)) {
    const source = stripComments(readFileSync(file, "utf8"));
    const constants = stringConstants(source);

    const fromRe = /\.from\(\s*["\x60]([a-z_][\w]*)["\x60]\s*\)/g;
    for (const match of source.matchAll(fromRe)) {
      const table = match[1];
      const after = match.index! + match[0].length;
      const selectAt = source.indexOf(".select(", after);
      // Stop pairing when another from() appears first (separate statement).
      if (selectAt === -1) continue;
      const nextFrom = source.slice(after).search(fromRe);
      if (nextFrom !== -1 && after + nextFrom < selectAt) continue;

      const rawArgument = firstArgument(source, selectAt + ".select".length).trim();
      let expression = rawArgument;
      let resolvedConstant: string | null = null;
      if (/^[A-Za-z_$][\w$]*$/.test(expression)) {
        const resolved = constants.get(expression);
        if (!resolved) continue; // imported/derived — cannot resolve statically
        // Already unquoted by stringConstants — do not collapse it twice.
        resolvedConstant = resolved;
      } else if (!/^["\x60]/.test(expression)) {
        continue; // ternary/conditional builder — not a literal
      }
      const selectList = resolvedConstant ?? collapse(expression);
      const list = stripEmbedded(selectList).split(",").map((c) => c.trim());
      const columns = list
        // Aggregates and JSON paths are not plain columns.
        .filter((c) => c && !c.includes("->"))
        // `alias:column` and `column::cast` — keep the real column name.
        .map((c) => (c.includes(":") ? c.split(":").pop()!.trim() : c))
        .map((c) => c.split("::")[0].trim())
        .filter((c) => /^[a-z_][\w]*$/.test(c));

      if (columns.length) found.push({ file, table, columns });
    }
  }
  return found;
}

describe("API select lists match the migrated schema", () => {
  let db: PGlite;
  let selections: Select[];

  beforeAll(async () => {
    db = await createDatabase();
    await migrate(db);
    await actAsService(db);
    selections = collectSelects();
  }, 180_000);

  afterAll(async () => {
    await db?.close();
  });

  it("parses select calls (sanity check on the scanner itself)", () => {
    expect(selections.length).toBeGreaterThan(20);
    // The dashboard that used to fail must be covered by this guard.
    expect(selections.some((s) => s.table === "exam_sync_logs")).toBe(true);
  });

  it("no select names a column the table does not have", async () => {
    const schema = await db.query<{ table_name: string; column_name: string }>(
      `select table_name, column_name
         from information_schema.columns
        where table_schema = 'public'`,
    );
    const byTable = new Map<string, Set<string>>();
    for (const row of schema.rows) {
      if (!byTable.has(row.table_name)) byTable.set(row.table_name, new Set());
      byTable.get(row.table_name)!.add(row.column_name);
    }

    const violations: string[] = [];
    for (const { file, table, columns } of selections) {
      const known = byTable.get(table);
      if (!known) continue; // table lives outside the migrated schema (storage, auth, …)
      const missing = columns.filter((c) => !known.has(c));
      if (missing.length) {
        violations.push(
          `${path.relative(process.cwd(), file)} → ${table}: ${missing.join(", ")}`,
        );
      }
    }

    expect(violations, `PostgREST would reject these selections:\n${violations.join("\n")}`).toEqual([]);
  });

  it("exam_sync_logs selects only columns the table really has", async () => {
    const logs = selections.filter((s) => s.table === "exam_sync_logs");
    expect(logs.length).toBeGreaterThan(0);
    for (const selection of logs) {
      expect(selection.columns).not.toContain("config_version");
      expect(selection.columns).not.toContain("resolved_at");
    }
  });
});
