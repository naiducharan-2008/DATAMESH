const databaseService = require('./database.service');

function isAdminRole(role) {
  return role === 'admin' || role === 'super_admin';
}

class NotificationService {
  constructor(maxNotifications = 300) {
    this.maxNotifications = maxNotifications;
  }

  create({
    recipientRole = null,
    recipientUserId = null,
    type = 'system',
    title,
    message,
    relatedRequestId = null,
    relatedUserId = null
  }) {
    const list = databaseService.getCollection('notifications');
    const notification = {
      id: databaseService.generateId('ntf'),
      recipientRole,
      recipientUserId,
      type,
      title,
      message,
      relatedRequestId,
      relatedUserId,
      isRead: false,
      createdAt: new Date().toISOString(),
      readAt: null
    };
    list.unshift(notification);
    if (list.length > this.maxNotifications) {
      list.length = this.maxNotifications;
    }
    databaseService.save();
    return notification;
  }

  getForAdmin({ limit = 100, unreadOnly = false } = {}) {
    const list = databaseService.getCollection('notifications');
    let items = list.filter(n => n.recipientRole === 'admin');
    if (unreadOnly) {
      items = items.filter(n => !n.isRead);
    }
    return items.slice(0, limit);
  }

  getForUser(userId, { limit = 100, unreadOnly = false } = {}) {
    const list = databaseService.getCollection('notifications');
    let items = list.filter(n => n.recipientUserId === userId);
    if (unreadOnly) {
      items = items.filter(n => !n.isRead);
    }
    return items.slice(0, limit);
  }

  getUnreadCountForAdmin() {
    const list = databaseService.getCollection('notifications');
    return list.filter(n => n.recipientRole === 'admin' && !n.isRead).length;
  }

  getUnreadCountForUser(userId) {
    const list = databaseService.getCollection('notifications');
    return list.filter(n => n.recipientUserId === userId && !n.isRead).length;
  }

  markRead(notificationId, user) {
    const list = databaseService.getCollection('notifications');
    const notification = list.find(n => n.id === notificationId);
    if (!notification) {
      return null;
    }

    const canAccess =
      (isAdminRole(user.role) && notification.recipientRole === 'admin') ||
      notification.recipientUserId === user.id;

    if (!canAccess) {
      const err = new Error('Forbidden: cannot modify this notification');
      err.status = 403;
      throw err;
    }

    if (!notification.isRead) {
      notification.isRead = true;
      notification.readAt = new Date().toISOString();
      databaseService.save();
    }
    return notification;
  }

  markAllRead(user) {
    const list = databaseService.getCollection('notifications');
    const now = new Date().toISOString();
    let updated = 0;
    for (const n of list) {
      if (n.isRead) continue;
      const matches =
        (isAdminRole(user.role) && n.recipientRole === 'admin') ||
        n.recipientUserId === user.id;
      if (matches) {
        n.isRead = true;
        n.readAt = now;
        updated++;
      }
    }
    if (updated > 0) {
      databaseService.save();
    }
    return { updated };
  }
}

module.exports = new NotificationService();
