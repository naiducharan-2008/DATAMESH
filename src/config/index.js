const fs = require('fs');
const path = require('path');

function loadEnv() {
  const envPath = path.resolve(process.cwd(), '.env');
  if (fs.existsSync(envPath)) {
    try {
      const content = fs.readFileSync(envPath, 'utf8');
      const lines = content.split(/\r?\n/);
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eqIdx = trimmed.indexOf('=');
        if (eqIdx !== -1) {
          const key = trimmed.slice(0, eqIdx).trim();
          let val = trimmed.slice(eqIdx + 1).trim();
          if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
            val = val.slice(1, -1);
          }
          if (process.env[key] === undefined) {
            process.env[key] = val;
          }
        }
      }
    } catch {}
  }
}

loadEnv();

const config = {
  server: {
    port: Number(process.env.PORT || 3000),
    host: process.env.HOST || '0.0.0.0',
    nodeEnv: process.env.NODE_ENV || 'development',
    corsOrigins: (process.env.CORS_ORIGINS || '')
      .split(',')
      .map(origin => origin.trim())
      .filter(Boolean)
  },
  auth: {
    adminUsername: (process.env.ADMIN_USERNAME || '').trim(),
    adminPassword: process.env.ADMIN_PASSWORD || '',
    portalAdminUsername: 'Admin@123',
    portalAdminPassword: process.env.ADMIN_PORTAL_PASSWORD || '',
    sessionTtlMs: Math.max(1, Number(process.env.SESSION_TTL_HOURS || 24)) * 60 * 60 * 1000,
    cookieName: 'datamesh_session'
  },
  storage: {
    dataDir: path.resolve(process.env.DATA_DIR || path.join(process.cwd(), 'data')),
    databaseUrl: process.env.DATABASE_URL || '',
    get databaseFile() {
      return path.join(this.dataDir, 'database.json');
    },
    get nodesDir() {
      return path.join(this.dataDir, 'nodes');
    },
    get metadataFile() {
      return path.join(this.dataDir, 'metadata.json');
    },
    get privateUploadsDir() {
      return path.join(this.dataDir, 'private', 'uploads');
    }
  },
  objectStorage: {
    endpoint: process.env.S3_ENDPOINT || '',
    region: process.env.S3_REGION || 'us-east-1',
    bucket: process.env.S3_BUCKET || '',
    accessKeyId: process.env.S3_ACCESS_KEY_ID || '',
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY || '',
    forcePathStyle: process.env.S3_FORCE_PATH_STYLE === undefined
      ? Boolean(process.env.S3_ENDPOINT)
      : process.env.S3_FORCE_PATH_STYLE === 'true',
    prefix: (process.env.S3_PREFIX || 'data-mesh').replace(/^\/+|\/+$/g, ''),
    get configured() {
      return Boolean(this.bucket || this.accessKeyId || this.secretAccessKey || this.endpoint);
    },
    get enabled() {
      return Boolean(this.bucket && this.accessKeyId && this.secretAccessKey);
    }
  },
  minio: {
    endpoint: process.env.MINIO_ENDPOINT || 'localhost',
    port: Number(process.env.MINIO_PORT || 9001),
    useSSL: process.env.MINIO_USE_SSL === 'true',
    accessKey: process.env.MINIO_ACCESS_KEY || '',
    secretKey: process.env.MINIO_SECRET_KEY || '',
    bucket: process.env.MINIO_BUCKET || 'data-mesh-bucket',
    nodeEndpoints: (process.env.MINIO_NODE_ENDPOINTS || 'localhost:9001,localhost:9002,localhost:9003,localhost:9004')
      .split(',')
      .map(e => e.trim())
      .filter(Boolean)
  },
  monitoring: {
    pollIntervalMs: Number(process.env.POLL_INTERVAL_MS || 15000),
    healthCheckTimeoutMs: Number(process.env.HEALTH_TIMEOUT_MS || 3000)
  }
};

module.exports = config;
