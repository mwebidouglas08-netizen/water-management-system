const { query } = require('../db');

/**
 * Load a device and decide whether the caller may act on it.
 *
 * Every per-device endpoint used to take the id straight from the URL and query
 * by it alone. Authentication proved *who* was asking, never *whether the device
 * was theirs* — so any signed-in account could read any other account's tank
 * level, flow, water quality, history and analytics by guessing an id, and could
 * flip other people's alerts to read. Verified against a running instance: a
 * second user got HTTP 200 on /latest, /history, /stats and /summary of the
 * first user's device.
 *
 * Rules:
 *   - owner:      may read and write their own device
 *   - technician: may read any device (they are dispatched to fix them) but does
 *                 not own the data; writes stay with the owner and admins
 *   - admin:      any device, including writes
 *
 * Responds 404 — not 403 — for a device the caller cannot see. A 403 would
 * confirm the id exists, which is exactly the information an enumeration attack
 * wants.
 */
async function loadDeviceForUser(deviceId, user, { write = false } = {}) {
  if (!/^[0-9a-f-]{36}$/i.test(String(deviceId || ''))) {
    return { ok: false, status: 404, error: 'No device' };
  }
  const r = await query('SELECT * FROM devices WHERE id=$1', [deviceId]);
  if (!r.rows.length) return { ok: false, status: 404, error: 'No device' };
  const dev = r.rows[0];

  const isAdmin = user && user.role === 'admin';
  const isTech = user && user.role === 'technician';
  const isOwner = user && dev.user_id === user.id;

  if (isAdmin) return { ok: true, device: dev };
  if (isOwner) return { ok: true, device: dev };
  if (isTech && !write) return { ok: true, device: dev, readOnly: true };

  return { ok: false, status: 404, error: 'No device' };
}

/** Express-friendly wrapper: returns the device or sends the response itself. */
async function requireVisibleDevice(req, res, opts) {
  const result = await loadDeviceForUser(req.params.deviceId, req.user, opts);
  if (!result.ok) {
    res.status(result.status).json({ error: result.error });
    return null;
  }
  return result.device;
}

module.exports = { loadDeviceForUser, requireVisibleDevice };
