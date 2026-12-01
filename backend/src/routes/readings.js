const express = require('express');
const { query } = require('../db');
const { authRequired, roleRequired } = require('../middleware/auth');
const { requireVisibleDevice, loadDeviceForUser } = require('../middleware/ownership');
const { simulateReading } = require('../services/iotSimulator');
const { purityScore, detectLeak, shortageForecast } = require('../services/ai');

const router = express.Router();

function toLiters(levelPct, capacity) { return (Number(levelPct) / 100) * Number(capacity || 10000); }

// POST /api/ingest/:deviceKey  (ESP32 or simulator)
// POST /api/readings/ingest/:deviceKey  (ESP32 or an authenticated simulator)
//
// SECURITY: this used to be fully open. `INGEST_SECRET` was optional, so with it
// unset — which is how production was running — anyone who knew (or guessed) a
// device key could write arbitrary levels, flow and water-quality numbers into
// any tenant's device. Verified: an unauthenticated request injected
// tds_ppm 9999 / turbidity 99 into another user's tank and raised alerts on it.
//
// Now a write requires EITHER the shared INGEST_SECRET (for hardware, which
// cannot hold a user token) OR a signed-in token for the device's owner or an
// admin. If INGEST_SECRET is unset, hardware ingestion is refused in production
// rather than silently left open.
router.post('/ingest/:deviceKey', async (req, res) => {
  try {
    const d = await query('SELECT * FROM devices WHERE device_key=$1', [req.params.deviceKey]);
    if (!d.rows.length) return res.status(404).json({ error: 'Unknown device' });
    const dev = d.rows[0];

    const secret = process.env.INGEST_SECRET;
    const supplied = req.headers['x-ingest-secret'];
    const hasValidSecret = Boolean(secret) && supplied === secret;

    let hasToken = false;
    const h = req.headers.authorization || '';
    if (h.startsWith('Bearer ')) {
      try {
        const { signingKey } = require('../middleware/auth');
        const jwt = require('jsonwebtoken');
        const payload = jwt.verify(h.slice(7), signingKey());
        const isAdmin = payload.role === 'admin';
        const isOwner = dev.user_id === payload.id;
        hasToken = isAdmin || isOwner;
      } catch { hasToken = false; }
    }

    if (!hasValidSecret && !hasToken) {
      if (!secret && process.env.NODE_ENV === 'production') {
        // Fail closed and say why. Previously this failed open.
        console.error('[ingest] rejected: INGEST_SECRET is not set on this service.');
        return res.status(503).json({
          error: 'Device ingestion is not configured. Set INGEST_SECRET on the server.'
        });
      }
      return res.status(401).json({ error: 'Not authorised to write readings for this device.' });
    }

    const p = req.body || {};
    const volume = p.volume_liters ?? toLiters(p.level_percent ?? 50, dev.capacity_liters);
    const row = (await query(
      `INSERT INTO readings(device_id,level_percent,volume_liters,flow_lpm,pressure_bar,tds_ppm,turbidity_ntu,ph,temp_c,battery)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [dev.id, p.level_percent ?? 50, volume, p.flow_lpm ?? 0, p.pressure_bar ?? 2,
       p.tds_ppm ?? 250, p.turbidity_ntu ?? 0.8, p.ph ?? 7.1, p.temp_c ?? 23, p.battery ?? 98]
    )).rows[0];
    await query('UPDATE devices SET last_seen=NOW(), status=$2 WHERE id=$1', [dev.id, 'online']);

    // AI pass
    const recent = (await query('SELECT * FROM readings WHERE device_id=$1 ORDER BY ts DESC LIMIT 60', [dev.id])).rows;
    const purity = purityScore(row);
    const leak = detectLeak(recent);
    const shortage = shortageForecast(row, dev.capacity_liters);
    const mkAlert = async (kind, severity, title, detail, advice) => {
      const dup = await query(
        `SELECT id FROM alerts WHERE device_id=$1 AND kind=$2 AND created_at > NOW() - INTERVAL '2 hours' LIMIT 1`,
        [dev.id, kind]
      );
      if (dup.rows.length) return;
      await query(
        `INSERT INTO alerts(device_id,user_id,kind,severity,title,detail,ai_advice) VALUES($1,$2,$3,$4,$5,$6,$7)`,
        [dev.id, dev.user_id, kind, severity, title, detail, advice]
      );
    };
    if (leak.burst) await mkAlert('burst', 'critical', `Burst suspected — ${dev.name}`, leak.reason, leak.advice);
    else if (leak.leak) await mkAlert('leak_suspected', 'high', `Leak suspected — ${dev.name}`, leak.reason, leak.advice);
    if (purity.score < 50) await mkAlert('purity_risk', purity.score < 30 ? 'critical' : 'high', `Unsafe water quality — ${dev.name}`, `Score ${purity.score} (${purity.grade}). ${purity.issues.join(' ')}`, purity.advice);
    if (shortage.level === 'critical' || shortage.level === 'high')
      await mkAlert('shortage_risk', shortage.level === 'critical' ? 'critical' : 'high', `Shortage risk — ${dev.name}`, shortage.msg, 'Ration non-essentials, schedule refill/bowser now.');

    res.json({ ok: true, reading: row, ai: { purity, leak, shortage } });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Ingest failed' }); }
});

// GET /api/readings/:deviceId/latest
//
// Two fixes here:
//   - the device is now looked up through requireVisibleDevice(), so an id
//     belonging to someone else returns 404 instead of their tank data.
//   - this endpoint no longer INSERTs. A GET must not mutate state: it made
//     "read the dashboard" write a fake reading every 3 minutes, inflating the
//     readings table, corrupting the hourly/daily aggregates and making
//     analytics and the bill estimate wrong. When data is stale we now say so
//     (stale:true, staleForMinutes) and let the UI show an honest "last seen"
//     instead of inventing numbers.
router.get('/:deviceId/latest', authRequired, async (req, res) => {
  const dev = await requireVisibleDevice(req, res);
  if (!dev) return;

  const latest = (await query('SELECT * FROM readings WHERE device_id=$1 ORDER BY ts DESC LIMIT 1', [dev.id])).rows[0];

  if (!latest) {
    return res.json({
      device: dev, latest: null, recent: [], stale: true, staleForMinutes: null,
      message: 'No readings yet. The sensor has not reported since this site was added.',
      ai: null
    });
  }

  const ageMs = Date.now() - new Date(latest.ts).getTime();
  const staleForMinutes = Math.round(ageMs / 60000);
  const stale = ageMs > 15 * 60 * 1000;

  const recent = (await query('SELECT * FROM readings WHERE device_id=$1 ORDER BY ts DESC LIMIT 60', [dev.id])).rows;
  res.json({
    device: dev, latest, recent, stale, staleForMinutes,
    message: stale
      ? `Last reading was ${staleForMinutes} minutes ago. The sensor may be offline.`
      : null,
    ai: {
      purity: purityScore(latest),
      leak: detectLeak(recent),
      shortage: shortageForecast(latest, dev.capacity_liters)
    }
  });
});

// GET /api/readings/:deviceId/history?hours=24
router.get('/:deviceId/history', authRequired, async (req, res) => {
  const dev = await requireVisibleDevice(req, res);
  if (!dev) return;
  const hours = Math.min(168, Math.max(1, Number(req.query.hours) || 24));
  const r = await query(
    `SELECT * FROM readings WHERE device_id=$1 AND ts > NOW() - ($2 || ' hours')::INTERVAL ORDER BY ts ASC LIMIT 2000`,
    [dev.id, String(hours)]
  );
  res.json(r.rows);
});

// GET /api/alerts (mine)
router.get('/alerts/mine', authRequired, async (req, res) => {
  const r = await query('SELECT a.*, d.name as device_name FROM alerts a LEFT JOIN devices d ON d.id=a.device_id WHERE a.user_id=$1 ORDER BY a.created_at DESC LIMIT 100', [req.user.id]);
  res.json(r.rows);
});

// Scoped to the caller's own alerts. Previously any signed-in user could mark
// any alert in the system as read by id, silently hiding another operator's
// alerts from their dashboard.
router.patch('/alerts/:id/read', authRequired, async (req, res) => {
  const r = await query(
    'UPDATE alerts SET is_read=true WHERE id=$1 AND user_id=$2 RETURNING id',
    [req.params.id, req.user.id]
  );
  if (!r.rows.length) return res.status(404).json({ error: 'No such alert' });
  res.json({ ok: true });
});

// GET /api/readings/:deviceId/stats?days=7 — daily aggregates + trend + bill estimate
router.get('/:deviceId/stats', authRequired, async (req, res) => {
  try {
    const days = Math.min(60, Math.max(1, Number(req.query.days) || 7));
    const dev = await requireVisibleDevice(req, res);
    if (!dev) return;

    // Volume is the integral of flow over time, not the mean flow times 1440.
    // The old formula (avg_flow * 1440) assumed the tap ran at the average rate
    // for all 24 hours, so a site that is busy at 7am and idle at night was
    // billed as if it flowed steadily — overstating use, and understating it
    // wherever consumption peaks. Each reading is now joined to the next one and
    // the pair contributes a trapezoid: mean of the two rates x elapsed minutes.
    // Gaps longer than MAX_GAP_MIN are treated as the limit of what we can claim:
    // a sensor that was offline for a day must not be billed as a day of flow.
    const MAX_GAP_MIN = 15;
    const FLOOR = `CASE WHEN next_ts IS NULL THEN NULL
      ELSE LEAST(EXTRACT(EPOCH FROM (next_ts - ts)) / 60.0, $3)
           * (COALESCE(flow_lpm, 0) + COALESCE(next_flow, 0)) / 2.0 END`;

    const daily = (await query(
      `WITH s AS (
         SELECT ts, flow_lpm, level_percent, tds_ppm, turbidity_ntu,
                LEAD(ts) OVER (ORDER BY ts) AS next_ts,
                LEAD(flow_lpm) OVER (ORDER BY ts) AS next_flow
         FROM readings
         WHERE device_id=$1 AND ts > NOW() - (($2 || ' days')::interval * 2)
       )
       SELECT date_trunc('day', ts)::date AS "day",
              AVG(flow_lpm)::float avg_flow,
              AVG(level_percent)::float avg_level,
              MIN(level_percent)::float min_level,
              MAX(tds_ppm)::float max_tds,
              MAX(turbidity_ntu)::float max_turb,
              COUNT(*) samples,
              SUM(${FLOOR})::float AS litres
       FROM s GROUP BY 1 ORDER BY 1 ASC`,
      [dev.id, String(days), MAX_GAP_MIN]
    )).rows;

    // Split on the same boundary so "current" and "previous" are equal-length
    // periods. trendPct previously compared current litres/day against the mean
    // flow (litres per MINUTE) of the older half of the current window — two
    // different periods in two different units.
    const boundary = new Date();
    boundary.setUTCDate(boundary.getUTCDate() - days);
    boundary.setUTCHours(0, 0, 0, 0);

    // Today's bucket is still filling up. Counting it as a full day would drag
    // the daily average down every morning, so it is charted but excluded from
    // the average and the trend.
    const startOfToday = new Date();
    startOfToday.setUTCHours(0, 0, 0, 0);

    const cur = { litres: 0, dayCount: 0 };
    const prior = { litres: 0, dayCount: 0 };
    const perDay = [];
    for (const r of daily) {
      const litres = Number(r.litres) || 0;
      const dayKey = new Date(r.day).getTime();
      const isCurrent = dayKey >= boundary.getTime();
      const isComplete = dayKey < startOfToday.getTime();
      if (isCurrent) {
        if (isComplete) { cur.litres += litres; cur.dayCount += 1; }
        if (r.samples > 1) {
          perDay.push({
            ...r,
            litres_day: Math.round(litres),
            m3_day: Number((litres / 1000).toFixed(2)),
            partial: !isComplete
          });
        }
      } else if (isComplete) {
        prior.litres += litres;
        prior.dayCount += 1;
      }
    }

    // Only claim a trend when both periods have real data and the baseline is
    // non-trivial; otherwise 0 would read as "no change" when it means "unknown".
    const curAvg = cur.dayCount ? cur.litres / cur.dayCount : 0;
    const priorAvg = prior.dayCount ? prior.litres / prior.dayCount : 0;
    const trendPct = (prior.dayCount && cur.dayCount && priorAvg > 0)
      ? Number((((curAvg - priorAvg) / priorAvg) * 100).toFixed(1))
      : 0;

    // Total volume includes today, because it is real water that has been used.
    const totalLitres = cur.litres + perDay.filter((r) => r.partial).reduce((a, r) => a + r.litres_day, 0);
    const totalM3 = Number((totalLitres / 1000).toFixed(2));
    const TARIFF = 55; // KES per m3 — flat planning estimate, stated in UI
    res.json({
      days,
      perDay,
      avgLitresDay: Math.round(curAvg),
      totalM3,
      trendPct,
      trendBasis: prior.dayCount && cur.dayCount
        ? `Compared with the ${prior.dayCount} day${prior.dayCount === 1 ? '' : 's'} before this period (${Math.round(priorAvg)} L/day).`
        : 'Not enough history yet to compare periods.',
      estBillKES: Math.round(totalM3 * TARIFF),
      tariffNote: `Estimated at a flat KES ${TARIFF}/m3 for planning. Your utility tariff may differ.`
    });
  } catch (e) {
    console.error('[stats]', e.message);
    res.status(503).json({ error: 'Analytics temporarily unavailable.' });
  }
});

// GET /api/readings/:deviceId/summary — plain-language AI briefing for the user
router.get('/:deviceId/summary', authRequired, async (req, res) => {
  try {
    const dev = await requireVisibleDevice(req, res);
    if (!dev) return;
    const latest = (await query('SELECT * FROM readings WHERE device_id=$1 ORDER BY ts DESC LIMIT 1', [dev.id])).rows[0];
    if (!latest) return res.json({ headline: 'No readings yet.', paragraphs: [], tips: [] });
    const recent = (await query('SELECT * FROM readings WHERE device_id=$1 ORDER BY ts DESC LIMIT 60', [dev.id])).rows;
    const purity = purityScore(latest);
    const leak = detectLeak(recent);
    const shortage = shortageForecast(latest, dev.capacity_liters);
    const paragraphs = [];
    paragraphs.push(`${dev.name} holds about ${Number(latest.volume_liters).toFixed(0)} litres (${Number(latest.level_percent).toFixed(0)} percent of ${dev.capacity_liters} litres). At recent use this is ${shortage.msg}`);
    paragraphs.push(`Water quality scores ${purity.score} out of 100 (${purity.grade}). ${purity.advice}`);
    paragraphs.push(leak.leak ? `Attention: ${leak.reason} ${leak.advice}` : `No leak signature right now. ${leak.reason}`);
    const tips = [];
    if (shortage.level === 'critical' || shortage.level === 'high') tips.push('Schedule a refill or bowser within 24 hours and ration non-essential use first.');
    if (purity.score < 70) tips.push('Clean the tank and service filters this week, then compare the next score.');
    if (!leak.leak) tips.push('Keep the habit: glance at night flow once a week — anything above 2 litres per minute deserves a walk of the line.');
    else tips.push('Read the meter tonight at 10pm and again at 5am with no use in between to confirm the leak.');
    if (Number(latest.battery) < 30) tips.push('The sensor battery is low — recharge or swap it so monitoring never gaps.');
    const headline = leak.burst ? 'Possible burst — act now' : leak.leak ? 'A leak is likely — investigate today' : shortage.level === 'critical' ? 'Water running out — refill now' : purity.score < 50 ? 'Water quality needs treatment' : 'Everything looks normal';
    res.json({ headline, paragraphs, tips });
  } catch (e) {
    console.error('[summary]', e.message);
    res.status(503).json({ error: 'Briefing temporarily unavailable.' });
  }
});

module.exports = router;
