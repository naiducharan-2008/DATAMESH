const crypto = require('crypto');
const config = require('../config');
const databaseService = require('./database.service');
const activityService = require('./activity.service');
const notificationService = require('./notification.service');

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

class AuthService {
  hashPassword(password) {
    const salt = crypto.randomBytes(16).toString('hex');
    const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
    return `scrypt$${salt}$${derived}`;
  }

  verifyPassword(password, storedHash) {
    if (!storedHash || typeof storedHash !== 'string') return false;
    const parts = storedHash.split('$');
    if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
    const [, salt, originalHex] = parts;
    try {
      const derived = crypto.scryptSync(String(password), salt, 64);
      const original = Buffer.from(originalHex, 'hex');
      if (derived.length !== original.length) return false;
      return crypto.timingSafeEqual(derived, original);
    } catch {
      return false;
    }
  }

  hashToken(rawToken) {
    return crypto.createHash('sha256').update(String(rawToken)).digest('hex');
  }

  safeEqualStrings(a, b) {
    const bufA = Buffer.from(String(a ?? ''));
    const bufB = Buffer.from(String(b ?? ''));
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  }

  sanitizeUser(user) {
    if (!user) return null;
    const { passwordHash, ...safe } = user;
    return safe;
  }

  isAdminConfigured() {
    return Boolean(config.auth.adminUsername && config.auth.adminPassword);
  }

  initializeAdmin() {
    const users = databaseService.getCollection('users');
    const sessions = databaseService.getCollection('sessions');
    const adminUsername = config.auth.adminUsername;
    const adminPassword = config.auth.adminPassword;

    if (!adminUsername || !adminPassword) {
      console.warn('[Auth] ADMIN_USERNAME or ADMIN_PASSWORD is not configured in environment. Admin login is disabled until configured.');
      return null;
    }

    const normalizedUsername = adminUsername.trim();
    const now = new Date().toISOString();

    // Ensure only ONE authorized administrator account is active
    let targetAdmin = null;
    let changed = false;

    for (const user of users) {
      if (user.role === 'admin') {
        if (user.username === normalizedUsername) {
          targetAdmin = user;
        } else {
          // Deactivate any previously configured different admin account
          if (user.status !== 'suspended') {
            user.status = 'suspended';
            user.updatedAt = now;
            changed = true;
          }
          // Revoke its sessions
          for (let i = sessions.length - 1; i >= 0; i--) {
            if (sessions[i].userId === user.id) {
              sessions.splice(i, 1);
              changed = true;
            }
          }
        }
      }
    }

    if (!targetAdmin) {
      targetAdmin = {
        id: 'usr_admin_primary',
        fullName: 'Cluster Administrator',
        email: normalizedUsername,
        username: normalizedUsername,
        passwordHash: this.hashPassword(adminPassword),
        role: 'admin',
        status: 'active',
        createdAt: now,
        lastLoginAt: null,
        updatedAt: now
      };
      // Avoid ID collision if another record somehow has that id
      if (users.some(u => u.id === targetAdmin.id)) {
        targetAdmin.id = databaseService.generateId('adm');
      }
      users.push(targetAdmin);
      changed = true;
    } else {
      if (targetAdmin.status !== 'active') {
        targetAdmin.status = 'active';
        changed = true;
      }
      if (!this.verifyPassword(adminPassword, targetAdmin.passwordHash)) {
        targetAdmin.passwordHash = this.hashPassword(adminPassword);
        targetAdmin.updatedAt = now;
        changed = true;
      }
    }

    if (changed) {
      databaseService.save();
    }

    return this.sanitizeUser(targetAdmin);
  }

  recordLoginEvent({ userId = null, role = 'user', emailOrUsername, fullName = null, eventType, ip = null, userAgent = null }) {
    const records = databaseService.getCollection('loginActivity');
    const entry = {
      id: databaseService.generateId('log'),
      userId,
      role,
      emailOrUsername: String(emailOrUsername || ''),
      fullName: fullName || emailOrUsername || '',
      eventType,
      ip: ip || 'unknown',
      userAgent: String(userAgent || '').slice(0, 200),
      createdAt: new Date().toISOString()
    };
    records.unshift(entry);
    if (records.length > 500) {
      records.length = 500;
    }
    databaseService.save();
    return entry;
  }

