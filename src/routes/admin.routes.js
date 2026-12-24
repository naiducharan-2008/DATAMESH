const express = require('express');
const router = express.Router();
const authService = require('../services/auth.service');
const uploadRequestService = require('../services/upload-request.service');
const notificationService = require('../services/notification.service');
const activityService = require('../services/activity.service');
const databaseService = require('../services/database.service');
const dashboardService = require('../services/dashboard.service');
const websocketService = require('../services/websocket.service');
const { requirePermission, requirePrimarySuperAdmin } = require('../middleware/auth');

function broadcastAdminAndUser(userId = null) {
  dashboardService.getDashboard().then(data => {
    websocketService.broadcastToRole('admin', 'dashboard.updated', data);
  }).catch(() => {});

  if (userId) {
    websocketService.broadcastToUser(userId, 'user.refresh', { updatedAt: new Date().toISOString() });
  }
}

router.get('/users', requirePermission('manage_users'), (req, res) => {
  const search = String(req.query.search || '');
  const status = String(req.query.status || 'all');
  const users = authService.getUsersWithStats({
    search,
    status: ['all', 'active', 'suspended'].includes(status) ? status : 'all',
    includeAdmin: false
  });
  res.json({ users, total: users.length });
});

router.get('/users/:id', requirePermission('manage_users'), (req, res) => {
  const users = authService.getUsersWithStats({ includeAdmin: false });
  const user = users.find(u => u.id === req.params.id);
  if (!user) {
    return res.status(404).json({ error: 'User not found.' });
  }
  const uploads = uploadRequestService.getRequests({ uploaderId: user.id });
  const loginHistory = authService.getLoginActivity({ limit: 50 }).filter(e => e.userId === user.id);
  res.json({ user, uploads, loginHistory });
});

router.patch('/users/:id/status', requirePermission('manage_users'), (req, res, next) => {
  try {
    const updated = authService.updateUserStatus(req.params.id, req.body?.status, req.user);
    broadcastAdminAndUser(updated.id);
    res.json({ success: true, user: updated });
  } catch (err) {
    next(err);
  }
});

router.get('/login-activity', requirePermission('view_activity'), (req, res) => {
  const limit = Math.min(300, Math.max(10, Number(req.query.limit || 150)));
  const eventType = String(req.query.eventType || 'all');
  const search = String(req.query.search || '');
  const records = authService.getLoginActivity({ limit, eventType, search });
  res.json({ records, total: records.length });
});

router.get('/requests', requirePermission('manage_uploads'), (req, res) => {
  const status = String(req.query.status || 'all').toLowerCase();
  const search = String(req.query.search || '');
  const safeStatus = ['all', 'pending', 'approved', 'declined'].includes(status) ? status : 'all';
  const requests = uploadRequestService.getRequests({ status: safeStatus, search });
  const stats = uploadRequestService.getRequestStats();
  res.json({ requests, stats });
});

router.get('/requests/:id', requirePermission('manage_uploads'), (req, res) => {
  const request = uploadRequestService.getRequestById(req.params.id);
  if (!request) {
    return res.status(404).json({ error: 'Upload request not found.' });
  }
  res.json({ request });
});

router.get('/requests/:id/preview', requirePermission('manage_uploads'), async (req, res, next) => {
  try {
    const { request, buffer, mimeType } = await uploadRequestService.readRequestFile(req.params.id);
    const safeMime = String(mimeType || 'application/octet-stream');

    // Enforce safe preview headers so uploaded HTML/SVG cannot execute scripts
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox");
    res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(request.originalName)}"`);
    res.setHeader('Content-Type', safeMime.includes('html') || safeMime.includes('svg') ? 'text/plain; charset=utf-8' : safeMime);
    res.setHeader('Content-Length', buffer.length);
    res.send(buffer);
  } catch (err) {
    next(err);
  }
});

router.get('/requests/:id/download', requirePermission('manage_uploads'), async (req, res, next) => {
  try {
    const { request, buffer, mimeType } = await uploadRequestService.readRequestFile(req.params.id);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', mimeType || 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(request.originalName)}"`);
    res.setHeader('Content-Length', buffer.length);
    res.send(buffer);
  } catch (err) {
    next(err);
  }
});

router.post('/requests/:id/approve', requirePermission('manage_uploads'), async (req, res, next) => {
  try {
    const result = await uploadRequestService.approveRequest(req.params.id, req.user);
    broadcastAdminAndUser(result.request.uploaderId);
    res.json({
      success: true,
      message: `"${result.request.originalName}" approved and published to Shared Files.`,
      request: result.request,
      object: result.object
    });
  } catch (err) {
    next(err);
  }
});

