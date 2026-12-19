const express = require('express');
const path = require('path');
const healthRoutes = require('./routes/health.routes');
const dashboardRoutes = require('./routes/dashboard.routes');
const objectsRoutes = require('./routes/objects.routes');
const nodesRoutes = require('./routes/nodes.routes');
const integrityRoutes = require('./routes/integrity.routes');
const errorHandler = require('./middleware/errorHandler');
const config = require('./config');

const app = express();
const allowedOrigins = new Set(config.server.corsOrigins);

// Request logger for debugging
app.use((req, res, next) => {
  console.log(`[REQ] ${req.method} ${req.path}`);
  next();
});

app.use((req, res, next) => {
  const origin = req.get('Origin');
  if (origin && allowedOrigins.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  }

  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// Standard middleware
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Serve frontend static files from the project root (after API routes)
const publicDir = path.resolve(__dirname, '..');


// API routes
app.use('/api', healthRoutes);
app.use('/api', dashboardRoutes);
app.use('/api/objects', objectsRoutes);
app.use('/api/nodes', nodesRoutes);
app.use('/api/integrity', integrityRoutes);

// Serve static frontend files (after API routes)
app.use(express.static(publicDir));

// SPA fallback for HTML5 navigation
app.use((req, res, next) => {
  if (req.method === 'GET' && !req.path.startsWith('/api') && !req.path.startsWith('/ws')) {
    return res.sendFile(path.join(publicDir, 'index.html'));
  }
  next();
});

// Centralized error handler
app.use(errorHandler);

module.exports = app;

