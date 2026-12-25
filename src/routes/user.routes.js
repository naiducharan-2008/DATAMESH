const express = require('express');
const router = express.Router();
const authService = require('../services/auth.service');
const uploadRequestService = require('../services/upload-request.service');
const storageNodeService = require('../services/storage-node.service');
const notificationService = require('../services/notification.service');
const databaseService = require('../services/database.service');
const { requireAuth } = require('../middleware/auth');

router.use(requireAuth);

router.get('/dashboard', (req, res) => {
  const userId = req.user.id;
  const uploadStats = uploadRequestService.getRequestStats(userId);
  const sharedFiles = storageNodeService.listObjects({ approvedOnly: true });
  const recentUploads = uploadRequestService.getRequests({ uploaderId: userId }).slice(0, 8);
  const notifications = notificationService.getForUser(userId, { limit: 30 });
  const unreadNotifications = notificationService.getUnreadCountForUser(userId);
  const settings = databaseService.getSettings();

  res.json({
    user: req.user,
    stats: {
      totalUploads: uploadStats.total,
      pendingUploads: uploadStats.pending,
      approvedUploads: uploadStats.approved,
      declinedUploads: uploadStats.declined,
      sharedFilesCount: sharedFiles.length,
      unreadNotifications
    },
    maxUploadMb: settings.maxUploadMb || 100,
    requireApproval: settings.requireApproval !== false,
    recentUploads,
    notifications
  });
});

router.get('/uploads', (req, res) => {
  const status = String(req.query.status || 'all').toLowerCase();
  const search = String(req.query.search || '');
  const allowedStatuses = ['all', 'pending', 'approved', 'declined'];
  const safeStatus = allowedStatuses.includes(status) ? status : 'all';

  const uploads = uploadRequestService.getRequests({
    status: safeStatus,
    search,
    uploaderId: req.user.id
  });

  res.json({
    uploads,
    stats: uploadRequestService.getRequestStats(req.user.id)
  });
});

router.get('/uploads/:id', (req, res, next) => {
  try {
    const request = uploadRequestService.getRequestById(req.params.id);
    if (!request) {
      return res.status(404).json({ error: 'Upload request not found.' });
    }
    if (!authService.isAdministrator(req.user) && request.uploaderId !== req.user.id) {
      return res.status(403).json({ error: 'Forbidden: you can only view your own upload requests.' });
    }
    if (authService.isAdministrator(req.user) && !authService.hasPermission(req.user, 'manage_users') && request.uploaderId !== req.user.id) {
      return res.status(403).json({ error: 'Forbidden: manage users permission required.' });
    }
    res.json({ upload: request });
  } catch (err) {
    next(err);
  }
});

router.get('/shared-files', (req, res) => {
  const q = String(req.query.search || '').trim().toLowerCase();
  const files = storageNodeService.listObjects({ approvedOnly: true })
    .filter(f => !q || (f.name || '').toLowerCase().includes(q) || (f.originalName || '').toLowerCase().includes(q) || (f.uploaderName || '').toLowerCase().includes(q))
    .map(f => ({
      name: f.name,
      originalName: f.originalName || f.name,
      mimeType: f.mimeType || 'application/octet-stream',
      size: f.size,
      sizeBytes: f.sizeBytes,
      lastModified: f.lastModified,
      approvedAt: f.approvedAt || f.lastModified,
      uploaderName: f.uploaderName || 'Administrator',
      status: f.status,
      approvalStatus: 'approved'
    }));

  res.json({ files });
});

router.get('/notifications', (req, res) => {
  const unreadOnly = req.query.unread === 'true';
  const notifications = notificationService.getForUser(req.user.id, { limit: 100, unreadOnly });
  const unreadCount = notificationService.getUnreadCountForUser(req.user.id);
  res.json({ notifications, unreadCount });
});

router.get('/profile', (req, res) => {
  const user = authService.getUserById(req.user.id);
  const stats = authService.getUserUploadStats(req.user.id);
  res.json({ user, stats });
});

module.exports = router;
