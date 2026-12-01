const jwt = require('jsonwebtoken');

/**
 * Signing key.
 *
 * The previous code fell back to the literal 'dev-secret' when JWT_SECRET was
 * unset. In production that is catastrophic: the string is in the open-source
 * repository, so anyone could mint a token with role:'admin' and take over the
 * platform. A missing key is now fatal in production and merely a warning in
 * development.
 */
const DEV_SECRET = 'dev-secret-do-not-use-in-production';

function signingKey() {
  const key = process.env.JWT_SECRET;
  if (key && key.length >= 8) return key;
  if (process.env.NODE_ENV === 'production') {
    // Throwing here aborts boot, which is the correct failure mode: a service
    // that accepts forged tokens is worse than a service that is down.
    const err = new Error(
      'JWT_SECRET is missing or too short. Set it to a random value of at least 32 ' +
      'characters (Render generates one automatically). Refusing to start in production ' +
      'because the default key is public and tokens could be forged.'
    );
    err.code = 'NO_JWT_SECRET';
    throw err;
  }
  return DEV_SECRET;
}

function signToken(user) {
  return jwt.sign(
    { id: user.id, email: user.email, role: user.role, name: user.name },
    signingKey(),
    { expiresIn: '7d' }
  );
}

function authRequired(req, res, next) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Missing token' });
  try {
    req.user = jwt.verify(token, signingKey());
    return next();
  } catch {
    return res.status(401).json({ error: 'Invalid token' });
  }
}

function roleRequired(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role))
      return res.status(403).json({ error: 'Forbidden for role ' + (req.user && req.user.role) });
    next();
  };
}

module.exports = { signToken, authRequired, roleRequired, signingKey };
