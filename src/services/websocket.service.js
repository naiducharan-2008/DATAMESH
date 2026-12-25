const { WebSocketServer } = require('ws');
const config = require('../config');
const authService = require('./auth.service');
const { parseCookies } = require('../middleware/auth');

class WebSocketService {
  constructor() {
    this.wss = null;
    this.clients = new Set(); // Set<{ ws, userId, role }>
    this.pingInterval = null;
  }

  extractWsToken(req) {
    try {
      const url = new URL(req.url || '/', 'http://localhost');
      const tokenParam = url.searchParams.get('token');
      if (tokenParam) return tokenParam.trim();
    } catch {}

    const authHeader = req.headers?.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      return authHeader.slice(7).trim();
    }

    const cookies = parseCookies(req.headers?.cookie);
    if (cookies[config.auth.cookieName]) {
      return cookies[config.auth.cookieName];
    }

    return null;
  }

  initialize(httpServer, path = '/ws') {
    const allowedOrigins = new Set(config.server.corsOrigins);
    this.wss = new WebSocketServer({
      server: httpServer,
      path,
      verifyClient: ({ origin }, done) => {
        done(!origin || !allowedOrigins.size || allowedOrigins.has(origin));
      }
    });

    this.wss.on('connection', (ws, req) => {
      const token = this.extractWsToken(req);
      const auth = authService.authenticateToken(token);
      if (!auth) {
        try {
          ws.close(4001, 'Authentication required');
        } catch {}
        return;
      }

      const clientRecord = {
        ws,
        userId: auth.user.id,
        token
      };

      ws.isAlive = true;
      this.clients.add(clientRecord);

      ws.on('pong', () => {
        ws.isAlive = true;
      });

      ws.on('close', () => {
        this.clients.delete(clientRecord);
      });

      ws.on('error', () => {
        this.clients.delete(clientRecord);
      });
    });

    this.pingInterval = setInterval(() => {
      for (const client of this.clients) {
        if (!client.ws.isAlive) {
          this.clients.delete(client);
          client.ws.terminate();
          continue;
        }
        client.ws.isAlive = false;
        client.ws.ping();
      }
    }, 30000);

    return this.wss;
  }

  hasAdminClients() {
    for (const c of this.clients) {
      const auth = authService.authenticateToken(c.token);
      if (auth && authService.isAdministrator(auth.user) && authService.hasPermission(auth.user, 'view_dashboard') && c.ws.readyState === 1) return true;
    }
    return false;
  }

  broadcastToRole(role, type, data) {
    if (!this.wss || !this.clients.size) return;
    const payload = JSON.stringify({ type, data });
    for (const client of this.clients) {
      const auth = authService.authenticateToken(client.token);
      if (!auth) {
        this.clients.delete(client);
        client.ws.close(4001, 'Session expired');
        continue;
      }
      const roleMatches = auth.user.role === role || (role === 'admin' && auth.user.role === 'super_admin');
      const authorized = role !== 'admin' || authService.hasPermission(auth.user, 'view_dashboard');
      if (roleMatches && authorized && client.ws.readyState === 1) {
        try {
          client.ws.send(payload);
        } catch {
          this.clients.delete(client);
        }
      }
    }
  }

  broadcastToUser(userId, type, data) {
    if (!this.wss || !this.clients.size) return;
    const payload = JSON.stringify({ type, data });
    for (const client of this.clients) {
      if (client.userId === userId && client.ws.readyState === 1) {
        try {
          client.ws.send(payload);
        } catch {
          this.clients.delete(client);
        }
      }
    }
  }

  broadcast(type, data) {
    // Only broadcast full dashboard data to admins; send safe refresh signal to regular users
    if (type === 'dashboard.updated') {
      this.broadcastToRole('admin', type, data);
      this.broadcastToRole('user', 'user.refresh', { updatedAt: new Date().toISOString() });
      return;
    }
    this.broadcastToRole('admin', type, data);
  }

  close() {
    if (this.pingInterval) {
      clearInterval(this.pingInterval);
      this.pingInterval = null;
    }
    if (this.wss) {
      for (const client of this.clients) {
        try {
          client.ws.close();
        } catch {}
      }
      this.clients.clear();
      this.wss.close();
      this.wss = null;
    }
  }
}

module.exports = new WebSocketService();
