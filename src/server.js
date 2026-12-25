const http = require('http');
const app = require('./app');
const config = require('./config');
const storageNodeService = require('./services/storage-node.service');
const uploadRequestService = require('./services/upload-request.service');
const authService = require('./services/auth.service');
const databaseService = require('./services/database.service');
const websocketService = require('./services/websocket.service');
const dashboardService = require('./services/dashboard.service');

const server = http.createServer(app);

// Initialize WebSockets
websocketService.initialize(server, '/ws');

// Periodic background polling & broadcasting to connected admin clients
let pollInterval = null;

function startBackgroundPolling() {
  if (pollInterval) clearInterval(pollInterval);
  pollInterval = setInterval(async () => {
    try {
      if (websocketService.hasAdminClients()) {
        const dashboard = await dashboardService.getDashboard();
        websocketService.broadcastToRole('admin', 'dashboard.updated', dashboard);
      }
    } catch {}
  }, config.monitoring.pollIntervalMs);
}

// Graceful shutdown
function setupGracefulShutdown(httpServer) {
  const shutdown = signal => {
    console.log(`\n[Server] Received ${signal}. Shutting down gracefully...`);
    if (pollInterval) clearInterval(pollInterval);
    websocketService.close();
    setTimeout(() => {
      process.exit(1);
    }, 10000).unref();
    httpServer.close(async () => {
      try {
        await databaseService.close();
      } catch (err) {
        console.error('[Database] Failed to flush data during shutdown:', err.message);
        process.exitCode = 1;
      }
      console.log('[Server] HTTP, WebSocket, and database connections closed. Exiting.');
      process.exit(process.exitCode || 0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

server.on('error', err => {
  if (err.code === 'EADDRINUSE') {
    console.error(`[Server] Port ${config.server.port} is already in use.`);
  } else {
    console.error('[Server] Fatal server error:', err);
  }
  process.exitCode = 1;
});

async function startServer(port = config.server.port, host = config.server.host) {
  await databaseService.initialize();
  storageNodeService.initialize();
  await storageNodeService.initializeObjectStorage();
  await uploadRequestService.initializeObjectStorage();
  const founderAdmin = authService.initializeAdmin();
  const portalAdmin = authService.initializePortalAdmin();
  await databaseService.flush();
  return new Promise(resolve => {
    server.listen(port, host, () => {
      storageNodeService.initialize();
      console.log(`====================================================`);
      console.log(` DATA MESH Distributed Storage running on http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);
      console.log(` Active Storage Mode: ${config.objectStorage.enabled ? 'S3-compatible durable object storage + local mesh cache' : 'Built-in Distributed Virtual Mesh (4 Nodes)'}`);
      console.log(` Auth System: In-memory demo sessions + persistent application data`);
      console.log(` Primary Super Admin: ${founderAdmin ? 'Configured' : 'NOT CONFIGURED (set ADMIN_USERNAME & ADMIN_PASSWORD)'}`);
      console.log(` Demonstration Admin: ${portalAdmin ? 'Configured' : 'NOT CONFIGURED (set ADMIN_PORTAL_PASSWORD)'}`);
      console.log(`====================================================`);

      startBackgroundPolling();
      setupGracefulShutdown(server);
      resolve(server);
    });
  });
}

// Auto-start if executed directly
if (require.main === module) {
  startServer().catch(err => {
    console.error('[Server] Failed to start:', err);
    process.exit(1);
  });
}

module.exports = {
  server,
  app,
  startServer
};
