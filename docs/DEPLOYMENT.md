# DEPLOYMENT — zero-error Vercel + Render + Postgres

## A. Database (Render Postgres, 5 min)
1. Render → New → PostgreSQL → name `majisafe-db`, region closest (Frankfurt for KE).
2. After creation, open Shell / use `psql $DATABASE_URL`:
   - Paste contents of `database/schema.sql` and run.
3. Keep `External Database URL` as `DATABASE_URL`.

## B. Backend (Render Web Service) — EXACT SETTINGS (fixes ECONNREFUSED)

> Your log failed because **Start Command was `npm run seed`** and **DATABASE_URL was missing**.
> `npm run seed` needs a DB; it tried localhost ::1:5432 / 127.0.0.1:5432 → ECONNREFUSED.
> The server itself (`npm start`) now boots even without DB and reports status at /api/health.

Render Dashboard → your web service → Settings:
- **Repository:** `mwebidouglas08-netizen/water-management-system`, branch `main`
- **Root Directory:** `backend`
- **Runtime:** `Node`
- **Build Command:** `npm install`
- **Start Command:** `npm start`  (NEVER `npm run seed` — seed is one-time via Shell)
- **Health Check Path:** `/api/health`
- **Node version:** `20.12.0` (via `NODE_VERSION` env or `engines`)

Render Dashboard → Environment → add:
- `DATABASE_URL` → **Link → majisafe-db → connectionString** (Internal URL). Do NOT paste localhost.
- `JWT_SECRET` → Generate random value
- `FRONTEND_URL` → `https://<your-vercel-app>.vercel.app`
- `PGSSL` → `true`
- `NODE_VERSION` → `20.12.0`

Then: **Manual Deploy → Deploy latest commit**. Open `https://<backend>.onrender.com/api/health`
expect: `{"ok":true,"dbConfigured":true,"dbOk":true}`.

One-time seed (Shell tab of the web service, NOT start command):
```bash
npm run seed
```
This applies `database/schema.sql` + demo users/devices/readings.

Option 1 — Blueprint (recommended):
1. Push repo to GitHub. Render → New → Blueprint → select repo (uses `render.yaml`).
2. Set env: `FRONTEND_URL=https://<your-vercel-app>.vercel.app`, `JWT_SECRET` auto-generated.
3. Deploy. Test `https://<backend>.onrender.com/api/health` → `{ok:true}`.
4. Seed demo data once via Render Shell: `cd backend && npm run seed`
   (needs `DATABASE_URL` present — blueprint wires it).

Option 2 — Manual: New Web Service → root `backend`, build `npm install`, start `npm start`, Node 20.

Cold starts: free tier sleeps; first request ~40s. Frontend retries automatically.

## C. Frontend (Vercel)
1. Vercel → Add New Project → import GitHub repo → Root Directory `frontend`.
2. Framework: Vite. Build `npm run build`, output `dist` (auto).
3. Env var: `VITE_API_URL=https://<backend>.onrender.com` (no trailing slash).
4. Deploy. Visit `/`, register, login with seeded accounts.

## D. Wiring checklist
- [ ] Backend `/api/health` OK
- [ ] `VITE_API_URL` set on Vercel (rebuild after changing)
- [ ] `FRONTEND_URL` set on Render (CORS)
- [ ] Schema applied + seed run
- [ ] Login as school/tech/admin works
- [ ] Live readings appear (simulator fallback works with zero hardware)

## E. Common errors avoided
- `Prisma generate` — not used (plain `pg`), so no build break.
- ESM/CJS mix — backend is CJS (`require`), frontend ESM; no cross-import.
- CORS — allowlist from `FRONTEND_URL`, normalised (trailing slash, missing
  scheme and case are all tolerated). Project `*.vercel.app` and
  `*.onrender.com` hosts are always accepted, so preview URLs work too.
- Postgres SSL — enabled automatically when URL contains `render.com`.

## F. "Failed to fetch" on sign-in / sign-up — what it means and how to fix it

`Failed to fetch` is the browser's wording for *the request never completed*:
wrong/unreachable API address, a CORS block, or a server that never answered.
It is not an authentication error. Check, in this order:

