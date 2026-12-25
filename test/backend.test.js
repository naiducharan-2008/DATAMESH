const { test, describe, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

// Isolate test storage and use test-only admin credentials (never real secrets!)
const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'datamesh-test-data-'));
process.env.DATA_DIR = tempDataDir;
process.env.DATABASE_URL = '';
process.env.S3_ENDPOINT = '';
process.env.S3_BUCKET = '';
process.env.S3_ACCESS_KEY_ID = '';
process.env.S3_SECRET_ACCESS_KEY = '';
process.env.CORS_ORIGINS = 'https://naiducharan-2008.github.io';
process.env.ADMIN_USERNAME = 'TEST_ADMIN_USER';
process.env.ADMIN_PASSWORD = 'TestAdminPassword#999';
process.env.ADMIN_PORTAL_PASSWORD = 'TestPortalPassword#999';

const config = require('../src/config');
const databaseService = require('../src/services/database.service');
const authService = require('../src/services/auth.service');
const objectStore = require('../src/services/s3-object-store.service');
const storageNodeService = require('../src/services/storage-node.service');
const uploadRequestService = require('../src/services/upload-request.service');
const integrityService = require('../src/services/integrity.service');
const app = require('../src/app');
const { S3Client } = require('@aws-sdk/client-s3');

function buildMultipartBody(fieldName, filename, contentType, contentBuffer) {
  const boundary = `----DataMeshTestBoundary${Date.now()}`;
  const header = Buffer.from(
    `--${boundary}\r\n` +
    `Content-Disposition: form-data; name="${fieldName}"; filename="${filename}"\r\n` +
    `Content-Type: ${contentType}\r\n\r\n`
  );
  const footer = Buffer.from(`\r\n--${boundary}--\r\n`);
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    body: Buffer.concat([header, contentBuffer, footer])
  };
}

