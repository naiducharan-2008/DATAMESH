const fs = require('fs');
const { createHash } = require('crypto');
const storageNodeService = require('./storage-node.service');
const activityService = require('./activity.service');

class IntegrityService {
  constructor() {
    this.lastResult = null;
    this.lastCheckedAt = null;
  }

  invalidateCache() {
    this.lastResult = null;
    this.lastCheckedAt = null;
  }

  getLastResult(totalObjects = 0) {
    if (this.lastResult) {
      return this.lastResult;
    }
    return {
      status: 'not-checked',
      totalObjects,
      checked: 0,
      passed: 0,
      failed: 0,
      unverified: totalObjects,
      detail: 'Run an integrity check to verify object replicas against their SHA-256 checksums.'
    };
  }

  async verify(force = false, actor = null) {
    storageNodeService.initialize();
    const objects = storageNodeService.listObjects();

    const result = {
      status: 'healthy',
      totalObjects: objects.length,
      checked: 0,
      passed: 0,
      failed: 0,
      unverified: 0,
      checkedAt: new Date().toISOString(),
      details: []
    };

    if (!objects.length) {
      result.status = 'empty';
      result.detail = 'No objects stored in cluster to verify.';
      this.lastResult = result;
      return result;
    }

    for (const object of objects) {
      if (storageNodeService.isObjectStorageEnabled()) {
        result.checked++;
        try {
          const { buffer } = await storageNodeService.retrieveDurableObject(object.name);
          const computedHash = createHash('sha256').update(buffer).digest('hex');
          const replicaReports = [{
            nodeId: 's3-object-storage',
            status: computedHash === object.sha256 ? 'verified' : 'corrupted',
            ...(computedHash === object.sha256
              ? { hash: computedHash }
              : { expected: object.sha256, actual: computedHash })
          }];
          let objectCorrupted = computedHash !== object.sha256;
          for (const nodeId of object.replicas || []) {
            const node = storageNodeService.getNode(nodeId);
            if (!node || node.status !== 'healthy') {
              replicaReports.push({ nodeId, status: 'node-offline' });
              continue;
            }
            const filePath = storageNodeService.getReplicaPath(nodeId, object.name);
            if (!fs.existsSync(filePath)) {
              replicaReports.push({ nodeId, status: 'missing-s3-backed' });
              continue;
            }
            const replicaBuffer = fs.readFileSync(filePath);
            const replicaHash = createHash('sha256').update(replicaBuffer).digest('hex');
            if (replicaHash === object.sha256) {
              replicaReports.push({ nodeId, status: 'verified', hash: replicaHash });
            } else {
              objectCorrupted = true;
              replicaReports.push({
                nodeId,
                status: 'corrupted',
                expected: object.sha256,
                actual: replicaHash
              });
            }
          }
          if (objectCorrupted) {
            result.failed++;
            result.details.push({
              name: object.name,
              status: 'mismatch',
              replicas: replicaReports
            });
          } else {
            result.passed++;
            result.details.push({
              name: object.name,
              status: 'verified',
              replicas: replicaReports
            });
          }
        } catch (err) {
          result.failed++;
          result.details.push({
            name: object.name,
            status: 'unavailable',
            replicas: [{ nodeId: 's3-object-storage', status: 'read-error', message: err.message }]
          });
        }
        continue;
      }

      let objectCorrupted = false;
      const replicaReports = [];

      for (const nodeId of object.replicas) {
        const node = storageNodeService.getNode(nodeId);
        if (!node || node.status !== 'healthy') {
          replicaReports.push({ nodeId, status: 'node-offline' });
          continue;
        }

        const filePath = storageNodeService.getReplicaPath(nodeId, object.name);
        if (!fs.existsSync(filePath)) {
          replicaReports.push({ nodeId, status: 'replica-missing' });
          objectCorrupted = true;
          continue;
        }

        try {
          const buf = fs.readFileSync(filePath);
          const computedHash = createHash('sha256').update(buf).digest('hex');

          if (computedHash === object.sha256) {
            replicaReports.push({ nodeId, status: 'verified', hash: computedHash });
          } else {
            objectCorrupted = true;
            replicaReports.push({
              nodeId,
              status: 'corrupted',
              expected: object.sha256,
              actual: computedHash
            });
          }
        } catch (err) {
          objectCorrupted = true;
          replicaReports.push({ nodeId, status: 'read-error', message: err.message });
        }
      }

      result.checked++;
      if (objectCorrupted) {
        result.failed++;
        result.details.push({
          name: object.name,
          status: 'mismatch',
          replicas: replicaReports
        });
      } else {
        result.passed++;
        result.details.push({
          name: object.name,
          status: 'verified',
          replicas: replicaReports
        });
      }
    }

    result.status = result.failed
      ? 'attention'
      : result.passed === result.totalObjects
        ? 'healthy'
        : 'partial';

    result.detail = result.failed
      ? `${result.failed} object(s) have corrupted or missing replicas. Click "Auto-Repair" to heal from healthy nodes.`
      : `All ${result.passed} stored object(s) verified successfully. No checksum mismatches detected.`;

    this.lastResult = result;

    activityService.recordActivity({
      type: 'integrity check',
      status: result.failed ? 'warning' : 'ok',
      message: result.detail,
      actorId: actor?.id || null,
      actorName: actor?.fullName || null,
      actorRole: actor?.role || null
    });

    return result;
  }

  async autoRepair(actor = null) {
    const repairResult = await storageNodeService.repairCluster(actor);
    await this.verify(true, actor);
    return repairResult;
  }
}

module.exports = new IntegrityService();
