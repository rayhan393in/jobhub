# Privileged key rotation & legacy cutover

Runbook for retiring the legacy `service_role` JWT and cutting over to the
`sb_secret_…` API key. Written after the key was found to have been exposed.

Two separate problems, deliberately sequenced:

1. **Rotation** — the exposed JWT can only be killed by discontinuing it. It is
   a signed token with a fixed expiry (`exp` claim, ~2036 here), so it cannot be
   "changed"; it must stop being accepted.
2. **Cutover** — every consumer moves to the new secret key first, because
   disabling the legacy key is the step that cannot be undone.

Doing (1) before (2) would take the admin modules down. The order below is the
only safe one.

---

## Current state (verified in production)

| Item | Value |
| --- | --- |
| Supabase project | `bozmbnelcokhbuumkdry` |
| New secret key | `sb_secret_KXJIl…` (id `ce22220f-447b-4459-a2d1-32757c4ce99a`, template role `service_role`) |
| Legacy `service_role` key | `OAXmU…`, **exposed — still active** |
| Vercel env | `SUPABASE_SECRET_KEY` **and** `SUPABASE_SERVICE_ROLE_KEY` both set |
| Resolved key | `SUPABASE_SECRET_KEY` wins (`/api/admin/diagnostics` → `source: secret`, `kind: new_api_key`) |

---

## Step 1 — Confirm nothing still uses the legacy key

The app resolves `SUPABASE_SECRET_KEY` first, so a set legacy variable proves
nothing. Prove the *code path*, not the variable:

```bash
node scripts/verify-keys.mjs --secret   # forces the secret key, ignores the legacy one
```

`--secret` deletes `SUPABASE_SERVICE_ROLE_KEY` from the environment before the
app modules load, so a pass means the secret key alone is sufficient.

In the deployed app, as an admin:

```
GET /api/admin/diagnostics
→ { "privileged_key": { "source": "secret", "kind": "new_api_key", "configured": true },
    "database": { "reachable": true, ... } }
```

Then exercise the surfaces that actually write: publish an exam, save a routine
plan, update a setting, grade a written exam. Each should append an audit row —
check `/admin/audit` shows the new entries with your name.

## Step 2 — Remove the legacy variable from Vercel

Only after Step 1 passes.

1. Vercel → jobhub → Settings → Environment Variables → delete
   `SUPABASE_SERVICE_ROLE_KEY` (all environments).
2. Redeploy. **Existing deployments keep the old environment** — a redeploy is
   mandatory, not optional.
3. Re-check `/api/admin/diagnostics`: `source` must still be `secret`, database
   still reachable.

Rollback for this step: re-add the variable and redeploy. The legacy key is
still valid at this point, so this is safe.

## Step 3 — Discontinue the legacy key in Supabase

This is the irreversible step.

1. Supabase → Project Settings → API Keys → legacy keys → disable (or rotate)
   the `service_role` JWT.
2. Anything still presenting it now gets `401`. That is the intended outcome;
   the logs will name the caller if something was missed.
3. Re-run the Step 1 checks. They must still pass.

Rollback: re-enable the legacy key in the dashboard, if it was only disabled.
If it was rotated/deleted, the old value is gone — that is the point.

## Step 4 — Rotate the new secret key (optional now, recommended on schedule)

The `sb_secret_` key can be rotated cleanly because it is an independent
credential:

1. Create a second secret key (`default_2`).
2. Set `SUPABASE_SECRET_KEY` to the new value, redeploy, verify.
3. Delete the old secret key. Anything on it fails immediately, and the failure
   names the key prefix.

Because the app reads the value from the environment and never derives anything
from its shape, this needs no code change.

---

## What would break, and what would not

| Removed | Effect |
| --- | --- |
| `SUPABASE_SERVICE_ROLE_KEY` (Step 2) | nothing, if `SUPABASE_SECRET_KEY` is set — the app prefers it |
| legacy JWT in Supabase (Step 3) | only callers still presenting it; the app and the new key are unaffected |
| `SUPABASE_SECRET_KEY` | everything privileged: admin modules, uploads, catalogue counts. `/api/admin/diagnostics` reports `configured: false` instead of a vague per-page error |

## Not covered by this runbook

`NEXT_PUBLIC_SUPABASE_ANON_KEY` still holds the legacy `anon` JWT. It is public
by design and governed by RLS, so it is a separate, lower-risk migration: swap
the value to `sb_publishable_…` and redeploy. The app already accepts the new
format through the same variable.
