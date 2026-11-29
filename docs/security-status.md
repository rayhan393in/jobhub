# Security work — status report

Date: 2026-11-29 · Project `bozmbnelcokhbuumkdry` · Production `jobhub-xi-five.vercel.app`

Seven requested items, in the order given. **Two are complete and verified in
production; one is complete except for its final irreversible step; four need
your hands because they require an authenticated browser session or a dashboard
action that no API available to me can perform.** The split is stated plainly
rather than rounded up.

---

## 1. Verify `/api/admin/diagnostics` while authenticated — **needs you (2 min)**

The endpoint is deployed on `main` and its logic is verified by 7 unit tests
(including that it can never serialise the key). I could not run it authenticated:

- no API available to me can mint a session with your admin cookie;
- the Supabase connector runs SQL as `postgres`, not as your JWT.

What I *did* verify, in production SQL, is that the same code path is correct:

```
jh_staff_write_audit  →  SECURITY DEFINER, authenticated ✓, anon ✗
staff JWT             →  wrote a row, actor_id = session uid, role derived
student JWT           →  42501 Staff access required
```

**Your 2-minute check:** sign in → open `/api/admin/diagnostics`. Expected:

```json
{ "privileged_key": { "source": "secret", "kind": "new_api_key", "configured": true },
  "database": { "reachable": true, "course_count": …, "attempt_count": … } }
```

`source: "secret"` + `kind: "new_api_key"` is the confirmation you asked for.
The response never contains the key. Tell me the output and I will finish item 6.

## 2. Safe rotation of the exposed legacy key — **prepared, pending item 6**

The exposed key is the legacy `service_role` JWT (`OAXmU…`). It is a signed
token, so "rotation" means discontinuing it — which is why it must not happen
before every consumer has moved.

Prepared in `docs/security-key-rotation.md`, with the ordering that avoids
downtime: prove no consumer → remove the Vercel variable → redeploy → only then
disable the legacy key. Each step has its own rollback; step 3 is the only
irreversible one.

Also true and worth recording: the exposed JWT stays valid for its full lifetime
(token `exp` ≈ 2036), so it remains a live credential until it is disabled. The
new `sb_secret_` key is independently revocable, which is the durable fix.

## 3. "Staff write audit" migration — **done, applied, verified in production**

`20261225000000_staff_write_audit.sql`

| Requirement | How it is enforced |
| --- | --- |
| authenticated staff only | `jh_is_staff()` inside the function; `anon` has no EXECUTE |
| `actor_id = auth.uid()` | the signature has **no actor parameter**; `v_actor uuid := auth.uid()` |
| no blanket authenticated write | `revoke insert, update, delete on audit_logs from authenticated` |

Two design notes, both of which changed the outcome:

- **Gate is `jh_is_staff()`, not `audit.view`.** `content_editor` writes audit
  entries but deliberately lacks `audit.view`; gating writes on the read
  permission would have dropped exactly those entries. Editors can now read
  their own entries through a separate `staff read own audit` policy.
- **It is an RPC, not a grant.** A permissive INSERT policy would still fail:
  `audit_logs.id` is `bigserial` and `authenticated` has no sequence USAGE.
  Granting that would let any logged-in student allocate ids.

Applied to production and confirmed:

```
policies → staff read audit (audit.view), staff read own audit (own rows)
grants   → authenticated INSERT/UPDATE/DELETE = false, SELECT = true
```

## 4. Audit of every legacy `service_role` surface — **done**

| Surface | Finding |
| --- | --- |
| API routes | all privileged use funnels through `src/lib/supabase/admin.ts`; a single key resolver, no route reads a key directly |
| Audit writes | **43 call sites rewritten**; every payload verified byte-identical to the previous implementation |
| RPCs | no function is reachable only by `service_role` that a route needs (`jh_bootstrap_super_admin`, `jh_enforce_question_kind`, `jh_title_norm` are maintenance/postgres-only; nothing in `src/` calls them) |
| Cron / background | none — no `crons` in any deployment, no `pg_cron`, no `pg_net`, no timers |
| Integrations | none — no third-party service presents a Supabase key |
| Policies naming `service_role` | 0 |