1. **Open `https://<backend>.onrender.com/api/health`** (from your own browser).
   - No response → the service is asleep or crashed. Open Render → Logs. Start
     command must be `npm start` and the port must be `$PORT`.
2. **Confirm the CORS allowlist.** The health payload now reports the origin
   the browser sent:
   ```json
   { "origin": "https://your-app.vercel.app", "originAllowed": true,
     "corsAllowlist": ["https://your-app.vercel.app"] }
   ```
   If `originAllowed` is `false`, set Render → `FRONTEND_URL` to your frontend
   URL (comma-separate several) and redeploy. There is also
   `GET /api/health/cors` for a quick check.
3. **Confirm the frontend knows where the API is.** Vercel → Settings →
   Environment Variables → `VITE_API_URL=https://<backend>.onrender.com`, then
   **redeploy** — Vite bakes this in at build time, so a rebuild is mandatory.
   The build log now prints a `[majisafe]` warning when it is missing, and the
   app itself names the missing variable instead of saying "Failed to fetch".
4. **Local development** needs no env var: `npm run dev` proxies `/api` to
   `http://127.0.0.1:5000` (override with `VITE_PROXY_TARGET`).

If the API answers but sign-in still fails, the message now tells you which —
`Invalid credentials` (401), `Account pending` (403) or a database 503 message.

## G. "The service database is unavailable right now" on sign-in

This message means the API could not complete a database query. `/api/health`
now answers *why* in one sentence — check `reason`, `dbOk`, `tables` and
`migrate`:

| `reason` / health state | Meaning | Fix |
|---|---|---|
| `DATABASE_URL is not set on this service.` | No database linked | Render → Environment → `DATABASE_URL` → Link → your Postgres, redeploy |
| `The database refused the connection …` | Instance down, wrong host/port | Check the Render Postgres is running; use the **Internal** connection string |
| `The database hostname does not resolve …` | Bad host, or no egress | Re-copy the connection string; for a linked DB use the internal URL |
| `DATABASE_URL credentials are wrong …` | Rotated password / wrong db | Copy the current connection string again |
| `TLS certificate rejected …` | `PGSSL` mismatch | Set `PGSSL=true` on managed Postgres, or use `?sslmode=require` |
| `The database did not answer in time …` | Suspended / cold start | Retry in ~30s; on free tiers the instance sleeps |
| `Connected, but the schema is not applied yet` | Migration pending/failed | `POST /api/health/migrate`, or redeploy; details are in `migrate.failures` |
| `migrate.failures` lists statements | A schema statement is broken | Fix the statement in `database/schema.sql`; the rest of the schema is still applied |

Things that were wrong before and are fixed now:

- The schema used to be applied as one multi-statement query, which PostgreSQL
  runs as a **single transaction**: one failing statement rolled back *every*
  table, so a fresh database ended up with no schema at all and every sign-in
  failed. Statements are now applied one by one, so a bad statement can no
  longer erase a working schema.
- Migrations are serialised (one in-process run, plus a Postgres advisory
  lock), so boot, the auth self-heal and the seed can no longer collide on
  `CREATE TABLE IF NOT EXISTS` (previously a possible deadlock/abort).
- The auth routes used to report *every* failure — including wrong credentials
  and missing tables — as "database unavailable". They now distinguish a real
  outage (503, retry helps) from a configuration or schema problem.
- `sslmode` in `DATABASE_URL` is honoured, and `PGSSL=true` alone no longer
  forces TLS on a host that does not offer it.

## H. Pointing the app at the right database (verified procedure)

The deployed service must be configured with the **External** connection string.
Render hands out two, and they are not interchangeable:

| | Example | Usable from |
|---|---|---|
| Internal | `postgres://u:p@dpg-abc123-a/db` | only inside Render, only for a service the DB is *attached* to |
| External | `postgres://u:p@dpg-abc123-a.REGION-postgres.render.com/db` | anywhere (needs SSL) |

