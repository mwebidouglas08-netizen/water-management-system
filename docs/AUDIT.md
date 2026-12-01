# Production audit — findings and fixes

Date: 2026-12-01
Scope: the deployed application (`water-management-system-two.vercel.app`, API behind it) and the
code that produces it.
Method: each defect was **reproduced against a running instance before changing anything**, then
re-tested after the fix. Nothing below is a static-analysis guess.

Verification environment: a PGlite shim standing in for Postgres, the real Express app, two or more
real accounts, real devices and real readings, `NODE_ENV=production`, `JWT_SECRET` set,
`INGEST_SECRET` unset. The production build was also served and probed.

---

## Summary

| # | Severity | Defect | Status |
|---|---|---|---|
| 1 | Critical | Any authenticated user could read any other tenant's device data | Fixed |
| 2 | Critical | Anyone, unauthenticated, could write readings into any device | Fixed |
| 3 | Critical | JWT signed with a hardcoded public string when `JWT_SECRET` was unset | Fixed |
| 4 | High | `GET /latest` performed INSERTs; charts and bills were partly fabricated | Fixed |
| 5 | High | Technicians could read every tenant's reports via `?status=` | Fixed |
| 6 | High | Consumption overstated 4–5× by assuming constant 24h flow | Fixed |
| 7 | Medium | Any user could mark any alert as read | Fixed |
| 8 | Medium | No rate limiting anywhere | Fixed |
| 9 | Medium | Admin endpoints accepted arbitrary `role`/`status` | Fixed |
| 10 | Medium | Landing page carried three invented customer testimonials | Fixed |
| 11 | Medium | FAQ promised sensor firmware that does not exist | Fixed |
| 12 | Low | Dashboard silently created records on page load | Fixed |
| 13 | Low | Counters rendered negative, then zero, then flickered | Fixed |
| 14 | Low | No keyboard focus indicator anywhere (WCAG 2.4.7) | Fixed |
| 15 | Low | 694 kB entry bundle; charts loaded on the landing page | Fixed |

---

## 1. Cross-tenant read of device data (critical)

`/api/readings/:deviceId/{latest,history,stats,summary}` took the id from the URL and queried by it
alone. Authentication proved *who* was asking; nothing checked whether the device belonged to them.

**Reproduced:** account B received HTTP 200 and account A's tank level, flow, water quality,
seven-day history, cost estimate and AI briefing.

**Fix:** `backend/src/middleware/ownership.js`. Owner and admin may read and write; a technician may
read (they get dispatched); everyone else receives **404, not 403**, so device ids cannot be probed
for existence.

**Retested:** intruder 404 ×4, owner 200 ×4.

## 2. Unauthenticated writes into any tenant's device (critical)

`POST /api/readings/ingest/:deviceKey` checked `INGEST_SECRET` only *if it happened to be set*, and
production had it unset.

**Reproduced:** an unauthenticated request injected `tds_ppm 9999 / turbidity 99` into another
user's tank, which then appeared in their `/latest` and raised quality alerts against them. That is
poisoning of the safety signal, not just of the numbers.

**Fix:** the shared secret or an owner/admin token is required. When `INGEST_SECRET` is unset in
production the endpoint **fails closed** (503 with an explanation) rather than open.

**Retested:** anonymous 503, non-owner 503, owner 200.

## 3. Forgeable tokens (critical)

`middleware/auth.js` fell back to signing with the literal string `'dev-secret'` when `JWT_SECRET`
was missing. That string is in a public repository, so anyone could mint a token with
`role: 'admin'`.

**Fix:** production refuses to boot without a real secret. Development keeps a permissive fallback so
local work is unaffected.

**Retested:** production without a secret throws `NO_JWT_SECRET`; development still issues tokens.

## 4. GET requests that wrote rows (high)

`GET /latest` inserted a simulated reading whenever the stored last reading was more than three
minutes old. Every dashboard poll therefore wrote a row — roughly every three minutes per open tab.

Consequences beyond table growth: hourly and daily aggregates were computed over a mix of real and
generated samples, so **the consumption charts and the bill estimate were partly fabricated.** The
"data" a user saw at night was manufactured by the act of looking at it.

**Fix:** the endpoint is read-only. It returns `stale`, `staleForMinutes`, a human `message`, and
`latest: null` when there is nothing.

**Retested:** ten consecutive GETs leave the reading count unchanged (2 → 2).

## 5. Technician report leak (high)

`GET /api/reports` evaluated `status` before the technician branch, so supplying a filter skipped the
role scope entirely. `?status=resolved` returned every tenant's resolved tickets.

**Fix:** scope is decided by role first, then the filter is applied within it. The technician query
also lacked the `tech_name` join, so that column was permanently blank in their inbox.

**Retested:** a regular user sees only their own; an admin sees all; a technician with
`?status=resolved` sees only what is assigned to them.

## 6. Consumption overstated 4–5× (high)

`/stats` computed litres per day as `avg_flow × 1440` — the taps running at the average rate for all
twenty-four hours. A real site flows hard in the morning and is near-zero overnight.

**Reproduced** on a demo device, comparing the old formula against the integral of the same data:

```
day          integral   old formula    delta
2026-11-24        882          6143     -5261
2026-11-25       1407          5612     -4205
2026-11-26       1259          5050     -3791
```

