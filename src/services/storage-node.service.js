const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../config');
const activityService = require('./activity.service');
const databaseService = require('./database.service');
const objectStore = require('./s3-object-store.service');
const { formatBytes } = require('../utils/formatters');

function sanitizeFileName(name) {
  const base = path.basename(String(name || 'file')).replace(/[\x00-\x1f\x7f<>:"/\\|?*]+/g, '_').trim();
  if (!base || base === '.' || base === '..') {
    return `file-${Date.now()}`;
  }
  return base.slice(0, 180);
}

class StorageNodeService {
  constructor() {
    this.replicationFactor = 3; // 3 replicas per object

    this.nodes = [
      {
        id: 'node-1',
        name: 'Node 1 (Alpha)',
        endpoint: 'localhost:9001',
        port: 9001,
        status: 'healthy',
        capacityBytes: 100 * 1024 * 1024 * 1024, // 100 GB
        usedBytes: 0,
        cpu: '0.4%',
        memory: '1.2%',
        disk: '12.4 MB / 45.8 MB',
        network: '1.8 MB / 920 KB'
      },
      {
        id: 'node-2',
        name: 'Node 2 (Beta)',
        endpoint: 'localhost:9002',
        port: 9002,
        status: 'healthy',
        capacityBytes: 100 * 1024 * 1024 * 1024,
        usedBytes: 0,
        cpu: '0.3%',
        memory: '1.1%',
        disk: '10.1 MB / 38.2 MB',
        network: '1.5 MB / 840 KB'
      },
      {
        id: 'node-3',
        name: 'Node 3 (Gamma)',
        endpoint: 'localhost:9003',
        port: 9003,
        status: 'healthy',
        capacityBytes: 100 * 1024 * 1024 * 1024,
        usedBytes: 0,
        cpu: '0.5%',
        memory: '1.4%',
        disk: '11.8 MB / 42.1 MB',
        network: '1.7 MB / 890 KB'
      },
      {
        id: 'node-4',
        name: 'Node 4 (Delta)',
        endpoint: 'localhost:9004',
        port: 9004,
        status: 'healthy',
        capacityBytes: 100 * 1024 * 1024 * 1024,
        usedBytes: 0,
        cpu: '0.2%',
        memory: '0.9%',
        disk: '8.4 MB / 29.5 MB',
        network: '1.1 MB / 710 KB'
      }
    ];

    this.objects = new Map(); // objectName -> metadata
    this.initialized = false;
    this.initializedBaseDir = null;
  }

  get baseDir() {
    return config.storage.nodesDir;
  }

  get metadataFile() {
    return config.storage.metadataFile;
  }

  getEffectiveReplicationFactor() {
    try {
      const s = databaseService.getSettings();
      if (Number.isFinite(s.replicationFactor) && s.replicationFactor >= 1 && s.replicationFactor <= 4) {
        return s.replicationFactor;
      }
    } catch {}
    return this.replicationFactor;
  }

  getReplicaPath(nodeId, objectName) {
    const safeNodeId = path.basename(String(nodeId || ''));
    const safeFile = sanitizeFileName(objectName);
    const nodeDir = path.resolve(this.baseDir, safeNodeId);
    const resolved = path.resolve(nodeDir, safeFile);
    if (!resolved.startsWith(nodeDir + path.sep) && resolved !== nodeDir) {
      throw new Error('Invalid object path');
    }
    return resolved;
  }

  ensureUniqueObjectName(originalName) {
    this.initialize();
    const safe = sanitizeFileName(originalName);
    if (!this.objects.has(safe)) {
      return safe;
    }
    const ext = path.extname(safe);
    const stem = safe.slice(0, safe.length - ext.length) || 'file';
    const suffix = crypto.randomBytes(3).toString('hex');
    return `${stem}-${suffix}${ext}`;
  }

  ensureDirectories() {
    if (!fs.existsSync(this.baseDir)) {
      fs.mkdirSync(this.baseDir, { recursive: true });
    }

    for (const node of this.nodes) {
      const nodeDir = path.join(this.baseDir, node.id);
      if (!fs.existsSync(nodeDir)) {
        fs.mkdirSync(nodeDir, { recursive: true });
      }
    }
  }

  loadMetadata() {
    this.objects.clear();
    let importedLocalMetadata = false;
    if (objectStore.isEnabled()) {
      const savedObjects = databaseService.getCollection('storageObjects');
      for (const item of savedObjects) {
        if (item && item.name) this.objects.set(item.name, item);
      }
    }

    try {
      if (fs.existsSync(this.metadataFile)) {
        const raw = fs.readFileSync(this.metadataFile, 'utf8');
        const data = JSON.parse(raw);
        if (Array.isArray(data)) {
          for (const item of data) {
            if (item && item.name) {
              // Treat legacy objects as approved so existing data keeps working
              if (!item.approvalStatus) {
                item.approvalStatus = 'approved';
              }
              if (!this.objects.has(item.name)) {
                this.objects.set(item.name, item);
                importedLocalMetadata = true;
              }
            }
          }
        }
      }
    } catch (err) {
      console.warn('[StorageNode] Could not load metadata:', err.message);
    }
    if (objectStore.isEnabled() && importedLocalMetadata) this.saveMetadata();
  }

  saveMetadata() {
    if (objectStore.isEnabled()) {
      const savedObjects = databaseService.getCollection('storageObjects');
      savedObjects.length = 0;
      for (const meta of this.objects.values()) savedObjects.push(meta);
      databaseService.save();
      return;
    }

    try {
      const dir = path.dirname(this.metadataFile);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const data = Array.from(this.objects.values());
      const tmp = `${this.metadataFile}.tmp-${process.pid}-${Date.now()}`;
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
      fs.renameSync(tmp, this.metadataFile);
    } catch (err) {
      console.error('[StorageNode] Failed to save metadata:', err.message);
    }
  }

  initialize() {
    if (this.initialized && this.initializedBaseDir === this.baseDir) return;
    this.ensureDirectories();
    this.loadMetadata();
    this.recalculateNodeUsage();
    this.initialized = true;
    this.initializedBaseDir = this.baseDir;
    console.log(`[StorageNode] Initialized ${this.nodes.length} distributed nodes in ${this.baseDir}`);
  }

  async initializeObjectStorage() {
    this.initialize();
    objectStore.validateConfiguration();
    if (!objectStore.isEnabled()) return;

    let migrated = 0;
    for (const meta of this.objects.values()) {
      const key = meta.storageKey || `objects/${sanitizeFileName(meta.name)}`;
      if (await objectStore.exists(key)) {
        if (meta.storageKey !== key) {
          meta.storageKey = key;
          migrated++;
        }
        continue;
      }

      const buffer = this.readLocalObject(meta);
      if (!buffer) {
        throw new Error(`Cannot migrate "${meta.name}" to S3: no intact local replica is available.`);
      }
      await objectStore.put(key, buffer, meta.mimeType || 'application/octet-stream');
      meta.storageKey = key;
      migrated++;
    }
    if (migrated) this.saveMetadata();
  }

  readLocalObject(meta) {
    for (const nodeId of meta.replicas || []) {
      const filePath = this.getReplicaPath(nodeId, meta.name);
      if (!fs.existsSync(filePath)) continue;
      const buffer = fs.readFileSync(filePath);
      if (!meta.sha256 || crypto.createHash('sha256').update(buffer).digest('hex') === meta.sha256) {
        return buffer;
      }
    }
    return null;
  }

  isObjectStorageEnabled() {
    return objectStore.isEnabled();
  }

  recalculateNodeUsage() {
    for (const node of this.nodes) {
      const nodeDir = path.join(this.baseDir, node.id);
      let totalSize = 0;
      if (fs.existsSync(nodeDir)) {
        const files = fs.readdirSync(nodeDir);
        for (const file of files) {
          if (file === '.gitkeep') continue;
          try {
            const stat = fs.statSync(path.join(nodeDir, file));
            if (stat.isFile()) totalSize += stat.size;
          } catch {}
        }
      }
      node.usedBytes = totalSize;
      node.availableBytes = Math.max(0, node.capacityBytes - totalSize);
      node.usedCapacity = formatBytes(node.usedBytes);
      node.capacity = formatBytes(node.capacityBytes);
      node.availableCapacity = formatBytes(node.availableBytes);
      node.usagePercent = `${((node.usedBytes / node.capacityBytes) * 100).toFixed(1)}%`;
    }
  }

  getHealthyNodes() {
    return this.nodes.filter(n => n.status === 'healthy');
  }

  getNode(nodeId) {
    return this.nodes.find(n => n.id === nodeId || n.name === nodeId || n.endpoint === nodeId);
  }

  getAllNodes() {
    this.initialize();
    this.recalculateNodeUsage();
    return this.nodes.map(node => {
      let replicaCount = 0;
      for (const obj of this.objects.values()) {
        if (obj.replicas && obj.replicas.includes(node.id)) {
          replicaCount++;
        }
      }
      return {
        ...node,
        replicaCount
      };
    });
  }

  toggleNode(nodeId, explicitStatus = null, actor = null) {
    this.initialize();
    const node = this.getNode(nodeId);
    if (!node) {
      const err = new Error(`Node not found: ${nodeId}`);
      err.status = 404;
      throw err;
    }

    const previousStatus = node.status;
    if (explicitStatus) {
      node.status = explicitStatus;
    } else {
      node.status = node.status === 'healthy' ? 'offline' : 'healthy';
    }

    const isRestored = node.status === 'healthy' && previousStatus === 'offline';

    activityService.recordRecovery({
      type: isRestored ? 'node restored' : 'node offline',
      status: isRestored ? 'ok' : 'warning',
      message: isRestored
        ? `${node.name} (${node.endpoint}) is back online and operational`
        : `${node.name} (${node.endpoint}) went offline (fault simulated)`,
      actorId: actor?.id || null,
      actorName: actor?.fullName || null,
      actorRole: actor?.role || null
    });

    return node;
  }

  async storeObject(objectName, buffer, extraMeta = {}) {
    this.initialize();
    const healthyNodes = this.getHealthyNodes();

    if (healthyNodes.length === 0) {
      throw new Error('Storage unavailable: no healthy storage nodes in cluster');
    }

    const safeName = sanitizeFileName(objectName);
    const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
    const md5 = crypto.createHash('md5').update(buffer).digest('hex');
    const requiredReplicas = this.getEffectiveReplicationFactor();

    // Pick nodes with least used space among healthy nodes
    const sorted = [...healthyNodes].sort((a, b) => a.usedBytes - b.usedBytes);
    const targetCount = Math.min(requiredReplicas, sorted.length);
    const targetNodes = sorted.slice(0, targetCount);

    const replicas = [];
    const storageKey = `objects/${safeName}`;
    if (objectStore.isEnabled()) {
      await objectStore.put(storageKey, buffer, extraMeta.mimeType || 'application/octet-stream');
    }

    for (const node of targetNodes) {
      const filePath = this.getReplicaPath(node.id, safeName);
      fs.writeFileSync(filePath, buffer);
      replicas.push(node.id);
    }

    const meta = {
      name: safeName,
      originalName: extraMeta.originalName || safeName,
      mimeType: extraMeta.mimeType || 'application/octet-stream',
      size: formatBytes(buffer.length),
      sizeBytes: buffer.length,
      sha256,
      md5,
      etag: md5,
      replicas,
      requiredReplicas,
      lastModified: new Date().toISOString(),
      status: 'available',
      approvalStatus: extraMeta.approvalStatus || 'approved',
      ...(objectStore.isEnabled() ? { storageKey } : {}),
      uploaderId: extraMeta.uploaderId || null,
      uploaderName: extraMeta.uploaderName || 'Administrator',
      uploaderEmail: extraMeta.uploaderEmail || null,
      requestId: extraMeta.requestId || null,
      approvedAt: extraMeta.approvedAt || new Date().toISOString(),
      approvedBy: extraMeta.approvedBy || null
    };

    this.objects.set(safeName, meta);
    this.saveMetadata();
    this.recalculateNodeUsage();

    activityService.recordActivity({
      type: 'object uploaded',
      status: 'ok',
      message: `${safeName} stored across ${replicas.length} nodes (${replicas.join(', ')})`,
      actorId: extraMeta.approvedBy || extraMeta.uploaderId || null,
      actorName: extraMeta.uploaderName || 'Administrator',
      actorRole: extraMeta.actorRole || null
    });

    return meta;
  }

  getObjectMeta(objectName) {
    this.initialize();
    return this.objects.get(objectName) || null;
  }

  async retrieveObject(objectName) {
    this.initialize();
    const meta = this.objects.get(objectName);
    if (!meta) {
      throw new Error(`Object not found: ${objectName}`);
    }

    for (const nodeId of meta.replicas || []) {
      const node = this.getNode(nodeId);
      if (node && node.status === 'healthy') {
        const filePath = this.getReplicaPath(nodeId, objectName);
        if (fs.existsSync(filePath)) {
          const buffer = fs.readFileSync(filePath);
          if (objectStore.isEnabled() && meta.sha256 && crypto.createHash('sha256').update(buffer).digest('hex') !== meta.sha256) {
            continue;
          }
          return { buffer, metadata: meta, servedBy: node.id };
        }
      }
    }

    if (objectStore.isEnabled() && meta.storageKey) {
      const buffer = await objectStore.get(meta.storageKey);
      return { buffer, metadata: meta, servedBy: 's3-object-storage' };
    }

    throw new Error(`Object unavailable: All nodes holding replicas for "${objectName}" are offline`);
  }

  async retrieveDurableObject(objectName) {
    this.initialize();
    const meta = this.objects.get(objectName);
    if (!meta) {
      throw new Error(`Object not found: ${objectName}`);
    }
    if (!objectStore.isEnabled() || !meta.storageKey) {
      return this.retrieveObject(objectName);
    }
    const buffer = await objectStore.get(meta.storageKey);
    return { buffer, metadata: meta, servedBy: 's3-object-storage' };
  }

  async deleteObject(objectName, actor = null) {
    this.initialize();
    const meta = this.objects.get(objectName);
    if (!meta) {
      const err = new Error(`Object not found: ${objectName}`);
      err.status = 404;
      throw err;
    }

    if (objectStore.isEnabled() && meta.storageKey) {
      await objectStore.delete(meta.storageKey);
    }

    for (const nodeId of meta.replicas || []) {
      const filePath = this.getReplicaPath(nodeId, objectName);
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    }

    this.objects.delete(objectName);
    this.saveMetadata();
    this.recalculateNodeUsage();

    activityService.recordActivity({
      type: 'object deleted',
      status: 'ok',
      message: `${objectName} removed from cluster`,
      actorId: actor?.id || null,
      actorName: actor?.fullName || null,
      actorRole: actor?.role || null
    });

    return { success: true, name: objectName };
  }

  listObjects({ approvedOnly = false } = {}) {
    this.initialize();
    const items = [];
    for (const meta of this.objects.values()) {
      const approvalStatus = meta.approvalStatus || 'approved';
      if (approvedOnly && approvalStatus !== 'approved') continue;

      const onlineReplicas = (meta.replicas || []).filter(nodeId => {
        const node = this.getNode(nodeId);
        return node && node.status === 'healthy';
      });

      let status = 'available';
      if (onlineReplicas.length === 0) {
        status = 'offline';
      } else if (onlineReplicas.length < (meta.requiredReplicas || this.replicationFactor)) {
        status = 'degraded';
      }

      items.push({
        ...meta,
        approvalStatus,
        onlineReplicasCount: onlineReplicas.length,
        status
      });
    }

    return items.sort((a, b) => Date.parse(b.lastModified) - Date.parse(a.lastModified));
  }

  async corruptReplica(objectName, targetNodeId = null, actor = null) {
    this.initialize();
    const meta = this.objects.get(objectName);
    if (!meta) {
      const err = new Error(`Object not found: ${objectName}`);
      err.status = 404;
      throw err;
    }

    const nodeId = targetNodeId || meta.replicas[0];
    const filePath = this.getReplicaPath(nodeId, objectName);

    if (!fs.existsSync(filePath)) {
      if (!objectStore.isEnabled() || !meta.storageKey) {
        throw new Error(`Replica does not exist on node ${nodeId}`);
      }
      const { buffer } = await this.retrieveDurableObject(objectName);
      fs.writeFileSync(filePath, buffer);
    }

    const content = fs.readFileSync(filePath);
    const corrupted = Buffer.from(content);
    if (corrupted.length > 0) {
      corrupted[0] = (corrupted[0] + 1) % 256;
    }
    fs.writeFileSync(filePath, corrupted);

    activityService.recordActivity({
      type: 'corruption test',
      status: 'warning',
      message: `Injected test corruption into "${objectName}" on ${nodeId}`,
      actorId: actor?.id || null,
      actorName: actor?.fullName || null,
      actorRole: actor?.role || null
    });

    return {
      success: true,
      message: `Replica on ${nodeId} has been corrupted for testing`,
      object: objectName,
      node: nodeId
    };
  }

  async repairCluster(actor = null) {
    this.initialize();
    const healthyNodes = this.getHealthyNodes();
    const requiredReplicas = this.getEffectiveReplicationFactor();
    let repairedReplicas = 0;
    let healedObjects = 0;

    for (const meta of this.objects.values()) {
      let objectNeedsRepair = false;

      let validBuffer = null;
      for (const nodeId of meta.replicas) {
        const node = this.getNode(nodeId);
        if (node && node.status === 'healthy') {
          const filePath = this.getReplicaPath(nodeId, meta.name);
          if (fs.existsSync(filePath)) {
            const buf = fs.readFileSync(filePath);
            const currentHash = crypto.createHash('sha256').update(buf).digest('hex');
            if (currentHash === meta.sha256) {
              validBuffer = buf;
              break;
            }
          }
        }
      }

      if (!validBuffer && objectStore.isEnabled() && meta.storageKey) {
        const durableBuffer = await objectStore.get(meta.storageKey);
        const durableHash = crypto.createHash('sha256').update(durableBuffer).digest('hex');
        if (!meta.sha256 || durableHash === meta.sha256) validBuffer = durableBuffer;
      }

      if (!validBuffer) continue;

      for (const nodeId of meta.replicas) {
        const node = this.getNode(nodeId);
        if (node && node.status === 'healthy') {
          const filePath = this.getReplicaPath(nodeId, meta.name);
          if (fs.existsSync(filePath)) {
            const buf = fs.readFileSync(filePath);
            const currentHash = crypto.createHash('sha256').update(buf).digest('hex');
            if (currentHash !== meta.sha256) {
              fs.writeFileSync(filePath, validBuffer);
              repairedReplicas++;
              objectNeedsRepair = true;
            }
          } else {
            fs.writeFileSync(filePath, validBuffer);
            repairedReplicas++;
            objectNeedsRepair = true;
          }
        }
      }

      const nodesWithReplica = new Set(meta.replicas);
      const nodesNeedingReplica = healthyNodes.filter(n => !nodesWithReplica.has(n.id));
      const targetReplicas = meta.requiredReplicas || requiredReplicas;

      while (meta.replicas.length < targetReplicas && nodesNeedingReplica.length > 0) {
        const targetNode = nodesNeedingReplica.shift();
        const filePath = this.getReplicaPath(targetNode.id, meta.name);
        fs.writeFileSync(filePath, validBuffer);
        meta.replicas.push(targetNode.id);
        repairedReplicas++;
        objectNeedsRepair = true;
      }

      if (objectNeedsRepair) {
        healedObjects++;
      }
    }

    this.saveMetadata();
    this.recalculateNodeUsage();

    const message = repairedReplicas > 0
      ? `Healed ${repairedReplicas} replica(s) across ${healedObjects} object(s)`
      : 'Cluster is healthy — no repairs needed';

    activityService.recordActivity({
      type: 'cluster repair',
      status: repairedReplicas > 0 ? 'ok' : 'info',
      message: repairedReplicas > 0
        ? `Auto-healed ${repairedReplicas} replicas across ${healedObjects} objects`
        : 'All replicas verified healthy — no repairs needed',
      actorId: actor?.id || null,
      actorName: actor?.fullName || null,
      actorRole: actor?.role || null
    });

    return {
      success: true,
      repairedReplicas,
      healedObjects,
      message,
      summary: message
    };
  }
}

module.exports = new StorageNodeService();
module.exports.sanitizeFileName = sanitizeFileName;
