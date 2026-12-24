const express = require('express');
const router = express.Router();
const multer = require('multer');
const storageNodeService = require('../services/storage-node.service');
const uploadRequestService = require('../services/upload-request.service');
const integrityService = require('../services/integrity.service');
const authService = require('../services/auth.service');
const websocketService = require('../services/websocket.service');
const dashboardService = require('../services/dashboard.service');
const { requireAuth, requirePermission } = require('../middleware/auth');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 100 * 1024 * 1024 // 100MB hard cap
  }
});

function notifyDashboard() {
  dashboardService.getDashboard().then(data => {
    websocketService.broadcast('dashboard.updated', data);
  }).catch(() => {});
}

router.post('/upload', requireAuth, upload.single('file'), async (req, res, next) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No file uploaded' });
    }

    // Administrator uploads go directly to cluster as approved
    if (authService.isAdministrator(req.user)) {
      if (!authService.hasPermission(req.user, 'manage_uploads')) {
        return res.status(403).json({ error: 'Forbidden: manage uploads permission required.' });
      }
      const { request, object } = await uploadRequestService.createAdminDirectUpload({
        file: req.file,
        admin: req.user
      });

      notifyDashboard();

      return res.json({
        success: true,
        status: 'approved',
        message: `"${object.name}" uploaded and replicated across ${object.replicas.length} nodes.`,
        name: object.name,
        sha256: object.sha256,
        replicas: object.replicas,
        request
      });
    }

    // Regular user uploads are stored privately and await administrator approval
    const request = await uploadRequestService.createUserUpload({
      file: req.file,
      user: req.user
    });

    dashboardService.getDashboard().then(data => {
      websocketService.broadcastToRole('admin', 'dashboard.updated', data);
    }).catch(() => {});

    return res.status(202).json({
      success: true,
      status: 'pending',
      message: `"${request.originalName}" uploaded privately and submitted for administrator approval.`,
      request
    });
  } catch (err) {
    next(err);
  }
});

router.get('/', requireAuth, (req, res) => {
  const isAdmin = authService.isAdministrator(req.user) &&
    (authService.hasPermission(req.user, 'manage_uploads') || authService.hasPermission(req.user, 'manage_storage'));
  const objects = storageNodeService.listObjects({ approvedOnly: !isAdmin });
  if (!isAdmin) {
    return res.json(objects.map(f => ({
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
    })));
  }
  return res.json(objects);
});

router.get('/:name/download', requireAuth, async (req, res) => {
  try {
    const objectName = req.params.name;
    const meta = storageNodeService.getObjectMeta(objectName);
    if (!meta) {
      return res.status(404).json({ error: `Object not found: ${objectName}` });
    }

    const approvalStatus = meta.approvalStatus || 'approved';
    const canReadPrivate = authService.isAdministrator(req.user) &&
      (authService.hasPermission(req.user, 'manage_uploads') || authService.hasPermission(req.user, 'manage_storage'));
    if (!canReadPrivate && approvalStatus !== 'approved') {
      return res.status(403).json({ error: 'Forbidden: this file is not approved for download.' });
    }

    const { buffer, metadata, servedBy } = await storageNodeService.retrieveObject(objectName);

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', metadata.mimeType || 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(metadata.originalName || objectName)}"`);
    res.setHeader('Content-Length', buffer.length);
    res.setHeader('X-Served-By-Node', servedBy);

    return res.send(buffer);
  } catch (err) {
    const status = err.status || (err.$metadata?.httpStatusCode >= 500 || err.message.includes('unavailable') ? 503 : 404);
    return res.status(status).json({
      error: status === 503 ? 'File storage is temporarily unavailable.' : err.message
    });
  }
});

router.delete('/:name', requirePermission('manage_storage'), async (req, res, next) => {
  try {
    const objectName = req.params.name;
    const result = await storageNodeService.deleteObject(objectName, req.user);
    uploadRequestService.removePublishedLink(objectName);
    integrityService.invalidateCache();

    notifyDashboard();

    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.post('/:name/corrupt', requirePermission('manage_storage'), async (req, res, next) => {
  try {
    const objectName = req.params.name;
    const nodeId = req.body?.nodeId;
    const result = await storageNodeService.corruptReplica(objectName, nodeId, req.user);
    integrityService.invalidateCache();

    notifyDashboard();

    res.json(result);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
