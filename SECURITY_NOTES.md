# Security Notes — Action Required

This file tracks security actions that came out of a production-readiness remediation pass
and that **cannot be completed automatically** because they require access to external
provider consoles or a judgment call about shared/live infrastructure.

## 1. Rotate the Anthropic and OpenAI API keys — DONE (values scrubbed), ACTION NEEDED (rotation)

During an earlier code review in this project, the real `ANTHROPIC_API_KEY` and
`OPENAI_API_KEY` values in `server/.env` were read and displayed in a chat transcript.
The values in `server/.env` have since been replaced with placeholders, but the
**original keys should be treated as compromised**:

1. Go to the Anthropic Console and OpenAI Platform dashboards.
2. Revoke/delete the old keys.
3. Generate new keys and paste them into `server/.env` (never commit this file — it's
   already gitignored).

This step could not be done by the assistant — it requires your login to those consoles.

## 2. Rotate the local Postgres password — ACTION NEEDED

`server/.env` still has `DB_PASSWORD=admin`, pointing at the `postgres` role (the Postgres
superuser) on `127.0.0.1`. This was **not** changed automatically, because:

- `postgres` is the default superuser account — other local tools, scripts, or saved
  connections (pgAdmin, other apps on this machine) may depend on this exact password,
  and changing it without your knowledge could break them.
- This is exactly the kind of "affects shared state beyond the immediate task" action
  the assistant is instructed to flag rather than perform unilaterally.

**Recommended action**, at a time of your choosing:

```sql
ALTER ROLE postgres PASSWORD 'a-long-random-password-here';
```

then update `DB_PASSWORD` in `server/.env` to match. Better still, for production, create
a dedicated least-privilege application role (not `postgres`) scoped to only the schemas
this app needs, instead of reusing the superuser account.

## 3. JWT_SECRET

`JWT_SECRET` in `server/.env` was left unchanged (only a stray leading space in the key
name was fixed) since rotating it would immediately invalidate every existing login
session. Rotate it during a planned maintenance window if you want a clean break from any
previously-issued tokens.

## 4. Everything else

All other findings from the review (plaintext password storage, missing RBAC/division
enforcement, silent-failure UI, etc.) were fixed directly in code — see the final
remediation report for the full list.
