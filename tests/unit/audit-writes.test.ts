import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

/**
 * Guardrail for the audit write path.
 *
 * Two regressions this locks down, both of which were live before the
 * `staff write audit` migration:
 *
 *  1. `supabase.from("audit_logs").insert(...)` from a route. Under
 *     `relforcerowsecurity` that was either denied (session client, error
 *     ignored, entry silently lost) or required the privileged key (which is
 *     the dependency we are removing). There must be no such call left.
 *  2. `details` drift. `writeAudit` takes a typed entry, so a stray top-level
 *     property fails to compile; that is the point of the helper.
 */

const ROOT = process.cwd();
const SRC = path.join(ROOT, "src");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

const sourceFiles = walk(SRC).filter((f) => /\.tsx?$/.test(f));

describe("audit writes go through the staff RPC", () => {
  it("no route writes to audit_logs directly", () => {
    const offenders = sourceFiles.filter((file) => {
      // Remove comments first: the helper's doc comment quotes the old call.
      const text = readFileSync(file, "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^\s*\/\/.*$/gm, "");
      // Allow a newline before the method (reads do `.from("audit_logs")\n.select(...)`),
      // but only flag writes.
      return /from\("audit_logs"\)[\s\S]{0,40}?\.\s*(insert|upsert|update|delete)\s*\(/.test(text);
    });
    expect(offenders).toEqual([]);
  });

  it("no route builds an audit row by hand", () => {
    // The old shape named the column `entity_type`; the helper uses `entityType`.
    const offenders = sourceFiles.filter((file) =>
      /action:\s*["`][\w.]+["`],\s*\n\s*entity_type:/.test(readFileSync(file, "utf8")),
    );
    expect(offenders).toEqual([]);
  });

  it("every admin API file that audits imports the helper", () => {
    const audited = sourceFiles.filter(
      (file) => file !== path.join(SRC, "lib", "audit.ts") && readFileSync(file, "utf8").includes("writeAudit("),
    );
    expect(audited.length).toBeGreaterThan(15);
    for (const file of audited) {
      const text = readFileSync(file, "utf8");
      expect(text, `${path.relative(ROOT, file)} uses writeAudit without importing it`).toContain(
        'from "@/lib/audit"',
      );
    }
  });

  it("the helper never takes an actor from the caller", () => {
    const helper = readFileSync(path.join(SRC, "lib", "audit.ts"), "utf8");
    // Strip comments: the doc comment explains the old, wrong shape.
    const code = helper.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(code).not.toMatch(/actorId|actor_id/);
    // It must go through the RPC and be server-only.
    expect(helper).toContain('rpc("jh_staff_write_audit"');
    expect(helper.trimStart().startsWith('import "server-only"')).toBe(true);
  });

  it("the migration refuses students and never grants blanket writes", () => {
    const sql = readFileSync(
      path.join(ROOT, "supabase", "migrations", "20261225000000_staff_write_audit.sql"),
      "utf8",
    );
    expect(sql).toContain("security definer");
    expect(sql).toContain("jh_is_staff()");
    expect(sql).toContain("revoke insert, update, delete on public.audit_logs from authenticated");
    // A blanket write grant would defeat the whole design. Only the revokes may
    // mention INSERT/UPDATE/DELETE.
    const grants = sql.split(";").filter((stmt) => /^\s*grant\b/i.test(stmt) && /audit_logs/i.test(stmt));
    expect(grants).toEqual([]);
    // The actor must come from the session, not from a parameter the caller supplies.
    expect(sql).toContain("v_actor uuid := auth.uid()");
    const params = sql.slice(sql.indexOf("create or replace function"), sql.indexOf("returns bigint"));
    expect(params).not.toMatch(/p_actor/);
  });
});
