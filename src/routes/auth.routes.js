const express = require('express');
const router = express.Router();
const authService = require('../services/auth.service');
const notificationService = require('../services/notification.service');
const websocketService = require('../services/websocket.service');
const dashboardService = require('../services/dashboard.service');
const { requireAuth, extractToken, setSessionCookie, clearSessionCookie } = require('../middleware/auth');

function notifyAdmins() {
  if (websocketService.hasAdminClients()) {
    dashboardService.getDashboard().then(data => {
      websocketService.broadcastToRole('admin', 'dashboard.updated', data);
    }).catch(() => {});
  }
}

router.post('/register', (req, res, next) => {
  try {
    const user = authService.registerUser({
      fullName: req.body?.fullName,
      email: req.body?.email,
      password: req.body?.password,
      confirmPassword: req.body?.confirmPassword,
      ip: req.ip || req.socket?.remoteAddress,
      userAgent: req.get('User-Agent')
    });
    const session = authService.loginUser({
      email: user.email,
      password: req.body?.password,
      ip: req.ip || req.socket?.remoteAddress,
      userAgent: req.get('User-Agent')
    });

    notifyAdmins();
    setSessionCookie(res, session.token, session.expiresAt);

    res.status(201).json({
      success: true,
      message: 'Account created successfully.',
      token: session.token,
      expiresAt: session.expiresAt,
      user: session.user
    });
  } catch (err) {
    next(err);
  }
});

router.post('/demo-login', (req, res, next) => {
  try {
    const result = authService.loginDemo({
      username: req.body?.username,
      password: req.body?.password,
      ip: req.ip || req.socket?.remoteAddress,
      userAgent: req.get('User-Agent')
    });
    setSessionCookie(res, result.token, result.expiresAt);
    notifyAdmins();
    res.json({
      success: true,
      message: 'Demo login successful.',
      token: result.token,
      expiresAt: result.expiresAt,
      user: result.user
    });
  } catch (err) {
    next(err);
  }
});

router.post('/login', (req, res, next) => {
  try {
    const result = authService.loginUser({
      email: req.body?.email,
      password: req.body?.password,
      ip: req.ip || req.socket?.remoteAddress,
      userAgent: req.get('User-Agent')
    });

    setSessionCookie(res, result.token, result.expiresAt);
    notifyAdmins();

    res.json({
      success: true,
      message: 'Login successful.',
      token: result.token,
      expiresAt: result.expiresAt,
      user: result.user
    });
  } catch (err) {
    next(err);
  }
});

router.post('/admin/login', (req, res, next) => {
  try {
    const result = authService.loginAdmin({
      username: req.body?.username,
      password: req.body?.password,
      ip: req.ip || req.socket?.remoteAddress,
      userAgent: req.get('User-Agent')
    });

    setSessionCookie(res, result.token, result.expiresAt);

    res.json({
      success: true,
      message: 'Administrator login successful.',
      token: result.token,
      expiresAt: result.expiresAt,
      user: result.user
    });
  } catch (err) {
    next(err);
  }
});

router.post('/admin/invitations/accept', (req, res, next) => {
  try {
    const user = authService.acceptAdminInvitation({
      token: req.body?.token,
      fullName: req.body?.fullName,
      password: req.body?.password
    });
    res.status(201).json({
      success: true,
      message: 'Administrator account activated. You can now sign in through the Admin Portal.',
      user
    });
  } catch (err) {
    next(err);
  }
});

router.post('/logout', (req, res) => {
  const token = extractToken(req);
  const auth = token ? authService.authenticateToken(token) : null;
  authService.logout(token, auth?.user || null, {
    ip: req.ip || req.socket?.remoteAddress,
    userAgent: req.get('User-Agent')
  });
  clearSessionCookie(res);
  res.json({ success: true, message: 'Logged out successfully.' });
});

router.get('/me', requireAuth, (req, res) => {
  const unreadNotifications = authService.isAdministrator(req.user) && authService.hasPermission(req.user, 'view_dashboard')
    ? notificationService.getUnreadCountForAdmin()
    : notificationService.getUnreadCountForUser(req.user.id);

  const stats = req.user.role === 'user'
    ? authService.getUserUploadStats(req.user.id)
    : null;

  res.json({
    user: req.user,
    stats,
    unreadNotifications
  });
});

module.exports = router;
