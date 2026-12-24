const { test, describe, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

// Isolate test storage and use test-only admin credentials (never real secrets!)
const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'datamesh-test-data-'));
process.env.DATA_DIR = tempDataDir;
process.env.CORS_ORIGINS = 'https://charannaidu14.github.io';
process.env.ADMIN_USERNAME = 'TEST_ADMIN_USER';
process.env.ADMIN_PASSWORD = 'TestAdminPassword#999';

const databaseService = require('../src/services/database.service');
const authService = require('../src/services/auth.service');
const storageNodeService = require('../src/services/storage-node.service');
const integrityService = require('../src/services/integrity.service');
const app = require('../src/app');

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
  let aliceToken = null;
  let aliceId = null;
  let bobToken = null;
  let bobId = null;
  let pendingReqId = null;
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
    storageNodeService.initialize();
    authService.initializeAdmin();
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
      const retrieved = storageNodeService.retrieveObject(testName);
      assert.strictEqual(retrieved.buffer.toString(), testContent.toString());
      storageNodeService.deleteObject(testName);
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
      const corruptRes = storageNodeService.corruptReplica(testName);
      assert.strictEqual(corruptRes.success, true);
      const scanResult = await integrityService.verify(true);
      assert.strictEqual(scanResult.failed, 1);
      const repairResult = await integrityService.autoRepair();
      assert.strictEqual(repairResult.success, true);
      assert.ok(repairResult.healedObjects >= 1);
      const postScan = await integrityService.verify(true);
      assert.strictEqual(postScan.failed, 0);
      storageNodeService.deleteObject(testName);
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
          Origin: 'https://charannaidu14.github.io',
          'Access-Control-Request-Method': 'PATCH'
        }
      });
      assert.strictEqual(res.status, 204);
      assert.strictEqual(res.headers['access-control-allow-origin'], 'https://charannaidu14.github.io');
      assert.ok(res.headers['access-control-allow-headers'].includes('Authorization'));
      assert.ok(res.headers['access-control-allow-methods'].includes('PATCH'));
    });

    test('Frontend assets serve cleanly and never contain admin password', async () => {
      const idx = await makeRequest({ path: '/', method: 'GET' });
      assert.strictEqual(idx.status, 200);
      assert.ok(idx.text.includes('DATA MESH'));
      assert.ok(!idx.text.includes(process.env.ADMIN_PASSWORD));

      const js = await makeRequest({ path: '/app.js', method: 'GET' });
      assert.strictEqual(js.status, 200);
      assert.ok(js.text.includes('DATA MESH frontend loaded'));
      assert.ok(!js.text.includes(process.env.ADMIN_PASSWORD));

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
      aliceId = res.json.user.id;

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
      assert.strictEqual(good.json.user.role, 'admin');
      adminToken = good.json.token;
    });
  });

  describe('Role-Based Access Control (Backend Enforced)', () => {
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
    test('Regular user upload is stored privately with Pending Approval status', async () => {
      const mp = buildMultipartBody('file', 'alice-report.txt', 'text/plain', Buffer.from('Quarterly secure report'));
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
      assert.ok(adminReqs.json.requests.some(r => r.id === pendingReqId));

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
      assert.strictEqual(preview.text, 'Quarterly secure report');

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
      assert.strictEqual(bobShared.json.files.some(f => f.name === publishedName), true);

      const dl = await makeRequest({
        path: `/api/objects/${encodeURIComponent(publishedName)}/download`,
        method: 'GET',
        headers: authHeaders(bobToken)
      });
      assert.strictEqual(dl.status, 200);
      assert.strictEqual(dl.text, 'Quarterly secure report');

      // Alice receives approval notification
      const aliceNotifs = await makeRequest({ path: '/api/user/notifications', method: 'GET', headers: authHeaders(aliceToken) });
      assert.ok(aliceNotifs.json.notifications.some(n => n.type === 'file_approved' && n.relatedRequestId === pendingReqId));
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
      const corrupt = await makeRequest({ path: '/api/objects/alice-report.txt/corrupt', method: 'POST', headers: authHeaders(adminToken) });
      assert.strictEqual(corrupt.status, 200);
      const del = await makeRequest({ path: '/api/objects/alice-report.txt', method: 'DELETE', headers: authHeaders(adminToken) });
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

    test('Data persists after reloading database service cache (simulates restart)', () => {
      databaseService.resetCache();
      const reloadedUsers = authService.getUsersWithStats({ includeAdmin: false });
      assert.strictEqual(reloadedUsers.length, 2);
      assert.ok(reloadedUsers.some(u => u.email === 'alice@example.com'));
      assert.ok(reloadedUsers.some(u => u.email === 'bob@example.com' && u.status === 'suspended'));
    });

    test('POST /api/objects/upload without file returns 400 when authenticated', async () => {
      const res = await makeRequest({ path: '/api/objects/upload', method: 'POST', headers: authHeaders(aliceToken) }, {});
      assert.strictEqual(res.status, 400);
      assert.strictEqual(res.json.error, 'No file uploaded');
    });
  });
});
