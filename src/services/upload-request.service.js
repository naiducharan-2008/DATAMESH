const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../config');
const databaseService = require('./database.service');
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

  isPreviewable(mimeType, fileName = '') {
    const mt = String(mimeType || '').toLowerCase();
    if (PREVIEWABLE_PREFIXES.some(p => mt.startsWith(p))) return true;
    if (PREVIEWABLE_TYPES.has(mt)) return true;
    const ext = path.extname(String(fileName)).toLowerCase();
    return ['.txt', '.md', '.csv', '.json', '.js', '.css', '.html', '.xml', '.log', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.pdf'].includes(ext);
  }

  async createUserUpload({ file, user }) {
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
    const privatePath = this.getPrivateFilePath(requestId);
    fs.writeFileSync(privatePath, file.buffer);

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

    const privatePath = this.getPrivateFilePath(request.id);
    if (!fs.existsSync(privatePath)) {
      const err = new Error('Private uploaded file not found on server.');
      err.status = 404;
      throw err;
    }

    const buffer = fs.readFileSync(privatePath);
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

    // Remove temporary private copy now that it is safely replicated across storage nodes
    try {
      fs.unlinkSync(privatePath);
    } catch {}

    request.status = 'approved';
    request.fileName = meta.name;
    request.publishedObjectName = meta.name;
    request.replicas = meta.replicas;
    request.reviewedAt = now;
    request.reviewedBy = admin.id;
    request.reviewedByName = admin.fullName;
    request.declineReason = null;
    databaseService.save();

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

  readRequestFile(requestId) {
    const request = this.getRequestById(requestId);
    if (!request) {
      const err = new Error('Upload request not found.');
      err.status = 404;
      throw err;
    }

    if (request.status === 'approved' && request.publishedObjectName) {
      const { buffer, metadata } = storageNodeService.retrieveObject(request.publishedObjectName);
      return { request, buffer, mimeType: metadata.mimeType || request.mimeType || 'application/octet-stream' };
    }

    const privatePath = this.getPrivateFilePath(request.id);
    if (!fs.existsSync(privatePath)) {
      const err = new Error('File content is no longer available on disk.');
      err.status = 404;
      throw err;
    }

    const buffer = fs.readFileSync(privatePath);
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
