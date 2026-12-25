const express = require('express');
const router = express.Router();
const notificationService = require('../services/notification.service');
const authService = require('../services/auth.service');
const { requireAuth } = require('../middleware/auth');

router.use(requireAuth);
router.use((req, res, next) => {
  if (authService.isAdministrator(req.user) && !authService.hasPermission(req.user, 'view_dashboard')) {
    return res.status(403).json({ error: 'Forbidden: view dashboard permission required.' });
  }
  return next();
});

router.get('/', (req, res) => {
  const unreadOnly = req.query.unread === 'true';
  if (authService.isAdministrator(req.user)) {
    return res.json({
      notifications: notificationService.getForAdmin({ limit: 100, unreadOnly }),
      unreadCount: notificationService.getUnreadCountForAdmin()
    });
  }
  return res.json({
    notifications: notificationService.getForUser(req.user.id, { limit: 100, unreadOnly }),
    unreadCount: notificationService.getUnreadCountForUser(req.user.id)
  });
});

router.post('/:id/read', (req, res, next) => {
  try {
    const updated = notificationService.markRead(req.params.id, req.user);
    if (!updated) {
      return res.status(404).json({ error: 'Notification not found.' });
    }
    res.json({ success: true, notification: updated });
  } catch (err) {
    next(err);
  }
});

router.post('/read-all', (req, res) => {
  const result = notificationService.markAllRead(req.user);
  res.json({ success: true, updated: result.updated });
});

module.exports = router;