describe('DATA MESH Full-Stack Auth, RBAC, Approval & Distributed Storage Tests', () => {
  let server;
  const isWindows = process.platform === 'win32';
  const pipePath = isWindows
    ? `\\\\.\\pipe\\data-mesh-test-${Date.now()}`
    : path.join(os.tmpdir(), `data-mesh-test-${Date.now()}.sock`);

  let adminToken = null;
  let secondaryAdminToken = null;
  let secondaryAdminId = null;
  let aliceToken = null;
  let aliceId = null;
  let bobToken = null;
  let bobId = null;
  let pendingReqId = null;
  let pendingUploadBuffer = null;
  let declinedReqId = null;

  function makeRequest(options, body = null) {
    return new Promise((resolve, reject) => {
      const req = http.request(
        { socketPath: pipePath, ...options },
        res => {
          const chunks = [];
          res.on('data', chunk => chunks.push(chunk));
          res.on('end', () => {
            const buf = Buffer.concat(chunks);
            const text = buf.toString('utf8');
            let json = null;
            try { json = JSON.parse(text); } catch {}
            resolve({
              status: res.statusCode,
              headers: res.headers,
              text,
              buffer: buf,
              json
            });
          });
        }
      );

      req.on('error', reject);

      if (body) {
        if (Buffer.isBuffer(body)) {
          req.write(body);
        } else if (typeof body === 'object') {
          req.setHeader('Content-Type', 'application/json');
          req.write(JSON.stringify(body));
        } else {
          req.write(body);
        }
      }
      req.end();
    });
  }

  function authHeaders(token, extra = {}) {
    return { Authorization: `Bearer ${token}`, ...extra };
  }

  before(async () => {
    databaseService.resetCache();
    await databaseService.initialize();
    storageNodeService.initialize();
    authService.initializeAdmin();
    authService.initializePortalAdmin();
    await new Promise(resolve => {
      server = http.createServer(app).listen(pipePath, resolve);
    });
  });

  after(() => {
    if (server) server.close();
    try { fs.rmSync(tempDataDir, { recursive: true, force: true }); } catch {}
  });

  describe('Storage Engine & Fault Tolerance', () => {
    test('Cluster initializes with 4 storage nodes', () => {
      const nodes = storageNodeService.getAllNodes();
      assert.strictEqual(nodes.length, 4);
      assert.strictEqual(nodes[0].status, 'healthy');
    });

    test('Store and retrieve replicated object', async () => {
      const testContent = Buffer.from('Vault distributed storage replication test content');
      const testName = `test-object-${Date.now()}.txt`;
      const meta = await storageNodeService.storeObject(testName, testContent);
      assert.strictEqual(meta.name, testName);
      assert.strictEqual(meta.replicas.length, 3);
      const retrieved = await storageNodeService.retrieveObject(testName);
      assert.strictEqual(retrieved.buffer.toString(), testContent.toString());
      await storageNodeService.deleteObject(testName);
    });

    test('S3 object storage migrates local replicas and restores approved and private files', async () => {
      const previousSettings = {
        endpoint: config.objectStorage.endpoint,
        region: config.objectStorage.region,
        bucket: config.objectStorage.bucket,
        accessKeyId: config.objectStorage.accessKeyId,
        secretAccessKey: config.objectStorage.secretAccessKey,
        forcePathStyle: config.objectStorage.forcePathStyle,
        prefix: config.objectStorage.prefix
      };
      const originalSend = S3Client.prototype.send;
      const objects = new Map();
      let privateRequestId = null;
      let simulatedS3Error = null;
      Object.assign(config.objectStorage, {
        endpoint: 'https://s3.test.invalid',
        region: 'us-east-1',
        bucket: 'data-mesh-test',
        accessKeyId: 'test-access-key',
        secretAccessKey: 'test-secret-key',
        forcePathStyle: true,
        prefix: 'data-mesh'
      });
      objectStore.client = null;
      S3Client.prototype.send = async function (command) {
        if (simulatedS3Error) throw simulatedS3Error;
        const key = `${command.input.Bucket}/${command.input.Key}`;
        if (command.constructor.name === 'PutObjectCommand') {
          objects.set(key, Buffer.from(command.input.Body));
          return {};
        }
        if (command.constructor.name === 'GetObjectCommand') {
          const value = objects.get(key);
          if (!value) {
            const err = new Error('Missing object');
            err.name = 'NoSuchKey';
            err.$metadata = { httpStatusCode: 404 };
            throw err;
          }
          return { Body: { transformToByteArray: async () => value } };
        }
        if (command.constructor.name === 'HeadObjectCommand') {
          if (!objects.has(key)) {
            const err = new Error('Missing object');
            err.name = 'NotFound';
            err.$metadata = { httpStatusCode: 404 };
            throw err;
          }
          return {};
        }
        if (command.constructor.name === 'DeleteObjectCommand') {
          objects.delete(key);
          return {};
        }
        throw new Error(`Unexpected S3 command: ${command.constructor.name}`);
      };

      try {
        const content = Buffer.from('Durable S3 object test');
        const name = `s3-durable-${Date.now()}.txt`;
        const meta = await storageNodeService.storeObject(name, content);
        const fullKey = `data-mesh/${meta.storageKey}`;
        assert.ok(objects.has(`data-mesh-test/${fullKey}`));

        objects.delete(`data-mesh-test/${fullKey}`);
        delete meta.storageKey;
        storageNodeService.saveMetadata();
        await storageNodeService.initializeObjectStorage();
        assert.ok(objects.has(`data-mesh-test/${fullKey}`));
        for (const replica of meta.replicas) {
          const replicaPath = storageNodeService.getReplicaPath(replica, name);
          if (fs.existsSync(replicaPath)) fs.unlinkSync(replicaPath);
        }
        const restored = await storageNodeService.retrieveObject(name);
        assert.strictEqual(restored.buffer.toString(), content.toString());
        assert.strictEqual(restored.servedBy, 's3-object-storage');
        await storageNodeService.deleteObject(name);
        assert.strictEqual(objects.has(`data-mesh-test/${fullKey}`), false);

        const pending = await uploadRequestService.createUserUpload({
          file: {
            originalname: 'private-s3-test.txt',
            mimetype: 'text/plain',
            buffer: Buffer.from('Private pending upload')
          },
          user: { id: 's3-test-user', fullName: 'S3 Test User', email: 's3-test@example.com' }
        });
        privateRequestId = pending.id;
        const privateKey = `data-mesh-test/data-mesh/private-uploads/${pending.id}`;
        assert.ok(objects.has(privateKey));
        const preview = await uploadRequestService.readRequestFile(pending.id);
        assert.strictEqual(preview.buffer.toString(), 'Private pending upload');

        simulatedS3Error = Object.assign(new Error('AccessDenied'), {
          name: 'AccessDenied',
          $metadata: { httpStatusCode: 403 }
        });
        await assert.rejects(
          objectStore.get('objects/unavailable'),
          err => err.status === 503 && !err.message.includes('AccessDenied')
        );
        simulatedS3Error = null;
      } finally {
        if (privateRequestId) {
          await uploadRequestService.deletePrivateFile(privateRequestId);
          for (const collectionName of ['uploadRequests', 'notifications', 'activityEvents']) {
            const collection = databaseService.getCollection(collectionName);
            for (let index = collection.length - 1; index >= 0; index--) {
              const record = collection[index];
              if (record.id === privateRequestId || record.relatedRequestId === privateRequestId ||
                  (record.actorId === 's3-test-user' && record.type === 'upload requested')) {
                collection.splice(index, 1);
              }
            }
          }
          databaseService.save();
        }
        S3Client.prototype.send = originalSend;
        objectStore.client = null;
        Object.assign(config.objectStorage, previousSettings);
      }
    });

    test('Node failure and recovery simulation', () => {
      const node = storageNodeService.toggleNode('node-2');
      assert.strictEqual(node.status, 'offline');
      const restored = storageNodeService.toggleNode('node-2');
      assert.strictEqual(restored.status, 'healthy');
    });

    test('Data corruption detection and auto-repair', async () => {
      const testContent = Buffer.from('Fault tolerance integrity check payload');
      const testName = `integrity-test-${Date.now()}.txt`;
      await storageNodeService.storeObject(testName, testContent);
      const corruptRes = await storageNodeService.corruptReplica(testName);
      assert.strictEqual(corruptRes.success, true);
      const scanResult = await integrityService.verify(true);
      assert.strictEqual(scanResult.failed, 1);
      const repairResult = await integrityService.autoRepair();
      assert.strictEqual(repairResult.success, true);
      assert.ok(repairResult.healedObjects >= 1);
      const postScan = await integrityService.verify(true);
      assert.strictEqual(postScan.failed, 0);
      await storageNodeService.deleteObject(testName);
    });
  });

  describe('Security & Unauthenticated Gate', () => {
    test('GET /api/health returns 200 and cluster state', async () => {
      const res = await makeRequest({ path: '/api/health', method: 'GET' });
      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.json.status, 'ok');
      assert.strictEqual(res.json.cluster.healthyNodes, 4);
    });

    test('Unauthenticated visitor cannot access protected APIs', async () => {
      for (const route of ['/api/dashboard', '/api/objects', '/api/nodes', '/api/user/dashboard', '/api/admin/users']) {
        const res = await makeRequest({ path: route, method: 'GET' });
        assert.strictEqual(res.status, 401, `${route} must require authentication`);
      }
    });

    test('Sensitive files cannot be downloaded via static middleware', async () => {
      for (const blocked of ['/.env', '/data/database.json', '/data/metadata.json', '/src/config/index.js', '/package.json']) {
        const res = await makeRequest({ path: blocked, method: 'GET' });
        assert.strictEqual(res.status, 403, `${blocked} must be blocked`);
      }
    });

    test('CORS allows GitHub Pages origin and Authorization header', async () => {
      const res = await makeRequest({
        path: '/api/health',
        method: 'OPTIONS',
        headers: {
          Origin: 'https://naiducharan-2008.github.io',
          'Access-Control-Request-Method': 'PATCH'
        }
      });
      assert.strictEqual(res.status, 204);
      assert.strictEqual(res.headers['access-control-allow-origin'], 'https://naiducharan-2008.github.io');
      assert.strictEqual(res.headers['access-control-allow-credentials'], 'true');
      assert.ok(res.headers['access-control-allow-headers'].includes('Authorization'));
      assert.ok(res.headers['access-control-allow-methods'].includes('PATCH'));
    });

    test('Frontend assets serve cleanly and never contain admin password', async () => {
      const idx = await makeRequest({ path: '/', method: 'GET' });
      assert.strictEqual(idx.status, 200);
      assert.ok(idx.text.includes('DATA MESH'));
      assert.ok(idx.text.includes('DEMO MODE'));
      assert.ok(idx.text.includes('User Login'));
      assert.ok(idx.text.includes('Admin Login'));
      assert.ok(idx.text.includes('Create User Account'));
      assert.ok(!idx.text.includes('Create Admin Account'));
      assert.ok(!idx.text.includes('admin-register-form'));
      assert.ok(!idx.text.includes(process.env.ADMIN_PASSWORD));
      assert.ok(!idx.text.includes(process.env.ADMIN_PORTAL_PASSWORD));

      const js = await makeRequest({ path: '/app.js', method: 'GET' });
      assert.strictEqual(js.status, 200);
      assert.ok(js.text.includes('DATA MESH frontend loaded'));
      assert.ok(!js.text.includes('/auth/admin/register'));
      assert.ok(!js.text.includes('admin-register-form'));
      assert.ok(!js.text.includes('createDemoDashboardData'));
      assert.ok(js.text.includes("apiRequest('/auth/login'"));
      assert.ok(js.text.includes("apiRequest('/auth/admin/login'"));
      assert.ok(!js.text.includes(process.env.ADMIN_PASSWORD));
      assert.ok(!js.text.includes(process.env.ADMIN_PORTAL_PASSWORD));
      assert.ok(!js.text.includes('localStorage'));

      const css = await makeRequest({ path: '/style.css', method: 'GET' });
      assert.strictEqual(css.status, 200);
      assert.ok(css.text.length > 500);
    });
  });

  describe('User Registration, Hashing & Login', () => {
    test('New regular user can register (ignoring forged admin role)', async () => {
      const res = await makeRequest({ path: '/api/auth/register', method: 'POST' }, {
        fullName: 'Alice Tester',
        email: 'alice@example.com',
        password: 'AlicePassword123',
        confirmPassword: 'AlicePassword123',
        role: 'admin' // Attempted privilege escalation
      });
      assert.strictEqual(res.status, 201);
      assert.strictEqual(res.json.user.role, 'user');
      assert.strictEqual(res.json.user.email, 'alice@example.com');
      assert.strictEqual(res.json.user.passwordHash, undefined);
      assert.ok(res.json.token);
      assert.ok(res.headers['set-cookie'].some(cookie => /HttpOnly/.test(cookie)));
      aliceId = res.json.user.id;
      const sessionCookie = res.headers['set-cookie'][0].split(';')[0];
      const restoredSession = await makeRequest({
        path: '/api/auth/me',
        method: 'GET',
        headers: { Cookie: sessionCookie }
      });
      assert.strictEqual(restoredSession.status, 200);
      assert.strictEqual(restoredSession.json.user.id, aliceId);
      const userDashboard = await makeRequest({
        path: '/api/user/dashboard',
        method: 'GET',
        headers: authHeaders(res.json.token)
      });
      assert.strictEqual(userDashboard.status, 200);
      assert.strictEqual(userDashboard.json.user.role, 'user');
      const adminDashboard = await makeRequest({
        path: '/api/dashboard',
        method: 'GET',
        headers: authHeaders(res.json.token)
      });
      assert.strictEqual(adminDashboard.status, 403);

      // Verify password is stored hashed in database.json (never readable!)
      const rawDb = fs.readFileSync(path.join(tempDataDir, 'database.json'), 'utf8');
      assert.ok(!rawDb.includes('AlicePassword123'));
      assert.ok(rawDb.includes('scrypt$'));
    });

    test('Duplicate email registration is rejected', async () => {
      const res = await makeRequest({ path: '/api/auth/register', method: 'POST' }, {
        fullName: 'Alice Duplicate',
        email: 'ALICE@example.com',
        password: 'AnotherPassword',
        confirmPassword: 'AnotherPassword'
      });
      assert.strictEqual(res.status, 409);
    });

    test('Second user Bob registers and both can log in', async () => {
      const reg = await makeRequest({ path: '/api/auth/register', method: 'POST' }, {
        fullName: 'Bob Reviewer',
        email: 'bob@example.com',
        password: 'BobPassword123',
        confirmPassword: 'BobPassword123'
      });
      assert.strictEqual(reg.status, 201);
      bobId = reg.json.user.id;

      const aliceLogin = await makeRequest({ path: '/api/auth/login', method: 'POST' }, {
        email: 'alice@example.com',
        password: 'AlicePassword123'
      });
      assert.strictEqual(aliceLogin.status, 200);
      aliceToken = aliceLogin.json.token;
      assert.ok(aliceToken);

      const bobLogin = await makeRequest({ path: '/api/auth/login', method: 'POST' }, {
        email: 'bob@example.com',
        password: 'BobPassword123'
      });
      assert.strictEqual(bobLogin.status, 200);
      bobToken = bobLogin.json.token;
      assert.ok(bobToken);
    });

    test('Admin cannot log in via regular user endpoint, and wrong password fails', async () => {
      const bad = await makeRequest({ path: '/api/auth/admin/login', method: 'POST' }, {
        username: process.env.ADMIN_USERNAME,
        password: 'WrongPassword'
      });
      assert.strictEqual(bad.status, 401);

      const good = await makeRequest({ path: '/api/auth/admin/login', method: 'POST' }, {
        username: process.env.ADMIN_USERNAME,
        password: process.env.ADMIN_PASSWORD
      });
      assert.strictEqual(good.status, 200);
      assert.strictEqual(good.json.user.role, 'super_admin');
      assert.strictEqual(good.json.user.isPrimarySuperAdmin, true);
      adminToken = good.json.token;

      const normalUserLogin = await makeRequest({ path: '/api/auth/login', method: 'POST' }, {
        email: good.json.user.email,
        password: process.env.ADMIN_PASSWORD
      });
      assert.strictEqual(normalUserLogin.status, 401);
      const dashboard = await makeRequest({
        path: '/api/dashboard',
        method: 'GET',
        headers: authHeaders(adminToken)
      });
      assert.strictEqual(dashboard.status, 200);
    });

    test('Primary Super Admin bootstrap never overwrites existing credentials or creates duplicates', () => {
      const users = databaseService.getCollection('users');
      const primary = users.find(user => user.isPrimarySuperAdmin);
      assert.ok(primary);
      const originalHash = primary.passwordHash;
      const originalUsername = primary.username;
      const originalPassword = config.auth.adminPassword;
      config.auth.adminPassword = 'different-bootstrap-password';
      authService.initializeAdmin();
      config.auth.adminPassword = originalPassword;

      assert.strictEqual(primary.passwordHash, originalHash);
      assert.strictEqual(primary.username, originalUsername);
      assert.strictEqual(users.filter(user => user.isPrimarySuperAdmin).length, 1);
    });

    test('Demonstration Admin stays separate from Founder Admin and survives logout and database reload', async () => {
      const users = databaseService.getCollection('users');
      const portalAdmin = users.find(user => user.isPortalAdmin === true);
      const founder = users.find(user => user.isPrimarySuperAdmin === true);
      assert.ok(portalAdmin);
      assert.ok(founder);
      assert.notStrictEqual(portalAdmin.id, founder.id);
      assert.strictEqual(portalAdmin.username, 'Admin@123');
      assert.strictEqual(portalAdmin.role, 'admin');
      assert.strictEqual(portalAdmin.isPrimarySuperAdmin, false);
      assert.ok(portalAdmin.passwordHash.startsWith('scrypt$'));
      assert.notStrictEqual(portalAdmin.passwordHash, founder.passwordHash);
      assert.strictEqual(users.filter(user => user.isPortalAdmin === true).length, 1);
      assert.strictEqual(users.filter(user => user.isPrimarySuperAdmin === true).length, 1);
      const portalHash = portalAdmin.passwordHash;
      authService.initializePortalAdmin();
      assert.strictEqual(portalAdmin.passwordHash, portalHash);
      assert.strictEqual(users.filter(user => user.isPortalAdmin === true).length, 1);
      const previousFounderUsername = config.auth.adminUsername;
      config.auth.adminUsername = 'Admin@123';
      authService.initializeAdmin();
      config.auth.adminUsername = previousFounderUsername;
      assert.strictEqual(portalAdmin.role, 'admin');
      assert.strictEqual(portalAdmin.passwordHash, portalHash);

      const rawDb = fs.readFileSync(path.join(tempDataDir, 'database.json'), 'utf8');
      assert.ok(!rawDb.includes(process.env.ADMIN_PORTAL_PASSWORD));

      const login = await makeRequest({ path: '/api/auth/admin/login', method: 'POST' }, {
        username: 'Admin@123',
        password: process.env.ADMIN_PORTAL_PASSWORD
      });
      assert.strictEqual(login.status, 200);
      assert.strictEqual(login.json.user.id, portalAdmin.id);
      assert.strictEqual(login.json.user.isPrimarySuperAdmin, false);
      const founderPasswordRejected = await makeRequest({ path: '/api/auth/admin/login', method: 'POST' }, {
        username: 'Admin@123',
        password: process.env.ADMIN_PASSWORD
      });
      assert.strictEqual(founderPasswordRejected.status, 401);
      const regularLoginRejected = await makeRequest({ path: '/api/auth/login', method: 'POST' }, {
        email: portalAdmin.email,
        password: process.env.ADMIN_PORTAL_PASSWORD
      });
      assert.strictEqual(regularLoginRejected.status, 401);
      const dashboard = await makeRequest({
        path: '/api/dashboard',
        method: 'GET',
        headers: authHeaders(login.json.token)
      });
      assert.strictEqual(dashboard.status, 200);

      const logout = await makeRequest({
        path: '/api/auth/logout',
        method: 'POST',
        headers: authHeaders(login.json.token)
      });
      assert.strictEqual(logout.status, 200);
      const revokedDashboard = await makeRequest({
        path: '/api/dashboard',
        method: 'GET',
        headers: authHeaders(login.json.token)
      });
      assert.strictEqual(revokedDashboard.status, 401);

      databaseService.resetCache();
      authService.initializePortalAdmin();
      assert.strictEqual(databaseService.getCollection('users').filter(user => user.isPortalAdmin).length, 1);
      const restored = await makeRequest({ path: '/api/auth/admin/login', method: 'POST' }, {
        username: 'Admin@123',
        password: process.env.ADMIN_PORTAL_PASSWORD
      });
      assert.strictEqual(restored.status, 200);
      assert.strictEqual(restored.json.user.id, portalAdmin.id);
    });

    test('Demo login uses persistent user accounts and the configured Portal Admin', async () => {
      const users = databaseService.getCollection('users');
      const sessions = databaseService.getCollection('sessions');
      const userCount = users.length;
      const sessionCount = sessions.length;
      const founder = users.find(user => user.isPrimarySuperAdmin);
      const founderHash = founder.passwordHash;
      const portalAdmin = users.find(user => user.isPortalAdmin);
      const adminHash = portalAdmin.passwordHash;

      const invalidAdmin = await makeRequest({ path: '/api/auth/demo-login', method: 'POST' }, {
        username: config.auth.portalAdminUsername.toLowerCase(),
        password: 'wrong-password'
      });
      assert.strictEqual(invalidAdmin.status, 401);
      assert.match(invalidAdmin.json.error, /Invalid administrator credentials/);

      const adminLogin = await makeRequest({ path: '/api/auth/demo-login', method: 'POST' }, {
        username: config.auth.portalAdminUsername.toLowerCase(),
        password: config.auth.portalAdminPassword
      });
      assert.strictEqual(adminLogin.status, 200);
      assert.strictEqual(adminLogin.json.user.role, 'admin');
      assert.strictEqual(adminLogin.json.user.id, portalAdmin.id);
      assert.strictEqual(adminLogin.json.user.username, portalAdmin.username);
      assert.strictEqual(adminLogin.json.user.isPrimarySuperAdmin, false);
      assert.match(adminLogin.headers['set-cookie'].join(';'), /HttpOnly/);
      assert.ok(adminLogin.json.token);
      assert.strictEqual(authService.hasPermission(adminLogin.json.user, 'manage_storage'), true);
      assert.strictEqual((await makeRequest({
        path: '/api/dashboard',
        method: 'GET',
        headers: authHeaders(adminLogin.json.token)
      })).status, 200);

      const userLogin = await makeRequest({ path: '/api/auth/demo-login', method: 'POST' }, {
        username: 'alice@example.com',
        password: 'AlicePassword123'
      });
      assert.strictEqual(userLogin.status, 200);
      assert.strictEqual(userLogin.json.user.role, 'user');
      assert.strictEqual(userLogin.json.user.id, aliceId);
      assert.match(userLogin.headers['set-cookie'].join(';'), /HttpOnly/);
      assert.strictEqual((await makeRequest({
        path: '/api/user/dashboard',
        method: 'GET',
        headers: authHeaders(userLogin.json.token)
      })).status, 200);
      assert.strictEqual((await makeRequest({
        path: '/api/dashboard',
        method: 'GET',
        headers: authHeaders(userLogin.json.token)
      })).status, 403);

      const userLogout = await makeRequest({
        path: '/api/auth/logout',
        method: 'POST',
        headers: authHeaders(userLogin.json.token)
      });
      assert.strictEqual(userLogout.status, 200);
      assert.match(userLogout.headers['set-cookie'].join(';'), /1970/);
      assert.strictEqual((await makeRequest({
        path: '/api/user/dashboard',
        method: 'GET',
        headers: authHeaders(userLogin.json.token)
      })).status, 401);

      const adminLogout = await makeRequest({
        path: '/api/auth/logout',
        method: 'POST',
        headers: authHeaders(adminLogin.json.token)
      });
      assert.strictEqual(adminLogout.status, 200);
      assert.match(adminLogout.headers['set-cookie'].join(';'), /1970/);
      assert.strictEqual(authService.authenticateToken(adminLogin.json.token), null);
      assert.strictEqual(users.length, userCount);
      assert.strictEqual(sessions.length, sessionCount);
      assert.strictEqual(founder.passwordHash, founderHash);
      assert.strictEqual(portalAdmin.passwordHash, adminHash);
      const serializedDatabase = fs.readFileSync(path.join(tempDataDir, 'database.json'), 'utf8');
      for (const demoInput of [config.auth.portalAdminPassword, 'wrong-password', 'AlicePassword123']) {
        assert.ok(!serializedDatabase.includes(demoInput));
      }
    });

    test('Public administrator self-registration is removed', async () => {
      const usersBefore = databaseService.getCollection('users').length;
      const result = await makeRequest({ path: '/api/auth/admin/register', method: 'POST' }, {
        fullName: 'Unauthorized Administrator',
        username: 'unauthorized-admin',
        email: 'unauthorized-admin@example.com',
        password: 'UnauthorizedAdminPassword#999'
      });
      assert.strictEqual(result.status, 404);
      assert.strictEqual(databaseService.getCollection('users').length, usersBefore);
    });

    test('Primary Super Admin can invite an administrator with limited permissions', async () => {
      const invite = await makeRequest({
        path: '/api/admin/administrators/invitations',
        method: 'POST',
        headers: authHeaders(adminToken)
      }, {
        email: 'limited-admin@example.com',
        fullName: 'Limited Administrator',
        role: 'admin',
        permissions: ['view_dashboard']
      });
      assert.strictEqual(invite.status, 201);
      assert.ok(invite.json.token);
      assert.strictEqual(invite.json.invitation.tokenHash, undefined);
      assert.strictEqual(fs.readFileSync(path.join(tempDataDir, 'database.json'), 'utf8').includes(invite.json.token), false);

      const accepted = await makeRequest({
        path: '/api/auth/admin/invitations/accept',
        method: 'POST'
      }, {
        token: invite.json.token,
        fullName: 'Limited Administrator',
        password: 'LimitedAdminPassword#123'
      });
      assert.strictEqual(accepted.status, 201);
      assert.strictEqual(accepted.json.user.role, 'admin');
      assert.deepStrictEqual(accepted.json.user.permissions, ['view_dashboard']);
      assert.strictEqual(accepted.json.user.isPrimarySuperAdmin, false);
      secondaryAdminId = accepted.json.user.id;

      const reused = await makeRequest({
        path: '/api/auth/admin/invitations/accept',
        method: 'POST'
      }, {
        token: invite.json.token,
        fullName: 'Limited Administrator',
        password: 'AnotherLimitedPassword#1'
      });
      assert.strictEqual(reused.status, 400);

      const login = await makeRequest({ path: '/api/auth/admin/login', method: 'POST' }, {
        username: 'limited-admin@example.com',
        password: 'LimitedAdminPassword#123'
      });
      assert.strictEqual(login.status, 200);
      secondaryAdminToken = login.json.token;

      const dashboard = await makeRequest({
        path: '/api/dashboard',
        method: 'GET',
        headers: authHeaders(secondaryAdminToken)
      });
      assert.strictEqual(dashboard.status, 200);
      const users = await makeRequest({
        path: '/api/admin/users',
        method: 'GET',
        headers: authHeaders(secondaryAdminToken)
      });
      assert.strictEqual(users.status, 403);
      const management = await makeRequest({
        path: '/api/admin/administrators',
        method: 'GET',
        headers: authHeaders(secondaryAdminToken)
      });
      assert.strictEqual(management.status, 403);

      const suspend = await makeRequest({
        path: `/api/admin/administrators/${secondaryAdminId}`,
        method: 'PATCH',
        headers: authHeaders(adminToken)
      }, {
        role: 'admin',
        status: 'suspended',
        permissions: ['view_dashboard']
      });
      assert.strictEqual(suspend.status, 200);
      const revokedSession = await makeRequest({
        path: '/api/dashboard',
        method: 'GET',
        headers: authHeaders(secondaryAdminToken)
      });
      assert.strictEqual(revokedSession.status, 401);
    });
  });

  describe('Role-Based Access Control (Backend Enforced)', () => {
    test('Administrator management is hierarchical, permission-scoped, and revokes removed accounts', async () => {
      const createManager = await makeRequest({
        path: '/api/admin/administrators',
        method: 'POST',
        headers: authHeaders(adminToken)
      }, {
        fullName: 'Manager One',
        username: 'manager-one',
        email: 'manager-one@example.com',
        password: 'ManagerOnePassword#123',
        permissions: ['view_dashboard', 'manage_administrators']
      });
      assert.strictEqual(createManager.status, 201);
      assert.strictEqual(createManager.json.user.passwordHash, undefined);
      const managerId = createManager.json.user.id;
      const managerAsRegularUser = await makeRequest({
        path: `/api/admin/users/${managerId}`,
        method: 'GET',
        headers: authHeaders(adminToken)
      });
      assert.strictEqual(managerAsRegularUser.status, 404);

      const duplicate = await makeRequest({
        path: '/api/admin/administrators',
        method: 'POST',
        headers: authHeaders(adminToken)
      }, {
        fullName: 'Duplicate Manager',
        username: 'manager-one',
        email: 'other@example.com',
        password: 'AnotherManagerPassword#1',
        permissions: []
      });
      assert.strictEqual(duplicate.status, 409);

      const managerLogin = await makeRequest({ path: '/api/auth/admin/login', method: 'POST' }, {
        username: 'manager-one',
        password: 'ManagerOnePassword#123'
      });
      assert.strictEqual(managerLogin.status, 200);
      const staleManagerToken = managerLogin.json.token;
      const editedManager = await makeRequest({
        path: `/api/admin/administrators/${managerId}`,
        method: 'PATCH',
        headers: authHeaders(adminToken)
      }, {
        fullName: 'Manager One',
        username: 'manager-one-updated',
        email: 'manager-one-updated@example.com',
        password: 'ManagerOneUpdatedPassword#123',
        status: 'active',
        permissions: ['view_dashboard', 'manage_administrators']
      });
      assert.strictEqual(editedManager.status, 200);
      assert.strictEqual(editedManager.json.user.passwordHash, undefined);
      const staleSession = await makeRequest({
        path: '/api/dashboard',
        method: 'GET',
        headers: authHeaders(staleManagerToken)
      });
      assert.strictEqual(staleSession.status, 401);
      const oldCredentials = await makeRequest({ path: '/api/auth/admin/login', method: 'POST' }, {
        username: 'manager-one',
        password: 'ManagerOnePassword#123'
      });
      assert.strictEqual(oldCredentials.status, 401);
      const updatedLogin = await makeRequest({ path: '/api/auth/admin/login', method: 'POST' }, {
        username: 'manager-one-updated',
        password: 'ManagerOneUpdatedPassword#123'
      });
      assert.strictEqual(updatedLogin.status, 200);
      const managerToken = updatedLogin.json.token;

      const managerChild = await makeRequest({
        path: '/api/admin/administrators',
        method: 'POST',
        headers: authHeaders(managerToken)
      }, {
        fullName: 'Manager One A',
        username: 'manager-one-a',
        email: 'manager-one-a@example.com',
        password: 'ManagerOneA_Password#123',
        permissions: ['view_dashboard', 'manage_administrators']
      });
      assert.strictEqual(managerChild.status, 201);
      const childId = managerChild.json.user.id;

      const overgrant = await makeRequest({
        path: '/api/admin/administrators',
        method: 'POST',
        headers: authHeaders(managerToken)
      }, {
        fullName: 'Overgranted Admin',
        username: 'overgranted',
        email: 'overgranted@example.com',
        password: 'OvergrantedPassword#123',
        permissions: ['manage_users']
      });
      assert.strictEqual(overgrant.status, 403);

      const childLogin = await makeRequest({ path: '/api/auth/admin/login', method: 'POST' }, {
        username: 'manager-one-a',
        password: 'ManagerOneA_Password#123'
      });
      assert.strictEqual(childLogin.status, 200);
      const childToken = childLogin.json.token;
      const grandchild = await makeRequest({
        path: '/api/admin/administrators',
        method: 'POST',
        headers: authHeaders(childToken)
      }, {
        fullName: 'Manager One A B',
        username: 'manager-one-a-b',
        email: 'manager-one-a-b@example.com',
        password: 'ManagerOneAB_Password#123',
        permissions: ['view_dashboard']
      });
      assert.strictEqual(grandchild.status, 201);
      const grandchildId = grandchild.json.user.id;
      const grandchildLogin = await makeRequest({ path: '/api/auth/admin/login', method: 'POST' }, {
        username: 'manager-one-a-b',
        password: 'ManagerOneAB_Password#123'
      });
      assert.strictEqual(grandchildLogin.status, 200);

      const scopedList = await makeRequest({
        path: '/api/admin/administrators',
        method: 'GET',
        headers: authHeaders(managerToken)
      });
      assert.strictEqual(scopedList.status, 200);
      assert.deepStrictEqual(scopedList.json.administrators.map(user => user.id).sort(), [childId, grandchildId].sort());
      assert.strictEqual(scopedList.json.administrators.some(user => user.passwordHash), false);

      const founderOnlyAdmin = await makeRequest({
        path: '/api/admin/administrators',
        method: 'POST',
        headers: authHeaders(adminToken)
      }, {
        fullName: 'Separate Branch Admin',
        username: 'separate-branch',
        email: 'separate-branch@example.com',
        password: 'SeparateBranchPassword#1',
        permissions: []
      });
      assert.strictEqual(founderOnlyAdmin.status, 201);
      const crossBranchEdit = await makeRequest({
        path: `/api/admin/administrators/${founderOnlyAdmin.json.user.id}`,
        method: 'PATCH',
        headers: authHeaders(managerToken)
      }, { status: 'suspended' });
      assert.strictEqual(crossBranchEdit.status, 404);

      const removed = await makeRequest({
        path: `/api/admin/administrators/${childId}`,
        method: 'DELETE',
        headers: authHeaders(managerToken)
      });
      assert.strictEqual(removed.status, 200);
      assert.strictEqual(removed.json.user.status, 'removed');
      const revoked = await makeRequest({
        path: '/api/dashboard',
        method: 'GET',
        headers: authHeaders(childToken)
      });
      assert.strictEqual(revoked.status, 401);

      const reparented = await makeRequest({
        path: '/api/admin/administrators',
        method: 'GET',
        headers: authHeaders(managerToken)
      });
      assert.strictEqual(reparented.status, 200);
      assert.ok(reparented.json.administrators.some(user => user.id === grandchildId && user.parentAdminId === managerId));
      const databaseContents = fs.readFileSync(path.join(tempDataDir, 'database.json'), 'utf8');
      assert.ok(!databaseContents.includes('ManagerOnePassword#123'));
      assert.ok(!databaseContents.includes('ManagerOneUpdatedPassword#123'));
      assert.ok(!databaseContents.includes('ManagerOneA_Password#123'));
    });

    test('Regular user is forbidden (403) from all admin, node, integrity & destructive actions', async () => {
      const checks = [
        { method: 'GET', path: '/api/dashboard' },
        { method: 'GET', path: '/api/nodes' },
        { method: 'POST', path: '/api/nodes/node-1/toggle' },
        { method: 'POST', path: '/api/nodes/repair' },
        { method: 'POST', path: '/api/integrity/verify' },
        { method: 'POST', path: '/api/integrity/repair' },
        { method: 'GET', path: '/api/admin/users' },
        { method: 'GET', path: '/api/admin/requests' },
        { method: 'GET', path: '/api/admin/settings' },
        { method: 'GET', path: '/api/admin/administrators' },
        { method: 'DELETE', path: '/api/objects/anything.txt' },
        { method: 'POST', path: '/api/objects/anything.txt/corrupt' }
      ];

      for (const c of checks) {
        const res = await makeRequest({ ...c, headers: authHeaders(aliceToken) });
        assert.strictEqual(res.status, 403, `Expected 403 for regular user calling ${c.method} ${c.path}`);
      }
    });
  });

  describe('Private File Upload & Administrator Approval Workflow', () => {
    test('Production requires durable object storage before accepting file uploads', async () => {
      const originalNodeEnv = config.server.nodeEnv;
      const requestCount = databaseService.getCollection('uploadRequests').length;
      config.server.nodeEnv = 'production';
      try {
        await assert.rejects(
          uploadRequestService.createUserUpload({
            file: {
              originalname: 'not-persisted.pdf',
              mimetype: 'application/pdf',
              buffer: Buffer.from('%PDF-demo')
            },
            user: authService.getUserById(aliceId)
          }),
          err => err.status === 503 && /Persistent file storage is not configured/.test(err.message)
        );
        assert.strictEqual(databaseService.getCollection('uploadRequests').length, requestCount);
      } finally {
        config.server.nodeEnv = originalNodeEnv;
      }
    });

    test('Regular user upload is stored privately with Pending Approval status', async () => {
      pendingUploadBuffer = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n');
      const mp = buildMultipartBody('file', 'alice-report.pdf', 'application/pdf', pendingUploadBuffer);
      const res = await makeRequest(
        {
          path: '/api/objects/upload',
          method: 'POST',
          headers: authHeaders(aliceToken, { 'Content-Type': mp.contentType })
        },
        mp.body
      );
      assert.strictEqual(res.status, 202);
      assert.strictEqual(res.json.status, 'pending');
      pendingReqId = res.json.request.id;

      // Must NOT appear in Bob's shared files or Alice's shared files yet
      const bobShared = await makeRequest({ path: '/api/user/shared-files', method: 'GET', headers: authHeaders(bobToken) });
      assert.strictEqual(bobShared.status, 200);
      assert.strictEqual(bobShared.json.files.length, 0);

      // Must NOT allow Bob to inspect Alice's pending request
      const bobPeek = await makeRequest({ path: `/api/user/uploads/${pendingReqId}`, method: 'GET', headers: authHeaders(bobToken) });
      assert.strictEqual(bobPeek.status, 403);

      // Admin receives pending notification & request
      const adminReqs = await makeRequest({ path: '/api/admin/requests?status=pending', method: 'GET', headers: authHeaders(adminToken) });
      assert.strictEqual(adminReqs.status, 200);
      const visibleRequest = adminReqs.json.requests.find(r => r.id === pendingReqId);
      assert.ok(visibleRequest);
      assert.strictEqual(visibleRequest.uploaderId, aliceId);
      assert.strictEqual(visibleRequest.uploaderName, 'Alice Tester');
      assert.strictEqual(visibleRequest.originalName, 'alice-report.pdf');
      assert.strictEqual(visibleRequest.mimeType, 'application/pdf');
      assert.strictEqual(visibleRequest.sizeBytes, pendingUploadBuffer.length);
      assert.ok(visibleRequest.uploadedAt);
      assert.strictEqual(visibleRequest.status, 'pending');
      const alicePendingUploads = await makeRequest({
        path: '/api/user/uploads?status=pending',
        method: 'GET',
        headers: authHeaders(aliceToken)
      });
      assert.ok(alicePendingUploads.json.uploads.some(upload =>
        upload.id === pendingReqId && upload.status === 'pending'
      ));

      const adminNotifs = await makeRequest({ path: '/api/admin/notifications', method: 'GET', headers: authHeaders(adminToken) });
      assert.strictEqual(adminNotifs.status, 200);
      assert.ok(adminNotifs.json.unreadCount >= 1);
      assert.ok(adminNotifs.json.notifications.some(n => n.type === 'file_uploaded' && n.relatedRequestId === pendingReqId));
    });

    test('Admin previews and approves upload — file becomes visible and downloadable to all users', async () => {
      const preview = await makeRequest({
        path: `/api/admin/requests/${pendingReqId}/preview`,
        method: 'GET',
        headers: authHeaders(adminToken)
      });
      assert.strictEqual(preview.status, 200);
      assert.deepStrictEqual(preview.buffer, pendingUploadBuffer);

      const privateDownload = await makeRequest({
        path: `/api/admin/requests/${pendingReqId}/download`,
        method: 'GET',
        headers: authHeaders(adminToken)
      });
      assert.strictEqual(privateDownload.status, 200);
      assert.deepStrictEqual(privateDownload.buffer, pendingUploadBuffer);

      const approve = await makeRequest({
        path: `/api/admin/requests/${pendingReqId}/approve`,
        method: 'POST',
        headers: authHeaders(adminToken)
      });
      assert.strictEqual(approve.status, 200);
      assert.strictEqual(approve.json.request.status, 'approved');
      const publishedName = approve.json.object.name;

      // Bob can now see and download the approved file
      const bobShared = await makeRequest({ path: '/api/user/shared-files', method: 'GET', headers: authHeaders(bobToken) });
      assert.strictEqual(bobShared.json.files.some(f => f.name === publishedName && f.originalName === 'alice-report.pdf'), true);

      const dl = await makeRequest({
        path: `/api/objects/${encodeURIComponent(publishedName)}/download`,
        method: 'GET',
        headers: authHeaders(bobToken)
      });
      assert.strictEqual(dl.status, 200);
      assert.deepStrictEqual(dl.buffer, pendingUploadBuffer);

      // Alice receives approval notification
      const aliceNotifs = await makeRequest({ path: '/api/user/notifications', method: 'GET', headers: authHeaders(aliceToken) });
      assert.ok(aliceNotifs.json.notifications.some(n => n.type === 'file_approved' && n.relatedRequestId === pendingReqId));

      const oldToken = aliceToken;
      const logout = await makeRequest({
        path: '/api/auth/logout',
        method: 'POST',
        headers: authHeaders(oldToken)
      });
      assert.strictEqual(logout.status, 200);
      const newSession = await makeRequest({ path: '/api/auth/login', method: 'POST' }, {
        email: 'alice@example.com',
        password: 'AlicePassword123'
      });
      assert.strictEqual(newSession.status, 200);
      assert.strictEqual(newSession.json.user.id, aliceId);
      aliceToken = newSession.json.token;
      const refreshedUploads = await makeRequest({
        path: '/api/user/uploads?status=approved',
        method: 'GET',
        headers: authHeaders(aliceToken)
      });
      assert.ok(refreshedUploads.json.uploads.some(upload =>
        upload.id === pendingReqId && upload.status === 'approved' && upload.publishedObjectName === publishedName
      ));
    });

    test('Declined upload remains unavailable to other users and uploader sees reason', async () => {
      const mp = buildMultipartBody('file', 'bob-draft.txt', 'text/plain', Buffer.from('Draft not for sharing'));
      const upload = await makeRequest(
        {
          path: '/api/objects/upload',
          method: 'POST',
          headers: authHeaders(bobToken, { 'Content-Type': mp.contentType })
        },
        mp.body
      );
      assert.strictEqual(upload.status, 202);
      declinedReqId = upload.json.request.id;

      const decline = await makeRequest(
        {
          path: `/api/admin/requests/${declinedReqId}/decline`,
          method: 'POST',
          headers: authHeaders(adminToken)
        },
        { reason: 'Incomplete draft document' }
      );
      assert.strictEqual(decline.status, 200);
      assert.strictEqual(decline.json.request.status, 'declined');

      // Must NOT appear in Alice's shared files
      const aliceShared = await makeRequest({ path: '/api/user/shared-files', method: 'GET', headers: authHeaders(aliceToken) });
      assert.strictEqual(aliceShared.json.files.some(f => f.originalName === 'bob-draft.txt'), false);

      // Bob sees the decline reason and notification
      const bobUploads = await makeRequest({ path: '/api/user/uploads?status=declined', method: 'GET', headers: authHeaders(bobToken) });
      const declined = bobUploads.json.uploads.find(u => u.id === declinedReqId);
      assert.strictEqual(declined.declineReason, 'Incomplete draft document');
    });

    test('Admin can view user records, login activity, suspend user, and manage cluster', async () => {
      const users = await makeRequest({ path: '/api/admin/users?search=alice', method: 'GET', headers: authHeaders(adminToken) });
      assert.strictEqual(users.status, 200);
      assert.strictEqual(users.json.users.length, 1);
      assert.strictEqual(users.json.users[0].approvedUploads, 1);
      assert.strictEqual(users.json.users[0].passwordHash, undefined);

      const logins = await makeRequest({ path: '/api/admin/login-activity', method: 'GET', headers: authHeaders(adminToken) });
      assert.strictEqual(logins.status, 200);
      assert.ok(logins.json.records.length >= 4);

      // Toggle node as admin succeeds
      const toggle = await makeRequest({ path: '/api/nodes/node-1/toggle', method: 'POST', headers: authHeaders(adminToken) });
      assert.strictEqual(toggle.status, 200);
      assert.strictEqual(toggle.json.node.status, 'offline');
      await makeRequest({ path: '/api/nodes/node-1/toggle', method: 'POST', headers: authHeaders(adminToken) });

      // Corrupt & delete as admin succeeds
      const corrupt = await makeRequest({ path: '/api/objects/alice-report.pdf/corrupt', method: 'POST', headers: authHeaders(adminToken) });
      assert.strictEqual(corrupt.status, 200);
      const del = await makeRequest({ path: '/api/objects/alice-report.pdf', method: 'DELETE', headers: authHeaders(adminToken) });
      assert.strictEqual(del.status, 200);

      // Suspend Bob -> Bob's token is immediately invalidated
      const suspend = await makeRequest(
        { path: `/api/admin/users/${bobId}/status`, method: 'PATCH', headers: authHeaders(adminToken) },
        { status: 'suspended' }
      );
      assert.strictEqual(suspend.status, 200);
      const bobAfter = await makeRequest({ path: '/api/user/dashboard', method: 'GET', headers: authHeaders(bobToken) });
      assert.strictEqual(bobAfter.status, 401);
    });

    test('Data and user login history persist after reloading the database cache', async () => {
      databaseService.resetCache();
      const reloadedUsers = authService.getUsersWithStats({ includeAdmin: false });
      assert.strictEqual(reloadedUsers.length, 2);
      assert.ok(reloadedUsers.some(u => u.email === 'alice@example.com'));
      assert.ok(reloadedUsers.some(u => u.email === 'bob@example.com' && u.status === 'suspended'));

      const restoredLogin = await makeRequest({ path: '/api/auth/login', method: 'POST' }, {
        email: 'alice@example.com',
        password: 'AlicePassword123'
      });
      assert.strictEqual(restoredLogin.status, 200);
      assert.strictEqual(restoredLogin.json.user.id, aliceId);
      assert.ok(authService.getLoginActivity({ search: 'alice@example.com' }).some(entry =>
        entry.userId === aliceId && entry.eventType === 'login'
      ));
      const restoredDashboard = await makeRequest({
        path: '/api/user/uploads',
        method: 'GET',
        headers: authHeaders(restoredLogin.json.token)
      });
      assert.strictEqual(restoredDashboard.status, 200);
      assert.ok(restoredDashboard.json.uploads.some(upload => upload.uploaderId === aliceId));
      const logout = await makeRequest({
        path: '/api/auth/logout',
        method: 'POST',
        headers: authHeaders(restoredLogin.json.token)
      });
      assert.strictEqual(logout.status, 200);
      const revokedDashboard = await makeRequest({
        path: '/api/user/dashboard',
        method: 'GET',
        headers: authHeaders(restoredLogin.json.token)
      });
      assert.strictEqual(revokedDashboard.status, 401);
      const relogin = await makeRequest({ path: '/api/auth/login', method: 'POST' }, {
        email: 'alice@example.com',
        password: 'AlicePassword123'
      });
      assert.strictEqual(relogin.status, 200);
      assert.strictEqual(relogin.json.user.role, 'user');
      aliceToken = relogin.json.token;
    });

    test('POST /api/objects/upload without file returns 400 when authenticated', async () => {
      const res = await makeRequest({ path: '/api/objects/upload', method: 'POST', headers: authHeaders(aliceToken) }, {});
      assert.strictEqual(res.status, 400);
      assert.strictEqual(res.json.error, 'No file uploaded');
    });

    test('Explicit Super Admin username change preserves the password hash and revokes sessions', async () => {
      const users = databaseService.getCollection('users');
      const primary = users.find(user => user.isPrimarySuperAdmin);
      const passwordHash = primary.passwordHash;
      const changed = await makeRequest({
        path: '/api/admin/administrators/credentials',
        method: 'PATCH',
        headers: authHeaders(adminToken)
      }, {
        currentPassword: process.env.ADMIN_PASSWORD,
        username: 'TEST_ADMIN_USER_UPDATED'
      });
      assert.strictEqual(changed.status, 200);
      assert.strictEqual(primary.username, 'TEST_ADMIN_USER_UPDATED');
      assert.strictEqual(primary.passwordHash, passwordHash);
      assert.strictEqual(users.filter(user => user.isPrimarySuperAdmin).length, 1);
      const revoked = await makeRequest({
        path: '/api/dashboard',
        method: 'GET',
        headers: authHeaders(adminToken)
      });
      assert.strictEqual(revoked.status, 401);
    });
  });
});
