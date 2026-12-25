const express = require('express');
const path = require('path');
const healthRoutes = require('./routes/health.routes');
const authRoutes = require('./routes/auth.routes');
const userRoutes = require('./routes/user.routes');
const adminRoutes = require('./routes/admin.routes');
const notificationsRoutes = require('./routes/notifications.routes');
const dashboardRoutes = require('./routes/dashboard.routes');
const objectsRoutes = require('./routes/objects.routes');
const nodesRoutes = require('./routes/nodes.routes');
const integrityRoutes = require('./routes/integrity.routes');
const errorHandler = require('./middleware/errorHandler');
const config = require('./config');
const databaseService = require('./services/database.service');

const app = express();
const allowedOrigins = new Set(config.server.corsOrigins);

// Request logger
app.use((req, res, next) => {
  console.log(`[REQ] ${req.method} ${req.path}`);
  next();
});

// Basic security headers
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

// CORS handling (supports GitHub Pages -> Render API with Bearer token or cookies)
app.use((req, res, next) => {
  const origin = req.get('Origin');
  if (origin && allowedOrigins.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  }

  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// Standard body parsers
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));

app.use((req, res, next) => {
  const endResponse = res.end.bind(res);
  let responseEnding = false;
  res.end = (...args) => {
    if (responseEnding) return res;
    responseEnding = true;
    databaseService.flush()
      .then(() => endResponse(...args))
      .catch(err => {
        console.error('[Database] Failed to persist request changes:', err.message);
        if (res.headersSent) {
          endResponse();
          return;
        }
        res.statusCode = 500;
        res.removeHeader('Content-Length');
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        endResponse(JSON.stringify({ error: 'Unable to persist application data.' }));
      });
    return res;
  };
  next();
});

// API routes
app.use('/api', healthRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/user', userRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/notifications', notificationsRoutes);
app.use('/api', dashboardRoutes);
app.use('/api/objects', objectsRoutes);
app.use('/api/nodes', nodesRoutes);
app.use('/api/integrity', integrityRoutes);

// Strict allowlist for static frontend assets (NEVER expose .env, data/, src/, private uploads, etc.)
const publicDir = path.resolve(__dirname, '..');
const ALLOWED_STATIC_FILES = new Map([
  ['/', 'index.html'],
  ['/index.html', 'index.html'],
  ['/style.css', 'style.css'],
  ['/app.js', 'app.js']
]);

app.get(/^\/(index\.html|style\.css|app\.js)?$/, (req, res) => {
  const target = ALLOWED_STATIC_FILES.get(req.path);
  if (target) {
    return res.sendFile(path.join(publicDir, target));
  }
  return res.sendStatus(404);
});

// Explicit 403/404 for sensitive paths
app.use((req, res, next) => {
  if (req.path.startsWith('/api') || req.path.startsWith('/ws')) {
    return res.status(404).json({ error: 'API endpoint not found' });
  }
  const blocked = /^\/(\.env|\.git|\.allai|data|src|test|node_modules|package|Dockerfile|docker-compose|render\.yaml)/i;
  if (blocked.test(req.path)) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  if (req.method === 'GET') {
    return res.sendFile(path.join(publicDir, 'index.html'));
  }
  next();
});

// Centralized error handler
app.use(errorHandler);

module.exports = app;