  createSession(user, { ip = null, userAgent = null } = {}) {
    const sessions = databaseService.getCollection('sessions');
    this.pruneExpiredSessions();

    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = this.hashToken(rawToken);
    const now = Date.now();
    const expiresAt = new Date(now + config.auth.sessionTtlMs).toISOString();

    sessions.push({
      tokenHash,
      userId: user.id,
      role: user.role,
      createdAt: new Date(now).toISOString(),
      expiresAt,
      ip: ip || 'unknown',
      userAgent: String(userAgent || '').slice(0, 200)
    });

    databaseService.save();
    return { token: rawToken, expiresAt };
  }

  pruneExpiredSessions() {
    const sessions = databaseService.getCollection('sessions');
    const now = Date.now();
    let removed = false;
    for (let i = sessions.length - 1; i >= 0; i--) {
      if (Date.parse(sessions[i].expiresAt) <= now) {
        sessions.splice(i, 1);
        removed = true;
      }
    }
    if (removed) {
      databaseService.save();
    }
  }

  registerUser({ fullName, email, password, confirmPassword, ip = null, userAgent = null }) {
    const settings = databaseService.getSettings();
    if (!settings.allowRegistration) {
      const err = new Error('New user registration is currently disabled by the administrator.');
      err.status = 403;
      throw err;
    }

    const cleanName = String(fullName || '').trim();
    const cleanEmail = String(email || '').trim().toLowerCase();
    const rawPassword = String(password || '');
    const rawConfirm = String(confirmPassword ?? '');

    if (cleanName.length < 2 || cleanName.length > 100) {
      const err = new Error('Please provide your full name (2–100 characters).');
      err.status = 400;
      throw err;
    }

    if (!EMAIL_REGEX.test(cleanEmail)) {
      const err = new Error('Please enter a valid email address.');
      err.status = 400;
      throw err;
    }

    if (rawPassword.length < 6) {
      const err = new Error('Password must be at least 6 characters long.');
      err.status = 400;
      throw err;
    }

    if (rawPassword !== rawConfirm) {
      const err = new Error('Password and confirm password do not match.');
      err.status = 400;
      throw err;
    }

    if (config.auth.adminUsername && cleanEmail === config.auth.adminUsername.toLowerCase()) {
      const err = new Error('This identifier is reserved and cannot be registered.');
      err.status = 409;
      throw err;
    }

    const users = databaseService.getCollection('users');
    const existing = users.find(u => u.email && u.email.toLowerCase() === cleanEmail);
    if (existing) {
      const err = new Error('An account with this email address already exists.');
      err.status = 409;
      throw err;
    }

    const now = new Date().toISOString();
    const user = {
      id: databaseService.generateId('usr'),
      fullName: cleanName,
      email: cleanEmail,
      username: cleanEmail,
      passwordHash: this.hashPassword(rawPassword),
      role: 'user', // Strictly enforce regular user role
      status: 'active',
      createdAt: now,
      lastLoginAt: null,
      updatedAt: now
    };

    users.push(user);
    databaseService.save();

    this.recordLoginEvent({
      userId: user.id,
      role: 'user',
      emailOrUsername: user.email,
      fullName: user.fullName,
      eventType: 'register',
      ip,
      userAgent
    });

    activityService.recordActivity({
      type: 'user registered',
      status: 'ok',
      message: `New user account registered: ${user.fullName} (${user.email})`,
      actorId: user.id,
      actorName: user.fullName,
      actorRole: 'user'
    });

    notificationService.create({
      recipientRole: 'admin',
      type: 'user_registered',
      title: 'New User Registered',
      message: `${user.fullName} (${user.email}) created a new account.`,
      relatedUserId: user.id
    });

    return this.sanitizeUser(user);
  }

  loginUser({ email, password, ip = null, userAgent = null }) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const rawPassword = String(password || '');

    if (!cleanEmail || !rawPassword) {
      const err = new Error('Email address and password are required.');
      err.status = 400;
      throw err;
    }

    const users = databaseService.getCollection('users');
    const user = users.find(
      u => u.role === 'user' && u.email && u.email.toLowerCase() === cleanEmail
    );