The site was billed for six cubic metres on a day it moved under one.

`trendPct` was wrong in two ways at once: it compared current litres/day against the mean flow in
litres/**minute** of the older half of the current window — a different period *and* a different
unit.

**Fix:** volume is the integral of flow over time. Each reading pairs with the next and contributes
mean rate × elapsed minutes. Gaps longer than fifteen minutes are skipped rather than interpolated,
because a sensor that was offline is not evidence of flow. The trend compares equal-length current
and prior periods and reports "not enough history" instead of a confident `0%` when it cannot tell.
Today's partial bucket is charted but excluded from the average, so the figure does not sag every
morning.

## 7–9. Authorisation and input handling

- `PATCH /alerts/:id/read` accepted any alert id. Now scoped by owner; 404 otherwise.
- No rate limiting existed. Now 300 requests/min per IP, 10 sign-ins per 10 min per IP+email, 20
  signups/hour, with `trust proxy` set so limits key on the real client behind Render.
  **Retested:** 401 ×10 then 429.
- `PATCH /admin/users/:id` wrote any `role`/`status` verbatim; a typo like `activ` locked the user
  out and showed no error. Unknown ids returned **200 with an empty body**, which the client read as
  success. An admin could demote or suspend themselves with no route back in. `POST /admin/users`
  answered "Email exists" for every failure, including a dead connection. All validated and
  corrected.

## 10–11. Claims the product could not support

The landing page presented three customer quotes from named people — *"Beatrice W., Boarding Matron,
Nakuru"* and two others — under **"What early users tell us"**. Nobody said those things; the
product has not launched. Replaced with a section describing four capabilities the code actually
implements, and stating plainly that there are no testimonials yet.

The FAQ also answered *"Does it work where the internet is weak?"* with *"the sensor unit buffers
readings and retries when the connection returns."* **There is no firmware in this repository** — no
`firmware/`, no device code. That was a promise about hardware nobody has built. Replaced with the
verifiable part: the first page is ~86 kB compressed, charts are fetched separately, and readings are
timestamped so a dropped connection is visible rather than silently showing old numbers.

Two further cadence claims were removed for the same reason: there is no scheduler and no push in
this system, so "reports every minute" and "refreshed each minute" were both untrue. Readings exist
because a device posted them; the dashboard polls every twenty seconds.

## 12–13. The dashboard

It POSTed a demo device on mount whenever `/devices` returned an empty list. A failed request
therefore looked like an empty account and quietly created records. Removed; the account now shows a
genuine empty state with an explicit, labelled "Load a simulated tank" button.

The overview collapsed three distinct situations into one "Connecting…" card. It now distinguishes
still-loading, no-devices, and no-readings-yet, and when a sensor goes quiet it shows an amber banner
saying the figures are not live. Unguarded promises inside `setInterval` — which surfaced as
unhandled rejections and left the UI frozen on stale data — now catch and explain.

The statistic counters were fixed three times before being replaced:

1. `requestAnimationFrame` timestamps could precede the captured start time, making `p` negative and
   rendering **-256%**. The ratio of the wrong values was always exactly the ratio of the right ones
   (`-57/-72 = 38/48`), which is how the mechanism was identified.
2. Initialising at `0` displayed an incorrect **0%** on every path that never animated.
3. Initialising at the true value and rewinding to animate made the page paint **38%**, then jump
   backwards to **0%**.

A statistic is a factual claim, not decoration. The component now renders the value directly.

## 14–15. Accessibility and performance

- No visible focus indicator existed anywhere in the stylesheet (WCAG 2.4.7). Added
  `:focus-visible` outlines, a skip link, `aria-current` on the active dashboard section, and
  accessible names on both navigation regions.
- `recharts` was in the entry chunk, so every anonymous visitor downloaded the charting library
  before seeing the landing page. Dashboards are now lazy routes:
  **694 kB → 259 kB (gzip 202 kB → 86 kB)**, a 58% reduction on the first page most visitors load.

---

## Still open

These are known and not addressed in this pass:

1. **`INGEST_SECRET` is not set in production.** Ingestion fails closed, so hardware cannot post
   readings until it is configured. This is the intended safe default but it does block real
   hardware. Set it in Render and in the firmware.
2. **`DATABASE_URL` points at a deleted instance.** The app runs on the fallback target from
   `backend/config/database.json`, which is committed. See the security note below.
3. **The dashboard is a single 336-line component** with tab state, polling, chat and device
   management in one file. It works, but it is the least maintainable part of the frontend and the
   place where the most defects were found.
4. **`/stats` has no automated test.** The arithmetic is now correct against a hand-computed dataset,
   but nothing prevents a regression. A fixture with a known total volume would.
5. **`AI.purity` / `AI.leak` style fields are still read without guards** in a few dashboard
   branches; a device in an unexpected state can still throw inside a tab.
6. **`window.confirm` / `alert`** are still used for delete and reply confirmation.

## Security note

`backend/config/database.json` contains a working Supabase credential and is committed to a public
repository. It has been used as the fallback connection target during this audit.

**This credential should be rotated.** Rotating it requires updating that file (or removing the
fallback and setting `DATABASE_URL` properly), which is an operator decision with production impact,
so it was not done here.
