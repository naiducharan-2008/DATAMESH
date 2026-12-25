const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../config');
const databaseService = require('./database.service');
const objectStore = require('./s3-object-store.service');
const storageNodeService = require('./storage-node.service');
const { sanitizeFileName } = require('./storage-node.service');
const notificationService = require('./notification.service');
const activityService = require('./activity.service');
const integrityService = require('./integrity.service');
const { formatBytes } = require('../utils/formatters');

const PREVIEWABLE_PREFIXES = ['image/', 'text/'];
const PREVIEWABLE_TYPES = new Set([
  'application/json',
  'application/xml',
  'application/pdf',
  'application/javascript'
]);

class UploadRequestService {
  requireDurableStorage() {
    if (config.server.nodeEnv === 'production' && !objectStore.isEnabled()) {
      const err = new Error('Persistent file storage is not configured. Configure the S3-compatible storage environment variables before uploading in production.');
      err.status = 503;
      throw err;
    }
  }

  ensurePrivateDir() {
    const dir = config.storage.privateUploadsDir;
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    return dir;
  }

  getPrivateFilePath(requestId) {
    const dir = this.ensurePrivateDir();
    const safeId = path.basename(String(requestId || ''));
    const resolved = path.resolve(dir, safeId);
    if (!resolved.startsWith(dir + path.sep)) {
      throw new Error('Invalid private file path');
    }
    return resolved;
  }

  getPrivateObjectKey(requestId) {
    const safeId = String(requestId || '').replace(/[^A-Za-z0-9_-]/g, '');
    if (!safeId || safeId !== String(requestId)) {
      throw new Error('Invalid private upload identifier.');
    }
    return `private-uploads/${safeId}`;
  }

  async initializeObjectStorage() {
    objectStore.validateConfiguration();
    if (!objectStore.isEnabled()) return;

    for (const request of databaseService.getCollection('uploadRequests')) {
      if (request.status === 'approved') continue;
      const key = this.getPrivateObjectKey(request.id);
      if (await objectStore.exists(key)) continue;

      const privatePath = this.getPrivateFilePath(request.id);
      if (!fs.existsSync(privatePath)) {
        throw new Error(`Cannot migrate pending upload "${request.id}" to S3: its local file is missing.`);
      }
      const buffer = fs.readFileSync(privatePath);
      if (request.sha256 && crypto.createHash('sha256').update(buffer).digest('hex') !== request.sha256) {
        throw new Error(`Cannot migrate pending upload "${request.id}" to S3: its checksum does not match.`);
      }
      await objectStore.put(key, buffer, request.mimeType || 'application/octet-stream');
    }
  }

  async storePrivateFile(requestId, buffer, mimeType) {
    if (objectStore.isEnabled()) {
      await objectStore.put(this.getPrivateObjectKey(requestId), buffer, mimeType);
      return;
    }
    fs.writeFileSync(this.getPrivateFilePath(requestId), buffer);
  }

  async readPrivateFile(requestId) {
    const privatePath = this.getPrivateFilePath(requestId);
    if (objectStore.isEnabled()) {
      const key = this.getPrivateObjectKey(requestId);
      if (await objectStore.exists(key)) return objectStore.get(key);
    }
    if (!fs.existsSync(privatePath)) {
      const err = new Error('Private uploaded file content is unavailable.');
      err.status = 404;
      throw err;
    }
    return fs.readFileSync(privatePath);
  }

  async deletePrivateFile(requestId) {
    if (objectStore.isEnabled()) {
      await objectStore.delete(this.getPrivateObjectKey(requestId));
    }
    const privatePath = this.getPrivateFilePath(requestId);
    if (fs.existsSync(privatePath)) fs.unlinkSync(privatePath);
  }