router.post('/requests/:id/decline', requirePermission('manage_uploads'), (req, res, next) => {
  try {
    const request = uploadRequestService.declineRequest(req.params.id, req.user, req.body?.reason);
    broadcastAdminAndUser(request.uploaderId);
    res.json({
      success: true,
      message: `"${request.originalName}" declined.`,
      request
    });
  } catch (err) {
    next(err);
  }
});

router.get('/notifications', requirePermission('view_dashboard'), (req, res) => {
  const unreadOnly = req.query.unread === 'true';
  const notifications = notificationService.getForAdmin({ limit: 150, unreadOnly });
  const unreadCount = notificationService.getUnreadCountForAdmin();
  const pendingRequestsCount = uploadRequestService.getRequestStats().pending;
  res.json({ notifications, unreadCount, pendingRequestsCount });
});

router.get('/activity', requirePermission('view_activity'), (req, res) => {
  const limit = Math.min(200, Math.max(10, Number(req.query.limit || 100)));
  const events = activityService.getActivity(limit);
  res.json({ events, total: events.length });
});

router.get('/settings', requirePermission('manage_settings'), (req, res) => {
  res.json({ settings: databaseService.getSettings() });
});

router.patch('/settings', requirePermission('manage_settings'), (req, res) => {
  const updated = databaseService.updateSettings(req.body || {});
  activityService.recordActivity({
    type: 'settings updated',
    status: 'ok',
    message: `Administrator updated system settings (maxUpload=${updated.maxUploadMb}MB, replication=${updated.replicationFactor}x, registration=${updated.allowRegistration ? 'open' : 'closed'})`,
    actorId: req.user.id,
    actorName: req.user.fullName,
    actorRole: req.user.role
  });
  broadcastAdminAndUser(null);
  res.json({ success: true, settings: updated });
});

router.get('/administrators', requirePermission('manage_administrators'), (req, res) => {
  res.json({
    administrators: authService.getAdministrators(req.user),
    invitations: authService.getAdminInvitations(req.user)
  });
});

router.post('/administrators', requirePermission('manage_administrators'), (req, res, next) => {
  try {
    const user = authService.createAdministrator({
      fullName: req.body?.fullName,
      username: req.body?.username,
      email: req.body?.email,
      password: req.body?.password,
      permissions: req.body?.permissions,
      createdBy: req.user
    });
    broadcastAdminAndUser(user.id);
    res.status(201).json({ success: true, user });
  } catch (err) {
    next(err);
  }
});

router.post('/administrators/invitations', requirePermission('manage_administrators'), (req, res, next) => {
  try {
    const result = authService.createAdminInvitation({
      email: req.body?.email,
      fullName: req.body?.fullName,
      role: req.body?.role,
      permissions: req.body?.permissions,
      createdBy: req.user
    });
    res.status(201).json({
      success: true,
      invitation: result.invitation,
      token: result.token
    });
  } catch (err) {
    next(err);
  }
});

router.delete('/administrators/invitations/:id', requirePermission('manage_administrators'), (req, res, next) => {
  try {
    res.json(authService.revokeAdminInvitation(req.params.id, req.user));
  } catch (err) {
    next(err);
  }
});

router.patch('/administrators/credentials', requirePrimarySuperAdmin, (req, res, next) => {
  try {
    const user = authService.updatePrimaryCredentials({
      currentPassword: req.body?.currentPassword,
      username: req.body?.username,
      password: req.body?.password
    }, req.user);
    res.json({ success: true, user });
  } catch (err) {
    next(err);
  }
});

router.patch('/administrators/:id', requirePermission('manage_administrators'), (req, res, next) => {
  try {
    const user = authService.updateAdministrator(req.params.id, {
      fullName: req.body?.fullName,
      username: req.body?.username,
      email: req.body?.email,
      password: req.body?.password,
      role: req.body?.role,
      permissions: req.body?.permissions,
      status: req.body?.status
    }, req.user);
    broadcastAdminAndUser(user.id);
    res.json({ success: true, user });
  } catch (err) {
    next(err);
  }
});

router.delete('/administrators/:id', requirePermission('manage_administrators'), (req, res, next) => {
  try {
    const user = authService.removeAdministrator(req.params.id, req.user);
    broadcastAdminAndUser(user.id);
    res.json({ success: true, user });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