**Latent bug found and fixed by this audit:** 21 of those 43 call sites used the
*session* client against a table with no INSERT policy and ignored the error, so
their audit entries were being silently discarded. Production had 5 distinct
audit actions against 20+ code paths that claim to audit.

## 5. Modules, admin APIs, student auth, attempts, results — **partly verified**

Verified against the live production deployment:

- ✔ `/admin/live-exams` now redirects to `/login` instead of the old
  `সার্ভার কনফিগারেশন নেই।` error — the original symptom is gone
- ✔ privileged reads work: `/courses` renders live counts (`১০ বিষয় ৭৩৮ প্রশ্ন`)
  through `getCourseCounts()`, which returns numbers only when the privileged key
  reaches the database
- ✔ **every API route** (server build, unauthenticated sweep): 0 × HTTP 500 —
  all fail closed with `401 লগইন প্রয়োজন।`, so no route crashes for a missing
  key, a logged-out caller, or the refactor
- ✔ public pages render 200; private pages 307/401 to `/login`
- ✔ production DB intact: 25 schedules, 13 papers, 12 attempts, 12 results,
  478 routines, 4952 questions; audit table unchanged at 193 rows after testing
- ✔ 695/695 tests, including 14 DB tests for the new RPC and 12 unit tests
- ✔ student JWT refused by the write RPC in production

**Not verified by me:** the four admin pages rendering their data *as you*, and a
real student sign-in → attempt → result cycle. Both need an authenticated
browser session. They are the manual pass I would run next.

## 6. Zero legacy dependency, then remove the variable — **blocked on item 1**

Evidence so far: `SUPABASE_SERVICE_ROLE_KEY` appears in **one** place in code
(the resolver's fallback) and **no** route, cron or integration references it.
`scripts/verify-keys.mjs --secret` is the decisive check — it deletes the legacy
variable before the app modules load, so a pass proves the secret key alone
suffices.

I have **not** removed `SUPABASE_SERVICE_ROLE_KEY` from Vercel and **not**
touched the legacy key in Supabase, per your instruction to wait for production
verification.

## 7. Migration SQL, rollback, tests, report — **done**

- Migration: `supabase/migrations/20261225000000_staff_write_audit.sql`
- Rollback: `supabase/rollbacks/20261225000000_staff_write_audit.rollback.sql`,
  including what it does *not* restore (re-granting INSERT does not make writes
  succeed — the table still has no write policy, which is why the grants alone
  never worked)
- Runbook: `docs/security-key-rotation.md`

### Rollback (summary)

```sql
begin;
drop policy if exists "staff read own audit" on public.audit_logs;
drop function if exists public.jh_staff_write_audit(text, text, text, jsonb);
drop function if exists public.jh_owns_audit_row(uuid);
grant insert, update, delete on public.audit_logs to authenticated;
commit;
```

This restores the *old* end state, so a code rollback to the previous deployment
must accompany it — the routes now call an RPC that would no longer exist.

---

## Remaining risk, stated honestly

1. **The exposed legacy JWT is still active.** Until step 3 it remains a working
   credential. This is the highest residual risk and the reason to finish items
   1 and 6 promptly.
2. **`NEXT_PUBLIC_SUPABASE_ANON_KEY` still holds the legacy `anon` JWT.** It is
   public by design and RLS-governed, so it is lower risk, but it is part of the
   same deprecation (end of 2026). Swapping the value to `sb_publishable_…` needs
   no code change; the runbook notes it.
3. **Audit history before this change is incomplete** — entries the old code
   silently dropped cannot be recovered. From now on a failed audit write logs
   loudly (`[audit] … was not recorded`) instead of vanishing.