Using the internal string anywhere else fails DNS with
`getaddrinfo ENOTFOUND dpg-…`, which the app reports as "database unavailable".

### Steps

1. Render → your Postgres → **Connect** → copy the **External Database URL**
   (it ends in `<region>-postgres.render.com`).
2. Render → your **web service** → Environment → `DATABASE_URL` → replace the
   value with that external URL → **Save** (the service redeploys).
3. Verify from the service's **Shell** tab:

   ```bash
   cd backend && npm run check-db
   ```

   Expect `RESULT: the app can use this database.` and the table list. If it
   says otherwise, the message names the cause (bad hostname / credentials /
   missing database / suspended instance).

4. `curl https://<service>.onrender.com/api/health` → `"ready": true`.
5. Sign in. Register an account if the database is new (it starts empty).

### Notes

- The schema is applied automatically on boot; `npm run check-db` also works
  against a fresh database and will show `(none — run: npm run migrate)`.
- Render Postgres DNS is a wildcard: **every** `dpg-…-postgres.render.com`
  name resolves, even for instances that do not exist. A resolved name is not
  proof of a working database — only a successful login at the protocol level
  (what `check-db` does) is.
- Never paste a connection string into a repository, an issue or a commit.
  Pass it as an environment variable / dashboard value only.

### Why a dashboard edit to `DATABASE_URL` used to revert

`render.yaml` previously declared:

```yaml
- key: DATABASE_URL
  fromDatabase:
    name: majisafe-db
    property: connectionString
```

That makes the variable **Blueprint-owned**. Render recomputes it from the
Blueprint on every sync/deploy, so a value typed into Service → Environment is
discarded and replaced with the connection string of the declared database —
in this case one that no longer existed. The service kept dialing
`dpg-db2t3kt9fdbs7396i1ig-a`, DNS returned ENOTFOUND, and every login answered
"The service database is unavailable right now."

It is now `sync: false`, so the dashboard value is authoritative. Verify a
change took effect with:

```bash
curl -s https://<service>.onrender.com/api/health | grep -o '"dbTarget":"[^"]*"'
```

## I. Using Supabase as the database

Supabase is a normal Postgres server, so the app needs nothing special — but
two details catch people out.

### Use the pooler host

| | host | notes |
|---|---|---|
| direct | `db.<ref>.supabase.co` | direct to Postgres; IPv6-only on newer projects |
| session pooler | `aws-1-<region>.pooler.supabase.com:5432` | **recommended** |
| transaction pooler | `aws-0-<region>.pooler.supabase.com:6543` | no prepared statements |

Prefer the **session pooler on 5432**. It behaves like a plain Postgres
connection, supports prepared statements, and works over IPv4 — which is what
Render, Vercel and most CI runners have.

```
DATABASE_URL=postgresql://<user>.<ref>:<password>@aws-1-<region>.pooler.supabase.com:5432/postgres
```

Note the `<user>.<ref>` form: Supabase's pooler routes by tenant, so the
username must carry the project reference.

### TLS

`resolveSslOptions()` recognises `pooler.supabase.com` as a managed host and
enables TLS automatically. Before that it only knew `*.supabase.co`, so pooler
URLs were dialled with `ssl:false` and every query failed with
"SSL/TLS required" — reported to the user as "database unavailable".

### A least-privilege app role

Rather than connecting as `postgres`, create a role that can only touch the
app's tables:

```sql
CREATE ROLE majisafe_app LOGIN PASSWORD '<strong-password>';
GRANT USAGE, CREATE ON SCHEMA public TO majisafe_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO majisafe_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO majisafe_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO majisafe_app;
```

Then connect as `majisafe_app.<project-ref>`. Verify with
`cd backend && npm run check-db` from the service shell — it prints the host,
whether TLS is on, and the table list, so a wrong URL is obvious immediately.

### Reading the error messages

| message | means |
|---|---|
| "database is not connected yet" | `DATABASE_URL` is unset on the service |
| "database is unavailable right now" | the target cannot be reached — wrong host, bad credentials, TLS, or a deleted instance |
| "still being set up" | the database **answered** but the schema is still being applied |
