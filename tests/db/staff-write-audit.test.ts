import { beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { actAs, actAsService, createDatabase, createPrivilegedUser, expectError, migrate, rows, scalar, uuid } from "./harness";

/**
 * 20261225000000_staff_write_audit.sql — the narrow staff audit write path.
 *
 * The requirement, restated as assertions:
 *  - a staff member can append an audit entry from their own session, so route
 *    handlers no longer need the privileged key for audit writes;
 *  - the actor is always auth.uid() — a caller cannot attribute an entry to
 *    someone else, and cannot spoof actor_role;
 *  - a student is refused, and nothing is written;
 *  - there is no blanket `authenticated` INSERT on audit_logs: direct table
 *    inserts still fail, so the RPC is the only way in;
 *  - a staff member can read their own entries without holding audit.view.
 */

const ADMIN = uuid(1);
const EDITOR = uuid(2);
const STUDENT = uuid(3);
const OTHER_ADMIN = uuid(4);

let db: PGlite;

beforeAll(async () => {
  db = await createDatabase();
  await migrate(db);
  await createPrivilegedUser(db, { id: ADMIN, email: `admin-${ADMIN}@example.test`, role: "admin" });
  await createPrivilegedUser(db, { id: EDITOR, email: `editor-${EDITOR}@example.test`, role: "content_editor" });
  await createPrivilegedUser(db, { id: OTHER_ADMIN, email: `admin2-${OTHER_ADMIN}@example.test`, role: "admin" });
  await createPrivilegedUser(db, { id: STUDENT, email: `student-${STUDENT}@example.test`, role: "student" });
});

/** Calls the RPC as the given user. */
async function staffWrite(
  userId: string,
  action: string,
  entityType: string,
  entityId: string | null = null,
  details: Record<string, unknown> = {},
) {
  await actAs(db, userId);
  return db.query<{ jh_staff_write_audit: number }>(
    `select public.jh_staff_write_audit($1,$2,$3,$4::jsonb) as jh_staff_write_audit`,
    [action, entityType, entityId, JSON.stringify(details)],
  );
}

describe("staff audit write path", () => {
  it("lets an admin append an entry from their own session", async () => {
    const result = await staffWrite(ADMIN, "settings.update", "system_settings", "site_name", { value: "JobHub" });
    const id = result.rows[0].jh_staff_write_audit;
    expect(Number(id)).toBeGreaterThan(0);

    await actAsService(db);
    const row = await rows<{ actor_id: string; actor_role: string; action: string; entity_id: string; details: Record<string, unknown> }>(
      db,
      `select actor_id, actor_role, action, entity_id, details from public.audit_logs where id = $1`,
      [id],
    );
    expect(row).toHaveLength(1);
    expect(row[0].actor_id).toBe(ADMIN);
    expect(row[0].actor_role).toBe("admin");
    expect(row[0].action).toBe("settings.update");
    expect(row[0].entity_id).toBe("site_name");
    expect(row[0].details).toEqual({ value: "JobHub" });
  });

  it("lets a content_editor write even though it lacks audit.view", async () => {
    // Editors write audit entries (question.review, taxonomy.manage) but are
    // deliberately not allowed to read the whole audit console.
    const view = await (async () => {
      await actAs(db, EDITOR);
      return scalar<boolean>(db, `select public.jh_has_permission('audit.view')`);
    })();
    expect(view).toBe(false);

    const result = await staffWrite(EDITOR, "taxonomy.bulk_import", "topics", "course-1", { created: 3 });
    expect(Number(result.rows[0].jh_staff_write_audit)).toBeGreaterThan(0);
  });

  it("attributes the entry to auth.uid(), never to a caller-supplied actor", async () => {
    // The signature has no actor parameter at all; passing one is a type error.
    // Prove the column always mirrors the session, even when another id is
    // present in the details payload.
    const result = await staffWrite(EDITOR, "question.review", "question", "q-1", { actor_id: ADMIN });
    const id = result.rows[0].jh_staff_write_audit;

    await actAsService(db);
    const actor = await scalar<string>(db, `select actor_id from public.audit_logs where id = $1`, [id]);
    expect(actor).toBe(EDITOR);
  });

  it("derives actor_role from the profile, so a student cannot be recorded as staff", async () => {
    const result = await staffWrite(ADMIN, "student.role_update", "profiles", STUDENT, { to: "student" });
    const id = result.rows[0].jh_staff_write_audit;
    await actAsService(db);
    expect(await scalar<string>(db, `select actor_role from public.audit_logs where id = $1`, [id])).toBe("admin");
  });

  it("refuses a student and writes nothing", async () => {
    await actAsService(db);
    const before = await scalar<number>(db, `select count(*)::int from public.audit_logs`);

    await expectError(staffWrite(STUDENT, "settings.update", "system_settings", "x"), /Staff access required/);

    await actAsService(db);
    const after = await scalar<number>(db, `select count(*)::int from public.audit_logs`);
    expect(after).toBe(before);
  });

  it("refuses an anonymous caller", async () => {
    await actAs(db, null, "anon");
    await expectError(
      db.query(`select public.jh_staff_write_audit('x','y',null,'{}'::jsonb)`),
      /permission denied|Authentication required/i,
    );
  });

  it("validates the shape of what is written", async () => {
    await expectError(staffWrite(ADMIN, "", "system_settings"), /action is required/);
    await expectError(staffWrite(ADMIN, "ok", "  "), /entity_type is required/);
    await expectError(staffWrite(ADMIN, "a".repeat(101), "system_settings"), /too long/);
    await expectError(
      staffWrite(ADMIN, "ok", "system_settings", null, { blob: "x".repeat(20_000) }),
      /details too large/,
    );
    // A blank entity_id is stored as NULL rather than an empty string.
    const result = await staffWrite(ADMIN, "settings.update", "system_settings", "   ");
    const id = result.rows[0].jh_staff_write_audit;
    await actAsService(db);
    expect(await scalar<string | null>(db, `select entity_id from public.audit_logs where id = $1`, [id])).toBeNull();
  });

  it("still denies a direct table insert, so no blanket write grant exists", async () => {
    await actAs(db, ADMIN);
    await expectError(
      db.query(
        `insert into public.audit_logs (actor_id, action, entity_type) values ($1,'forged','system_settings')`,
        [ADMIN],
      ),
      /permission denied|row-level security/i,
    );
  });

  it("strips the pre-existing blanket write grant from audit_logs", async () => {
    await actAsService(db);
    // The original schema granted insert/update/delete here; only RLS blocked
    // it. The migration revokes all three, so the RPC is the only way in.
    for (const priv of ["INSERT", "UPDATE", "DELETE"] as const) {
      expect(
        await scalar<boolean>(db, `select has_table_privilege('authenticated', 'public.audit_logs', '${priv}')`),
      ).toBe(false);
    }
    // Reading is untouched: staff still need the audit console.
    expect(
      await scalar<boolean>(db, `select has_table_privilege('authenticated', 'public.audit_logs', 'SELECT')`),
    ).toBe(true);

    // Nothing was widened for anon either.
    const anonAny = await scalar<boolean>(
      db,
      `select has_table_privilege('anon', 'public.audit_logs', 'SELECT')
           or has_table_privilege('anon', 'public.audit_logs', 'INSERT')`,
    );
    expect(anonAny).toBe(false);
  });

  it("only exposes the RPC to authenticated, not anon", async () => {
    await actAsService(db);
    expect(
      await scalar<boolean>(db, `select has_function_privilege('anon', 'public.jh_staff_write_audit(text,text,text,jsonb)', 'EXECUTE')`),
    ).toBe(false);
    expect(
      await scalar<boolean>(db, `select has_function_privilege('authenticated', 'public.jh_staff_write_audit(text,text,text,jsonb)', 'EXECUTE')`),
    ).toBe(true);
  });
});

describe("reading audit entries", () => {
  it("lets staff read their own entries without audit.view", async () => {
    await staffWrite(EDITOR, "taxonomy.bulk_import", "topics", "own-read", {});
    await actAs(db, EDITOR);
    const mine = await rows<{ action: string }>(
      db,
      `select action from public.audit_logs where entity_id = 'own-read'`,
    );
    // The editor holds no audit.view, yet the "staff read own audit" policy
    // exposes the row it just wrote.
    expect(mine.map((r) => r.action)).toEqual(["taxonomy.bulk_import"]);
  });

  it("does not let one staff member read another's entries without audit.view", async () => {
    await staffWrite(ADMIN, "settings.update", "system_settings", "admin-only-row", {});
    await actAs(db, EDITOR);
    const visible = await rows(db, `select id from public.audit_logs where entity_id = 'admin-only-row'`);
    expect(visible).toHaveLength(0);
  });

  it("still shows everything to a holder of audit.view", async () => {
    await actAs(db, OTHER_ADMIN);
    // OTHER_ADMIN is an admin, which includes audit.view.
    expect(await scalar<boolean>(db, `select public.jh_has_permission('audit.view')`)).toBe(true);
    const visible = await rows(db, `select id from public.audit_logs where entity_id = 'admin-only-row'`);
    expect(visible.length).toBeGreaterThan(0);
  });

  it("keeps students from reading any audit entry", async () => {
    await actAs(db, STUDENT);
    const visible = await rows(db, `select id from public.audit_logs`);
    expect(visible).toHaveLength(0);
  });
});
