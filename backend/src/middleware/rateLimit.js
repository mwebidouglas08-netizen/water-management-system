/**
 * Small in-process rate limiter.
 *
 * There was none, so /api/auth/login could be brute-forced as fast as the
 * network allowed, and the unauthenticated ingest endpoint could be used to
 * flood the readings table. A dependency is not needed for this: a fixed-window
 * counter per key is enough to stop credential stuffing and accidental loops,
 * and it keeps the deploy surface unchanged.
 *
 * Limitation, stated honestly: state is per-process, so with several instances
 * the effective limit multiplies by the instance count. That is acceptable for
 * abuse damping; a shared store (Redis) would be needed for a hard global cap.
 */
function rateLimit({ windowMs = 60_000, max = 30, keyFn = (req) => req.ip, message } = {}) {
  const hits = new Map();

  // Keep the map from growing without bound on a long-lived process.
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
  }, Math.max(windowMs, 30_000));
  if (sweep.unref) sweep.unref();

  return function limiter(req, res, next) {
    const key = String(keyFn(req) || 'unknown');
    const now = Date.now();
    let entry = hits.get(key);

    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(key, entry);
    }
    entry.count += 1;

    const remaining = Math.max(0, max - entry.count);
    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(entry.resetAt / 1000)));

    if (entry.count > max) {
      const retry = Math.ceil((entry.resetAt - now) / 1000);
      res.setHeader('Retry-After', String(retry));
      return res.status(429).json({
        error: message || `Too many requests. Please wait ${retry} seconds and try again.`
      });
    }
    return next();
  };
}

module.exports = { rateLimit };