    if (!user || !this.verifyPassword(rawPassword, user.passwordHash)) {
      this.recordLoginEvent({
        userId: user?.id || null,
        role: 'user',
        emailOrUsername: cleanEmail,
        fullName: user?.fullName || cleanEmail,
        eventType: 'login_failed',
        ip,
        userAgent
      });
      const err = new Error('Invalid email address or password.');
      err.status = 401;
      throw err;
    }

    if (user.status !== 'active') {
      const err = new Error('Your account has been suspended. Please contact the administrator.');
      err.status = 403;
      throw err;
    }

    user.lastLoginAt = new Date().toISOString();
    user.updatedAt = user.lastLoginAt;
    databaseService.save();

    const session = this.createSession(user, { ip, userAgent });

    this.recordLoginEvent({
      userId: user.id,
      role: 'user',
      emailOrUsername: user.email,
      fullName: user.fullName,
      eventType: 'login',
      ip,
      userAgent
    });

    activityService.recordActivity({
      type: 'user login',
      status: 'ok',
      message: `${user.fullName} (${user.email}) logged in`,
      actorId: user.id,
      actorName: user.fullName,
      actorRole: 'user'
    });

    notificationService.create({
      recipientRole: 'admin',
      type: 'user_login',
      title: 'User Login',
      message: `${user.fullName} (${user.email}) signed in to the dashboard.`,
      relatedUserId: user.id
    });

