const crypto = require('crypto');
const config = require('../config');
const databaseService = require('./database.service');
const activityService = require('./activity.service');
const notificationService = require('./notification.service');

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ADMIN_PERMISSIONS = [
  'view_dashboard',
  'manage_users',
  'manage_uploads',
  'manage_storage',
  'view_activity',
  'manage_settings',
  'manage_administrators'
];

class AuthService {
  constructor() {
    this.demoSessions = new Map();
  }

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

  loginDemo({ username, password }) {
    const enteredUsername = String(username || '');
    const enteredPassword = String(password || '');
    if (!enteredUsername.trim() || !enteredPassword) {
      const err = new Error('Enter a username and password to continue.');
      err.status = 400;
      throw err;
    }

    let user;
    if (enteredUsername === 'admin@123') {
      if (enteredPassword !== '123@123') {
        const err = new Error('Invalid administrator password.');
        err.status = 401;
        throw err;
      }

      const existingDemoAdmin = databaseService.getCollection('users')
        .find(account => account.isPortalAdmin === true);
      user = {
        id: existingDemoAdmin?.id || databaseService.generateId('demo_admin'),
        fullName: 'Demo Administrator',
        email: 'admin@local.invalid',
        username: 'admin@123',
        role: 'admin',
        permissions: [...ADMIN_PERMISSIONS],
        isPrimarySuperAdmin: false,
        isPortalAdmin: false,
        status: 'active',
        isDemo: true
      };
    } else {
      user = {
        id: databaseService.generateId('demo_user'),
        fullName: enteredUsername,
        email: enteredUsername.includes('@') ? enteredUsername : `${databaseService.generateId('demo')}@local.invalid`,
        username: enteredUsername,
        role: 'user',
        status: 'active',
        isDemo: true
      };
    }

    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + config.auth.sessionTtlMs).toISOString();
    const session = {
      id: databaseService.generateId('demo_session'),
      userId: user.id,
      expiresAt,
      demo: true
    };
    this.demoSessions.set(token, { session, user: this.sanitizeUser(user) });
    return { token, expiresAt, user: this.sanitizeUser(user) };
  }

  isDemoToken(rawToken) {
    return typeof rawToken === 'string' && this.demoSessions.has(rawToken);
  }

  isAdminConfigured() {
    return Boolean(
      (config.auth.adminUsername && config.auth.adminPassword) ||
      databaseService.getCollection('users').some(user => this.isAdministrator(user) && user.status === 'active')
    );
  }

  initializeAdmin() {
    const users = databaseService.getCollection('users');
    const adminUsername = config.auth.adminUsername;
    const adminPassword = config.auth.adminPassword;

    const existingPrimary = users.find(user => user.isPrimarySuperAdmin === true);
    if (existingPrimary) {
      let changed = false;
      for (const user of users) {
        if (user.role === 'super_admin' && user !== existingPrimary) {
          user.role = 'admin';
          user.updatedAt = new Date().toISOString();
          changed = true;
        }
      }
      if (changed) databaseService.save();
      return this.sanitizeUser(existingPrimary);
    }

    const existingSuperAdmin = users.find(user => user.role === 'super_admin');
    if (existingSuperAdmin) {
      existingSuperAdmin.isPrimarySuperAdmin = true;
      for (const user of users) {
        if (user.role === 'super_admin' && user !== existingSuperAdmin) {
          user.role = 'admin';
          user.updatedAt = new Date().toISOString();
        }
      }
      databaseService.save();
      return this.sanitizeUser(existingSuperAdmin);
    }

    if (!adminUsername || !adminPassword) {
      console.warn('[Auth] ADMIN_USERNAME or ADMIN_PASSWORD is not configured. Super Admin bootstrap is disabled.');
      return null;
    }

    const normalizedUsername = adminUsername.trim();
    if (normalizedUsername.toLowerCase() === config.auth.portalAdminUsername.toLowerCase()) {
      console.error('[Auth] Founder and Portal Admin usernames must be distinct. Founder bootstrap was skipped.');
      return null;
    }

    const legacyAdmin = users.find(user =>
      user.role === 'admin' && user.isPortalAdmin !== true && user.username === normalizedUsername
    );
    if (legacyAdmin) {
      legacyAdmin.role = 'super_admin';
      legacyAdmin.isPrimarySuperAdmin = true;
      legacyAdmin.permissions = [...ADMIN_PERMISSIONS];
      databaseService.save();
      return this.sanitizeUser(legacyAdmin);
    }

    const now = new Date().toISOString();
    const primary = {
      id: 'usr_super_admin_primary',
      fullName: 'DATA MESH Super Administrator',
      email: normalizedUsername.toLowerCase(),
      username: normalizedUsername,
      passwordHash: this.hashPassword(adminPassword),
      role: 'super_admin',
      permissions: [...ADMIN_PERMISSIONS],
      isPrimarySuperAdmin: true,
      status: 'active',
      createdAt: now,
      lastLoginAt: null,
      updatedAt: now
    };
    if (users.some(user => user.id === primary.id)) {
      primary.id = databaseService.generateId('adm');
    }
    users.push(primary);
    databaseService.save();
    return this.sanitizeUser(primary);
  }

  initializePortalAdmin() {
    const users = databaseService.getCollection('users');
    const portalAdmins = users.filter(user => user.isPortalAdmin === true);
    if (portalAdmins.length > 1) {
      console.error('[Auth] Multiple Portal Admin records exist. Automatic bootstrap was skipped.');
      return null;
    }

    const portalAdmin = portalAdmins[0];
    if (portalAdmin) {
      const portalEmail = 'admin@local.invalid';
      const identityCollision = users.some(user =>
        user !== portalAdmin && (
          user.username?.toLowerCase() === config.auth.portalAdminUsername.toLowerCase() ||
          user.email?.toLowerCase() === config.auth.portalAdminUsername.toLowerCase() ||
          user.username?.toLowerCase() === portalEmail ||
          user.email?.toLowerCase() === portalEmail
        )
      );
      if (identityCollision) {
        console.error('[Auth] Portal Admin identity conflicts with another account. Automatic bootstrap was skipped.');
        return null;
      }

      let changed = false;
      if (portalAdmin.username !== config.auth.portalAdminUsername) {
        portalAdmin.username = config.auth.portalAdminUsername;
        changed = true;
      }
      if (portalAdmin.email !== portalEmail) {
        portalAdmin.email = portalEmail;
        changed = true;
      }
      if (portalAdmin.role !== 'admin') {
        portalAdmin.role = 'admin';
        changed = true;
      }
      if (portalAdmin.isPrimarySuperAdmin === true) {
        portalAdmin.isPrimarySuperAdmin = false;
        changed = true;
      }
      if (config.auth.portalAdminPassword &&
          !this.verifyPassword(config.auth.portalAdminPassword, portalAdmin.passwordHash)) {
        portalAdmin.passwordHash = this.hashPassword(config.auth.portalAdminPassword);
        changed = true;
      }
      if (changed) {
        portalAdmin.updatedAt = new Date().toISOString();
        databaseService.save();
      }
      return this.sanitizeUser(portalAdmin);
    }

    if (!config.auth.portalAdminPassword) {
      console.warn('[Auth] ADMIN_PORTAL_PASSWORD is not configured. Portal Admin bootstrap is disabled.');
      return null;
    }

    const username = config.auth.portalAdminUsername;
    const normalizedUsername = username.toLowerCase();
    const portalEmail = 'admin@local.invalid';
    const collision = users.find(user =>
      user.username?.toLowerCase() === normalizedUsername ||
      user.email?.toLowerCase() === normalizedUsername ||
      user.username?.toLowerCase() === portalEmail ||
      user.email?.toLowerCase() === portalEmail
    );
    if (collision) {
      console.error('[Auth] Portal Admin username is already assigned. Portal Admin bootstrap was skipped.');
      return null;
    }

    const now = new Date().toISOString();
    const admin = {
      id: databaseService.generateId('adm'),
      fullName: 'DATA MESH Administrator',
      email: portalEmail,
      username,
      passwordHash: this.hashPassword(config.auth.portalAdminPassword),
      role: 'admin',
      permissions: [...ADMIN_PERMISSIONS],
      isPrimarySuperAdmin: false,
      isPortalAdmin: true,
      status: 'active',
      createdAt: now,
      lastLoginAt: null,
      updatedAt: now
    };
    users.push(admin);
    databaseService.save();
    return this.sanitizeUser(admin);
  }

  isAdministrator(user) {
    return Boolean(user && ['admin', 'super_admin'].includes(user.role));
  }

  hasPermission(user, permission) {
    if (this.isPrimarySuperAdmin(user)) return true;
    return this.isAdministrator(user) && Array.isArray(user.permissions) && user.permissions.includes(permission);
  }

  isPrimarySuperAdmin(user) {
    return user?.role === 'super_admin' && user.isPrimarySuperAdmin === true;
  }

  isManagedBy(user, manager) {
    if (!user || !manager || user.id === manager.id || !this.isAdministrator(user)) return false;
    if (this.isPrimarySuperAdmin(manager)) return !user.isPrimarySuperAdmin;

    const users = databaseService.getCollection('users');
    let parentId = user.parentAdminId || user.createdBy || null;
    const visited = new Set();
    while (parentId && !visited.has(parentId)) {
      if (parentId === manager.id) return true;
      visited.add(parentId);
      const parent = users.find(candidate => candidate.id === parentId);
      parentId = parent?.parentAdminId || parent?.createdBy || null;
    }
    return false;
  }

  getAdministrators(actor = null) {
    const users = databaseService.getCollection('users');
    const loginActivity = databaseService.getCollection('loginActivity');
    return users
      .filter(user => this.isAdministrator(user) && (!actor || this.isManagedBy(user, actor) || this.isPrimarySuperAdmin(user) && this.isPrimarySuperAdmin(actor)))
      .map(user => {
        const safe = this.sanitizeUser(user);
        const creator = users.find(candidate => candidate.id === user.createdBy);
        const manager = users.find(candidate => candidate.id === user.parentAdminId);
        return {
          ...safe,
          createdByName: creator?.fullName || (user.isPrimarySuperAdmin ? 'System' : 'Unknown'),
          parentAdminName: manager?.fullName || null,
          loginHistory: loginActivity.filter(entry => entry.userId === user.id).slice(0, 20)
        };
      })
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  }

  getAdminInvitations(actor = null) {
    const now = Date.now();
    const users = databaseService.getCollection('users');
    return databaseService.getCollection('adminInvitations')
      .filter(invite => {
        if (invite.acceptedAt || invite.revokedAt || Date.parse(invite.expiresAt) <= now) return false;
        if (!actor || this.isPrimarySuperAdmin(actor)) return true;
        const creator = users.find(user => user.id === (invite.parentAdminId || invite.createdBy));
        return Boolean(creator && (creator.id === actor.id || this.isManagedBy(creator, actor)));
      })
      .map(({ tokenHash, ...invite }) => invite);
  }

  createAdministrator({ fullName, username, email, password, permissions = [], createdBy }) {
    const cleanName = String(fullName || '').trim();
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanUsername = String(username || '').trim();
    const rawPassword = String(password || '');

    if (cleanName.length < 2 || cleanName.length > 100) {
      const err = new Error('Administrator name must be 2–100 characters.');
      err.status = 400;
      throw err;
    }
    if (!EMAIL_REGEX.test(cleanEmail)) {
      const err = new Error('Please provide a valid administrator email address.');
      err.status = 400;
      throw err;
    }
    if (cleanUsername.length < 3 || cleanUsername.length > 100) {
      const err = new Error('Administrator username must be 3–100 characters.');
      err.status = 400;
      throw err;
    }
    if (rawPassword.length < 12) {
      const err = new Error('Administrator passwords must be at least 12 characters long.');
      err.status = 400;
      throw err;
    }
    if (!Array.isArray(permissions) || permissions.some(permission => !ADMIN_PERMISSIONS.includes(permission))) {
      const err = new Error('One or more administrator permissions are invalid.');
      err.status = 400;
      throw err;
    }
    const grantedPermissions = [...new Set(permissions)];
    if (!this.isPrimarySuperAdmin(createdBy) && grantedPermissions.some(permission => !this.hasPermission(createdBy, permission))) {
      const err = new Error('You cannot grant permissions that you do not have.');
      err.status = 403;
      throw err;
    }

    const users = databaseService.getCollection('users');
    const normalizedUsername = cleanUsername.toLowerCase();
    const invitations = databaseService.getCollection('adminInvitations');
    const identifierInUse = value => users.some(user =>
      user.email?.toLowerCase() === value || user.username?.toLowerCase() === value
    );
    if (
      identifierInUse(cleanEmail) ||
      identifierInUse(normalizedUsername) ||
      invitations.some(invite =>
        [cleanEmail, normalizedUsername].includes(invite.email) &&
        !invite.acceptedAt && !invite.revokedAt && Date.parse(invite.expiresAt) > Date.now()
      )
    ) {
      const err = new Error('An account already uses this email address or username.');
      err.status = 409;
      throw err;
    }

    const now = new Date().toISOString();
    const user = {
      id: databaseService.generateId('adm'),
      fullName: cleanName,
      email: cleanEmail,
      username: cleanUsername,
      passwordHash: this.hashPassword(rawPassword),
      role: 'admin',
      permissions: grantedPermissions,
      status: 'active',
      isPrimarySuperAdmin: false,
      createdBy: createdBy.id,
      parentAdminId: createdBy.id,
      createdAt: now,
      lastLoginAt: null,
      updatedAt: now
    };
    users.push(user);
    databaseService.save();
    activityService.recordActivity({
      type: 'administrator created',
      status: 'ok',
      message: `Administrator account created for ${user.email}`,
      actorId: createdBy.id,
      actorName: createdBy.fullName,
      actorRole: createdBy.role
    });
    return this.sanitizeUser(user);
  }

  removeAdministrator(userId, actor) {
    const users = databaseService.getCollection('users');
    const user = users.find(candidate => candidate.id === userId && this.isAdministrator(candidate));
    if (!user || !this.isManagedBy(user, actor)) {
      const err = new Error('Administrator not found or outside your management hierarchy.');
      err.status = 404;
      throw err;
    }
    if (user.status === 'removed') {
      const err = new Error('This administrator account has already been removed.');
      err.status = 409;
      throw err;
    }

    const previousManagerId = user.parentAdminId || user.createdBy || null;
    const now = new Date().toISOString();
    user.status = 'removed';
    user.removedAt = now;
    user.removedBy = actor.id;
    user.updatedAt = now;

    for (const subordinate of users) {
      if (subordinate.parentAdminId === user.id || (!subordinate.parentAdminId && subordinate.createdBy === user.id)) {
        subordinate.parentAdminId = previousManagerId;
      }
    }
    for (const invitation of databaseService.getCollection('adminInvitations')) {
      if ((invitation.parentAdminId || invitation.createdBy) === user.id && !invitation.acceptedAt && !invitation.revokedAt) {
        invitation.revokedAt = now;
      }
    }
    const sessions = databaseService.getCollection('sessions');
    for (let index = sessions.length - 1; index >= 0; index--) {
      if (sessions[index].userId === user.id) sessions.splice(index, 1);
    }
    databaseService.save();
    activityService.recordActivity({
      type: 'administrator removed',
      status: 'warning',
      message: `Administrator ${user.email} removed; direct reports were reassigned to the previous manager.`,
      actorId: actor.id,
      actorName: actor.fullName,
      actorRole: actor.role
    });
    return this.sanitizeUser(user);
  }

  createAdminInvitation({ email, fullName = '', role = 'admin', permissions = [], createdBy }) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanName = String(fullName || '').trim();
    if (!EMAIL_REGEX.test(cleanEmail)) {
      const err = new Error('Please provide a valid administrator email address.');
      err.status = 400;
      throw err;
    }
    if (cleanName.length > 100) {
      const err = new Error('Administrator name must be 100 characters or fewer.');
      err.status = 400;
      throw err;
    }
    if (role !== 'admin') {
      const err = new Error('New administrator accounts must use the Administrator role.');
      err.status = 400;
      throw err;
    }
    if (!Array.isArray(permissions) || permissions.some(permission => !ADMIN_PERMISSIONS.includes(permission))) {
      const err = new Error('One or more administrator permissions are invalid.');
      err.status = 400;
      throw err;
    }
    if (!this.isPrimarySuperAdmin(createdBy) && permissions.some(permission => !this.hasPermission(createdBy, permission))) {
      const err = new Error('You cannot grant permissions that you do not have.');
      err.status = 403;
      throw err;
    }

    const users = databaseService.getCollection('users');
    const invitations = databaseService.getCollection('adminInvitations');
    if (users.some(user => user.email?.toLowerCase() === cleanEmail || user.username?.toLowerCase() === cleanEmail)) {
      const err = new Error('An account already uses this email address.');
      err.status = 409;
      throw err;
    }
    if (invitations.some(invite => invite.email === cleanEmail && !invite.acceptedAt && !invite.revokedAt && Date.parse(invite.expiresAt) > Date.now())) {
      const err = new Error('An active invitation already exists for this email address.');
      err.status = 409;
      throw err;
    }

    const token = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    const invitation = {
      id: databaseService.generateId('invite'),
      email: cleanEmail,
      fullName: cleanName,
      role: 'admin',
      permissions: [...new Set(permissions)],
      tokenHash: this.hashToken(token),
      createdBy: createdBy.id,
      parentAdminId: createdBy.id,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 24 * 60 * 60 * 1000).toISOString(),
      acceptedAt: null,
      revokedAt: null
    };
    invitations.unshift(invitation);
    databaseService.save();
    activityService.recordActivity({
      type: 'administrator invited',
      status: 'ok',
      message: `Administrator invitation created for ${cleanEmail}`,
      actorId: createdBy.id,
      actorName: createdBy.fullName,
      actorRole: createdBy.role
    });
    const { tokenHash, ...safeInvitation } = invitation;
    return { invitation: safeInvitation, token };
  }

  acceptAdminInvitation({ token, fullName, password }) {
    const rawToken = String(token || '');
    const cleanName = String(fullName || '').trim();
    const rawPassword = String(password || '');
    const invitation = databaseService.getCollection('adminInvitations')
      .find(item => item.tokenHash === this.hashToken(rawToken));
    if (!invitation || invitation.acceptedAt || invitation.revokedAt || Date.parse(invitation.expiresAt) <= Date.now()) {
      const err = new Error('This administrator invitation is invalid, expired, or already used.');
      err.status = 400;
      throw err;
    }
    if (cleanName.length < 2 || cleanName.length > 100) {
      const err = new Error('Please provide your full name (2–100 characters).');
      err.status = 400;
      throw err;
    }
    if (rawPassword.length < 12) {
      const err = new Error('Administrator passwords must be at least 12 characters long.');
      err.status = 400;
      throw err;
    }
    const managerId = invitation.parentAdminId || invitation.createdBy;
    const manager = databaseService.getCollection('users').find(item => item.id === managerId && this.isAdministrator(item) && item.status === 'active');
    if (!manager) {
      const err = new Error('This administrator invitation is no longer authorized.');
      err.status = 403;
      throw err;
    }
    if (!this.isPrimarySuperAdmin(manager) && invitation.permissions.some(permission => !this.hasPermission(manager, permission))) {
      const err = new Error('This administrator invitation grants permissions no longer held by its manager.');
      err.status = 403;
      throw err;
    }
    const users = databaseService.getCollection('users');
    if (users.some(user => user.email?.toLowerCase() === invitation.email || user.username?.toLowerCase() === invitation.email)) {
      const err = new Error('An account already uses this email address.');
      err.status = 409;
      throw err;
    }
    const now = new Date().toISOString();
    const user = {
      id: databaseService.generateId('adm'),
      fullName: cleanName,
      email: invitation.email,
      username: invitation.email,
      passwordHash: this.hashPassword(rawPassword),
      role: 'admin',
      permissions: invitation.permissions,
      isPrimarySuperAdmin: false,
      status: 'active',
      createdBy: invitation.createdBy,
      parentAdminId: managerId,
      createdAt: now,
      lastLoginAt: null,
      updatedAt: now
    };
    users.push(user);
    invitation.acceptedAt = now;
    databaseService.save();
    this.recordLoginEvent({
      userId: user.id,
      role: user.role,
      emailOrUsername: user.email,
      fullName: user.fullName,
      eventType: 'admin_invitation_accepted'
    });
    activityService.recordActivity({
      type: 'administrator created',
      status: 'ok',
      message: `Administrator account created for ${user.email}`,
      actorId: user.id,
      actorName: user.fullName,
      actorRole: user.role
    });
    return this.sanitizeUser(user);
  }

  updateAdministrator(userId, { fullName, username, email, password, role, permissions, status }, actor) {
    const users = databaseService.getCollection('users');
    const user = users.find(item => item.id === userId && this.isAdministrator(item));
    if (!user || !this.isManagedBy(user, actor)) {
      const err = new Error('Administrator not found or outside your management hierarchy.');
      err.status = 404;
      throw err;
    }
    if (user.status === 'removed') {
      const err = new Error('Removed administrator accounts cannot be edited.');
      err.status = 403;
      throw err;
    }
    if (role !== undefined && role !== 'admin') {
      const err = new Error('Administrator accounts cannot be promoted to Super Admin.');
      err.status = 400;
      throw err;
    }
    if (status !== undefined && !['pending', 'active', 'suspended'].includes(status)) {
      const err = new Error('Status must be pending, active, or suspended.');
      err.status = 400;
      throw err;
    }
    if (user.status === 'pending' && status === 'active' && !this.isPrimarySuperAdmin(actor)) {
      const err = new Error('Only the Founder Admin can approve a pending administrator account.');
      err.status = 403;
      throw err;
    }
    if (status === 'pending' && (!this.isPrimarySuperAdmin(actor) || user.status !== 'pending')) {
      const err = new Error('Only the Founder Admin can retain a pending administrator account.');
      err.status = 403;
      throw err;
    }
    if (permissions !== undefined && (!Array.isArray(permissions) || permissions.some(permission => !ADMIN_PERMISSIONS.includes(permission)))) {
      const err = new Error('One or more administrator permissions are invalid.');
      err.status = 400;
      throw err;
    }
    if (permissions !== undefined && !this.isPrimarySuperAdmin(actor) && permissions.some(permission => !this.hasPermission(actor, permission))) {
      const err = new Error('You cannot grant permissions that you do not have.');
      err.status = 403;
      throw err;
    }
    const cleanName = fullName === undefined ? undefined : String(fullName || '').trim();
    const cleanUsername = username === undefined ? undefined : String(username || '').trim();
    const cleanEmail = email === undefined ? undefined : String(email || '').trim().toLowerCase();
    const rawPassword = password === undefined ? undefined : String(password || '');
    if (cleanName !== undefined && (cleanName.length < 2 || cleanName.length > 100)) {
      const err = new Error('Administrator name must be 2–100 characters.');
      err.status = 400;
      throw err;
    }
    if (cleanUsername !== undefined && (cleanUsername.length < 3 || cleanUsername.length > 100)) {
      const err = new Error('Administrator username must be 3–100 characters.');
      err.status = 400;
      throw err;
    }
    if (cleanEmail !== undefined && !EMAIL_REGEX.test(cleanEmail)) {
      const err = new Error('Please provide a valid administrator email address.');
      err.status = 400;
      throw err;
    }
    if (rawPassword !== undefined && rawPassword.length < 12) {
      const err = new Error('Administrator passwords must be at least 12 characters long.');
      err.status = 400;
      throw err;
    }
    const newIdentifiers = [cleanUsername?.toLowerCase(), cleanEmail].filter(Boolean);
    if (users.some(other => other.id !== user.id && newIdentifiers.some(identifier =>
      other.email?.toLowerCase() === identifier || other.username?.toLowerCase() === identifier
    ))) {
      const err = new Error('That email address or username is already in use.');
      err.status = 409;
      throw err;
    }
    if (newIdentifiers.length && databaseService.getCollection('adminInvitations').some(invite =>
      newIdentifiers.includes(invite.email) && !invite.acceptedAt && !invite.revokedAt && Date.parse(invite.expiresAt) > Date.now()
    )) {
      const err = new Error('That email address has an active administrator invitation.');
      err.status = 409;
      throw err;
    }

    let credentialsChanged = false;
    if (cleanName !== undefined) user.fullName = cleanName;
    if (cleanUsername !== undefined && cleanUsername !== user.username) {
      user.username = cleanUsername;
      credentialsChanged = true;
    }
    if (cleanEmail !== undefined && cleanEmail !== user.email) {
      user.email = cleanEmail;
      credentialsChanged = true;
    }
    if (rawPassword !== undefined) {
      user.passwordHash = this.hashPassword(rawPassword);
      credentialsChanged = true;
    }
    if (role !== undefined) user.role = 'admin';
    if (permissions !== undefined) {
      user.permissions = [...new Set(permissions)];
    }
    if (status !== undefined) user.status = status;
    user.updatedAt = new Date().toISOString();

    if (user.status === 'suspended' || credentialsChanged) {
      const sessions = databaseService.getCollection('sessions');
      for (let index = sessions.length - 1; index >= 0; index--) {
        if (sessions[index].userId === user.id) sessions.splice(index, 1);
      }
    }
    databaseService.save();
    activityService.recordActivity({
      type: 'administrator updated',
      status: user.status === 'active' ? 'ok' : 'warning',
      message: `Administrator ${user.email} updated (role=${user.role}, status=${user.status})`,
      actorId: actor.id,
      actorName: actor.fullName,
      actorRole: actor.role
    });
    return this.sanitizeUser(user);
  }

  revokeAdminInvitation(invitationId, actor) {
    const invitation = databaseService.getCollection('adminInvitations').find(item => item.id === invitationId);
    const managerId = invitation && (invitation.parentAdminId || invitation.createdBy);
    const manager = managerId && databaseService.getCollection('users').find(user => user.id === managerId);
    if (!invitation || invitation.acceptedAt || invitation.revokedAt || !manager || !(manager.id === actor.id || this.isManagedBy(manager, actor))) {
      const err = new Error('Active administrator invitation not found or outside your management hierarchy.');
      err.status = 404;
      throw err;
    }
    invitation.revokedAt = new Date().toISOString();
    databaseService.save();
    activityService.recordActivity({
      type: 'administrator invitation revoked',
      status: 'warning',
      message: `Administrator invitation for ${invitation.email} revoked`,
      actorId: actor.id,
      actorName: actor.fullName,
      actorRole: actor.role
    });
    return { success: true };
  }

  updatePrimaryCredentials({ currentPassword, username, password }, actor) {
    const user = databaseService.getCollection('users').find(item => item.id === actor.id && item.isPrimarySuperAdmin);
    if (!user || !this.verifyPassword(String(currentPassword || ''), user.passwordHash)) {
      const err = new Error('Current Super Admin password is incorrect.');
      err.status = 401;
      throw err;
    }
    const hasUsername = username !== undefined;
    const hasPassword = password !== undefined;
    if (!hasUsername && !hasPassword) {
      const err = new Error('Provide a new username, password, or both.');
      err.status = 400;
      throw err;
    }
    const cleanUsername = hasUsername ? String(username || '').trim() : null;
    const rawPassword = hasPassword ? String(password || '') : null;
    if (hasUsername) {
      if (cleanUsername.length < 3 || cleanUsername.length > 100) {
        const err = new Error('Username must be 3–100 characters.');
        err.status = 400;
        throw err;
      }
      if (databaseService.getCollection('users').some(other => other.id !== user.id && (other.username?.toLowerCase() === cleanUsername.toLowerCase() || other.email?.toLowerCase() === cleanUsername.toLowerCase()))) {
        const err = new Error('That username is already in use.');
        err.status = 409;
        throw err;
      }
    }
    if (hasPassword) {
      if (rawPassword.length < 12) {
        const err = new Error('New administrator passwords must be at least 12 characters long.');
        err.status = 400;
        throw err;
      }
    }
    if (hasUsername) {
      user.username = cleanUsername;
      user.email = cleanUsername.toLowerCase();
    }
    if (hasPassword) user.passwordHash = this.hashPassword(rawPassword);
    user.updatedAt = new Date().toISOString();
    databaseService.save();
    const sessions = databaseService.getCollection('sessions');
    for (let index = sessions.length - 1; index >= 0; index--) {
      if (sessions[index].userId === user.id) sessions.splice(index, 1);
    }
    databaseService.save();
    activityService.recordActivity({
      type: 'primary administrator credentials changed',
      status: 'warning',
      message: 'Primary Super Admin credentials were explicitly changed.',
      actorId: user.id,
      actorName: user.fullName,
      actorRole: user.role
    });
    return this.sanitizeUser(user);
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
    const existing = users.find(u =>
      u.email?.toLowerCase() === cleanEmail || u.username?.toLowerCase() === cleanEmail
    );
    if (existing) {
      const err = new Error('An account with this email address already exists.');
      err.status = 409;
      throw err;
    }
    const pendingInvitation = databaseService.getCollection('adminInvitations').some(invite =>
      invite.email === cleanEmail && !invite.acceptedAt && !invite.revokedAt && Date.parse(invite.expiresAt) > Date.now()
    );
    if (pendingInvitation) {
      const err = new Error('This email address is reserved for an administrator invitation.');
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

    const users = databaseService.getCollection('users');
    const admin = users.find(user => {
      if (!this.isAdministrator(user)) return false;
      const usernameMatches = this.safeEqualStrings(cleanUsername, user.username) ||
        (user.email && user.email.toLowerCase() === cleanUsername.toLowerCase());
      return usernameMatches && this.verifyPassword(rawPassword, user.passwordHash);
    });

    if (!admin) {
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

    if (admin.status === 'pending') {
      const err = new Error('Your administrator account is pending Founder Admin approval.');
      err.status = 403;
      throw err;
    }
    if (admin.status !== 'active') {
      const err = new Error('This administrator account is suspended or inactive.');
      err.status = 403;
      throw err;
    }

    admin.lastLoginAt = new Date().toISOString();
    admin.updatedAt = admin.lastLoginAt;
    databaseService.save();

    const session = this.createSession(admin, { ip, userAgent });

    this.recordLoginEvent({
      userId: admin.id,
      role: admin.role,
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
      actorRole: admin.role
    });

    return {
      token: session.token,
      expiresAt: session.expiresAt,
      user: this.sanitizeUser(admin)
    };
  }

  authenticateToken(rawToken) {
    if (!rawToken || typeof rawToken !== 'string') return null;

    const demoAuth = this.demoSessions.get(rawToken);
    if (demoAuth) {
      if (Date.parse(demoAuth.session.expiresAt) <= Date.now()) {
        this.demoSessions.delete(rawToken);
        return null;
      }
      return {
        session: demoAuth.session,
        user: this.sanitizeUser(demoAuth.user)
      };
    }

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
    if (this.demoSessions.delete(rawToken)) return;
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
        emailOrUsername: this.isAdministrator(user) ? user.username : user.email,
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
    if (this.isAdministrator(user)) {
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
