const config = require('../config');
const authService = require('../services/auth.service');

function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return cookies;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      cookies[key] = decodeURIComponent(val);
    } catch {
      cookies[key] = val;
    }
  }
  return cookies;
}

function extractToken(req) {
  const authHeader = req.get('Authorization') || req.get('authorization');
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }

  const cookies = parseCookies(req.headers?.cookie);
  if (cookies[config.auth.cookieName]) {
    return cookies[config.auth.cookieName];
  }

  return null;
}

function setSessionCookie(res, token, expiresAt) {
  const isProd = config.server.nodeEnv === 'production';
  const expires = new Date(expiresAt).toUTCString();
  const sameSite = isProd ? 'None; Secure' : 'Lax';
  res.setHeader(
    'Set-Cookie',
    `${config.auth.cookieName}=${encodeURIComponent(token)}; Path=/; Expires=${expires}; HttpOnly; SameSite=${sameSite}`
  );
}

function clearSessionCookie(res) {
  const isProd = config.server.nodeEnv === 'production';
  const sameSite = isProd ? 'None; Secure' : 'Lax';
  res.setHeader(
    'Set-Cookie',
    `${config.auth.cookieName}=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=${sameSite}`
  );
}

function requireAuth(req, res, next) {
  const token = extractToken(req);
  if (!token) {
    return res.status(401).json({ error: 'Authentication required. Please log in.' });
  }

  const auth = authService.authenticateToken(token);
  if (!auth) {
    return res.status(401).json({ error: 'Invalid or expired session. Please log in again.' });
  }

  req.user = auth.user;
  req.session = auth.session;
  req.authToken = token;
  return next();
}

function requireAdmin(req, res, next) {
  requireAuth(req, res, () => {
    if (!authService.isAdministrator(req.user)) {
      return res.status(403).json({ error: 'Forbidden: Administrator access required.' });
    }
    return next();
  });
}

function requirePermission(permission) {
  return (req, res, next) => {
    requireAdmin(req, res, () => {
      if (!authService.hasPermission(req.user, permission)) {
        return res.status(403).json({ error: `Forbidden: ${permission.replaceAll('_', ' ')} permission required.` });
      }
      return next();
    });
  };
}

function requirePrimarySuperAdmin(req, res, next) {
  requireAuth(req, res, () => {
    if (!authService.isPrimarySuperAdmin(req.user)) {
      return res.status(403).json({ error: 'Forbidden: Primary Super Admin access required.' });
    }
    return next();
  });
}

module.exports = {
  parseCookies,
  extractToken,
  setSessionCookie,
  clearSessionCookie,
  requireAuth,
  requireAdmin,
  requirePermission,
  requirePrimarySuperAdmin
};