    return {
      token: session.token,
      expiresAt: session.expiresAt,
      user: this.sanitizeUser(user)
    };
  }

  loginAdmin({ username, password, ip = null, userAgent = null }) {
    if (!this.isAdminConfigured()) {
      const err = new Error('Administrator authentication is not configured on the server.');
      err.status = 503;
      throw err;
    }

    const cleanUsername = String(username || '').trim();
    const rawPassword = String(password || '');

    if (!cleanUsername || !rawPassword) {
      const err = new Error('Administrator username and password are required.');
      err.status = 400;
      throw err;
    }

    this.initializeAdmin();

    const users = databaseService.getCollection('users');
    const admin = users.find(
      u => u.role === 'admin' && u.status === 'active' && u.username === config.auth.adminUsername
    );

    const usernameMatches = this.safeEqualStrings(cleanUsername, config.auth.adminUsername);
    const passwordMatches = admin && this.verifyPassword(rawPassword, admin.passwordHash);

    if (!usernameMatches || !passwordMatches) {
      this.recordLoginEvent({
        userId: null,
        role: 'admin',
        emailOrUsername: cleanUsername,
        fullName: 'Administrator attempt',
        eventType: 'login_failed',
        ip,
        userAgent
      });
      const err = new Error('Invalid administrator credentials.');
      err.status = 401;
      throw err;
    }

    admin.lastLoginAt = new Date().toISOString();
    admin.updatedAt = admin.lastLoginAt;
    databaseService.save();

    const session = this.createSession(admin, { ip, userAgent });

    this.recordLoginEvent({
      userId: admin.id,
      role: 'admin',
      emailOrUsername: admin.username,
      fullName: admin.fullName,
      eventType: 'admin_login',
      ip,
      userAgent
    });

    activityService.recordActivity({
      type: 'admin login',
      status: 'ok',
      message: `Administrator (${admin.username}) signed in to the control panel`,
      actorId: admin.id,
      actorName: admin.fullName,
      actorRole: 'admin'
    });

    return {
      token: session.token,
      expiresAt: session.expiresAt,
      user: this.sanitizeUser(admin)
    };
  }

  authenticateToken(rawToken) {
    if (!rawToken || typeof rawToken !== 'string') return null;

    this.pruneExpiredSessions();
    const tokenHash = this.hashToken(rawToken);
    const sessions = databaseService.getCollection('sessions');
    const session = sessions.find(s => s.tokenHash === tokenHash);
    if (!session) return null;

    const users = databaseService.getCollection('users');
    const user = users.find(u => u.id === session.userId);
    if (!user || user.status !== 'active') return null;

    return {
      session,
      user: this.sanitizeUser(user)
    };
  }

  logout(rawToken, user = null, { ip = null, userAgent = null } = {}) {
    if (!rawToken) return;
    const tokenHash = this.hashToken(rawToken);
    const sessions = databaseService.getCollection('sessions');
    const idx = sessions.findIndex(s => s.tokenHash === tokenHash);
    if (idx !== -1) {
      sessions.splice(idx, 1);
      databaseService.save();
    }

    if (user) {
      this.recordLoginEvent({
        userId: user.id,
        role: user.role,
        emailOrUsername: user.role === 'admin' ? user.username : user.email,
        fullName: user.fullName,
        eventType: 'logout',
        ip,
        userAgent
      });
    }
  }

  getUserById(userId) {
    const users = databaseService.getCollection('users');
    const user = users.find(u => u.id === userId);
    return user ? this.sanitizeUser(user) : null;
  }

  getUserUploadStats(userId) {
    const requests = databaseService.getCollection('uploadRequests');
    const mine = requests.filter(r => r.uploaderId === userId);
    return {
      totalUploads: mine.length,
      approvedUploads: mine.filter(r => r.status === 'approved').length,
      pendingUploads: mine.filter(r => r.status === 'pending').length,
      declinedUploads: mine.filter(r => r.status === 'declined').length
    };
  }

  getUsersWithStats({ search = '', status = 'all', includeAdmin = false } = {}) {
    const users = databaseService.getCollection('users');
    const requests = databaseService.getCollection('uploadRequests');
    const q = String(search || '').trim().toLowerCase();

    return users
      .filter(u => includeAdmin || u.role === 'user')
      .filter(u => status === 'all' || u.status === status)
      .map(u => {
        const safe = this.sanitizeUser(u);
        const userReqs = requests.filter(r => r.uploaderId === u.id);
        return {
          ...safe,
          totalUploads: userReqs.length,
          approvedUploads: userReqs.filter(r => r.status === 'approved').length,
          pendingUploads: userReqs.filter(r => r.status === 'pending').length,
          declinedUploads: userReqs.filter(r => r.status === 'declined').length
        };
      })
      .filter(u => {
        if (!q) return true;
        return (
          (u.id || '').toLowerCase().includes(q) ||
          (u.fullName || '').toLowerCase().includes(q) ||
          (u.email || '').toLowerCase().includes(q) ||
          (u.username || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  }

  updateUserStatus(userId, newStatus, adminUser) {
    if (!['active', 'suspended'].includes(newStatus)) {
      const err = new Error('Invalid status. Must be "active" or "suspended".');
      err.status = 400;
      throw err;
    }

    const users = databaseService.getCollection('users');
    const user = users.find(u => u.id === userId);
    if (!user) {
      const err = new Error('User not found.');
      err.status = 404;
      throw err;
    }
    if (user.role === 'admin') {
      const err = new Error('Cannot modify status of the administrator account.');
      err.status = 403;
      throw err;
    }

    user.status = newStatus;
    user.updatedAt = new Date().toISOString();

    if (newStatus === 'suspended') {
      const sessions = databaseService.getCollection('sessions');
      for (let i = sessions.length - 1; i >= 0; i--) {
        if (sessions[i].userId === user.id) {
          sessions.splice(i, 1);
        }
      }
    }

    databaseService.save();

    activityService.recordActivity({
      type: 'user status changed',
      status: newStatus === 'active' ? 'ok' : 'warning',
      message: `Admin changed ${user.fullName} (${user.email}) status to ${newStatus.toUpperCase()}`,
      actorId: adminUser?.id || null,
      actorName: adminUser?.fullName || 'Administrator',
      actorRole: 'admin'
    });

    notificationService.create({
      recipientUserId: user.id,
      type: 'system',
      title: 'Account Status Updated',
      message: `Your account status has been set to ${newStatus}.`
    });

    return this.sanitizeUser(user);
  }

  getLoginActivity({ limit = 150, eventType = 'all', search = '' } = {}) {
    const records = databaseService.getCollection('loginActivity');
    const q = String(search || '').trim().toLowerCase();
    return records
      .filter(r => eventType === 'all' || r.eventType === eventType)
      .filter(r => {
        if (!q) return true;
        return (
          (r.fullName || '').toLowerCase().includes(q) ||
          (r.emailOrUsername || '').toLowerCase().includes(q) ||
          (r.userId || '').toLowerCase().includes(q) ||
          (r.eventType || '').toLowerCase().includes(q)
        );
      })
      .slice(0, limit);
  }
}

module.exports = new AuthService();