  isPreviewable(mimeType, fileName = '') {
    const mt = String(mimeType || '').toLowerCase();
    if (PREVIEWABLE_PREFIXES.some(p => mt.startsWith(p))) return true;
    if (PREVIEWABLE_TYPES.has(mt)) return true;
    const ext = path.extname(String(fileName)).toLowerCase();
    return ['.txt', '.md', '.csv', '.json', '.js', '.css', '.html', '.xml', '.log', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.pdf'].includes(ext);
  }

  async createUserUpload({ file, user }) {
    this.requireDurableStorage();
    const settings = databaseService.getSettings();
    const maxBytes = (settings.maxUploadMb || 100) * 1024 * 1024;
    if (file.buffer.length > maxBytes) {
      const err = new Error(`File exceeds maximum allowed upload size of ${settings.maxUploadMb} MB.`);
      err.status = 413;
      throw err;
    }

    const requestId = databaseService.generateId('req');
    const safeOriginalName = sanitizeFileName(file.originalname);
    const mimeType = file.mimetype || 'application/octet-stream';
    const sha256 = crypto.createHash('sha256').update(file.buffer).digest('hex');
    const md5 = crypto.createHash('md5').update(file.buffer).digest('hex');
    const now = new Date().toISOString();

    // Store privately — never in shared storage nodes until approved!
    await this.storePrivateFile(requestId, file.buffer, mimeType);

    const request = {
      id: requestId,
      originalName: safeOriginalName,
      fileName: safeOriginalName,
      mimeType,
      sizeBytes: file.buffer.length,
      size: formatBytes(file.buffer.length),
      sha256,
      md5,
      uploaderId: user.id,
      uploaderName: user.fullName,
      uploaderEmail: user.email,
      uploadedAt: now,
      status: 'pending',
      reviewedAt: null,
      reviewedBy: null,
      reviewedByName: null,
      declineReason: null,
      publishedObjectName: null,
      replicas: [],
      isPreviewable: this.isPreviewable(mimeType, safeOriginalName)
    };

    const list = databaseService.getCollection('uploadRequests');
    list.unshift(request);
    databaseService.save();

    activityService.recordActivity({
      type: 'upload requested',
      status: 'info',
      message: `${user.fullName} (${user.email}) uploaded "${safeOriginalName}" (${request.size}) — Pending Approval`,
      actorId: user.id,
      actorName: user.fullName,
      actorRole: user.role
    });

    notificationService.create({
      recipientRole: 'admin',
      type: 'file_uploaded',
      title: 'New File Upload Request',
      message: `${user.fullName} uploaded "${safeOriginalName}" (${request.size}) awaiting approval.`,
      relatedRequestId: request.id,
      relatedUserId: user.id
    });

    return request;
  }

  async createAdminDirectUpload({ file, admin }) {
    this.requireDurableStorage();
    const requestId = databaseService.generateId('req');
    const safeOriginalName = sanitizeFileName(file.originalname);
    const uniqueObjectName = storageNodeService.ensureUniqueObjectName(safeOriginalName);
    const mimeType = file.mimetype || 'application/octet-stream';
    const now = new Date().toISOString();

    const meta = await storageNodeService.storeObject(uniqueObjectName, file.buffer, {
      originalName: safeOriginalName,
      mimeType,
      uploaderId: admin.id,
      uploaderName: admin.fullName,
      uploaderEmail: admin.username,
      requestId,
      approvalStatus: 'approved',
      approvedAt: now,
      approvedBy: admin.id,
      actorRole: 'admin'
    });

    integrityService.invalidateCache();

    const request = {
      id: requestId,
      originalName: safeOriginalName,
      fileName: uniqueObjectName,
      mimeType,
      sizeBytes: file.buffer.length,
      size: formatBytes(file.buffer.length),
      sha256: meta.sha256,
      md5: meta.md5,
      uploaderId: admin.id,
      uploaderName: admin.fullName,
      uploaderEmail: admin.username,
      uploadedAt: now,
      status: 'approved',
      reviewedAt: now,
      reviewedBy: admin.id,
      reviewedByName: admin.fullName,
      declineReason: null,
      publishedObjectName: meta.name,
      replicas: meta.replicas,
      isPreviewable: this.isPreviewable(mimeType, safeOriginalName)
    };

    const list = databaseService.getCollection('uploadRequests');
    list.unshift(request);
    databaseService.save();

    return { request, object: meta };
  }

  getRequests({ status = 'all', search = '', uploaderId = null } = {}) {
    const list = databaseService.getCollection('uploadRequests');
    const q = String(search || '').trim().toLowerCase();

    return list
      .filter(r => status === 'all' || r.status === status)
      .filter(r => !uploaderId || r.uploaderId === uploaderId)
      .filter(r => {
        if (!q) return true;
        return (
          (r.id || '').toLowerCase().includes(q) ||
          (r.originalName || '').toLowerCase().includes(q) ||
          (r.fileName || '').toLowerCase().includes(q) ||
          (r.uploaderName || '').toLowerCase().includes(q) ||
          (r.uploaderEmail || '').toLowerCase().includes(q) ||
          (r.mimeType || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => Date.parse(b.uploadedAt) - Date.parse(a.uploadedAt));
  }

  getRequestById(requestId) {
    const list = databaseService.getCollection('uploadRequests');
    return list.find(r => r.id === requestId) || null;
  }

  getRequestStats(uploaderId = null) {
    const list = databaseService.getCollection('uploadRequests')
      .filter(r => !uploaderId || r.uploaderId === uploaderId);
    return {
      total: list.length,
      pending: list.filter(r => r.status === 'pending').length,
      approved: list.filter(r => r.status === 'approved').length,
      declined: list.filter(r => r.status === 'declined').length
    };
  }

  async approveRequest(requestId, admin) {
    const request = this.getRequestById(requestId);
    if (!request) {
      const err = new Error('Upload request not found.');
      err.status = 404;
      throw err;
    }
    if (request.status === 'approved') {
      const err = new Error('This upload request has already been approved.');
      err.status = 409;
      throw err;
    }

    const buffer = await this.readPrivateFile(request.id);
    const actualSha = crypto.createHash('sha256').update(buffer).digest('hex');
    if (request.sha256 && actualSha !== request.sha256) {
      const err = new Error('Integrity check failed: private file checksum does not match original upload.');
      err.status = 500;
      throw err;
    }

    const uniqueObjectName = storageNodeService.ensureUniqueObjectName(request.originalName);
    const now = new Date().toISOString();

    const meta = await storageNodeService.storeObject(uniqueObjectName, buffer, {
      originalName: request.originalName,
      mimeType: request.mimeType,
      uploaderId: request.uploaderId,
      uploaderName: request.uploaderName,
      uploaderEmail: request.uploaderEmail,
      requestId: request.id,
      approvalStatus: 'approved',
      approvedAt: now,
      approvedBy: admin.id,
      actorRole: 'admin'
    });

    integrityService.invalidateCache();

    request.status = 'approved';
    request.fileName = meta.name;
    request.publishedObjectName = meta.name;
    request.replicas = meta.replicas;
    request.reviewedAt = now;
    request.reviewedBy = admin.id;
    request.reviewedByName = admin.fullName;
    request.declineReason = null;
    databaseService.save();
    await databaseService.flush();
    try {
      await this.deletePrivateFile(request.id);
    } catch (err) {
      console.error(`[Uploads] Approved request ${request.id} retained its private S3/local copy:`, err.message);
    }

    activityService.recordActivity({
      type: 'upload approved',
      status: 'ok',
      message: `Approved "${request.originalName}" uploaded by ${request.uploaderName} — published as "${meta.name}"`,
      actorId: admin.id,
      actorName: admin.fullName,
      actorRole: 'admin'
    });

    notificationService.create({
      recipientUserId: request.uploaderId,
      type: 'file_approved',
      title: 'Upload Approved',
      message: `Your file "${request.originalName}" has been approved and is now published in Shared Files.`,
      relatedRequestId: request.id
    });

    return { request, object: meta };
  }

  declineRequest(requestId, admin, reason = '') {
    const request = this.getRequestById(requestId);
    if (!request) {
      const err = new Error('Upload request not found.');
      err.status = 404;
      throw err;
    }
    if (request.status === 'approved') {
      const err = new Error('Cannot decline an already approved file. Delete the published object instead.');
      err.status = 409;
      throw err;
    }

    const cleanReason = String(reason || '').trim().slice(0, 500);
    const now = new Date().toISOString();

    request.status = 'declined';
    request.declineReason = cleanReason || 'Declined by administrator.';
    request.reviewedAt = now;
    request.reviewedBy = admin.id;
    request.reviewedByName = admin.fullName;
    databaseService.save();

    activityService.recordActivity({
      type: 'upload declined',
      status: 'warning',
      message: `Declined "${request.originalName}" uploaded by ${request.uploaderName}${cleanReason ? ` (Reason: ${cleanReason})` : ''}`,
      actorId: admin.id,
      actorName: admin.fullName,
      actorRole: 'admin'
    });

    notificationService.create({
      recipientUserId: request.uploaderId,
      type: 'file_declined',
      title: 'Upload Declined',
      message: `Your file "${request.originalName}" was declined.${cleanReason ? ` Reason: ${cleanReason}` : ''}`,
      relatedRequestId: request.id
    });

    return request;
  }

  async readRequestFile(requestId) {
    const request = this.getRequestById(requestId);
    if (!request) {
      const err = new Error('Upload request not found.');
      err.status = 404;
      throw err;
    }

    if (request.status === 'approved' && request.publishedObjectName) {
      const { buffer, metadata } = await storageNodeService.retrieveObject(request.publishedObjectName);
      return { request, buffer, mimeType: metadata.mimeType || request.mimeType || 'application/octet-stream' };
    }

    const buffer = await this.readPrivateFile(request.id);
    return { request, buffer, mimeType: request.mimeType || 'application/octet-stream' };
  }

  removePublishedLink(objectName) {
    const list = databaseService.getCollection('uploadRequests');
    let changed = false;
    for (const req of list) {
      if (req.publishedObjectName === objectName) {
        req.publishedObjectName = null;
        req.deletedAt = new Date().toISOString();
        changed = true;
      }
    }
    if (changed) databaseService.save();
  }
}

module.exports = new UploadRequestService();
