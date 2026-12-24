const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../config');

function createEmptyDb() {
  return {
    version: 1,
    users: [],
    storageObjects: [],
    sessions: [],
    adminInvitations: [],
    loginActivity: [],
    uploadRequests: [],
    notifications: [],
    activityEvents: [],
    recoveryEvents: [],
    settings: {
      maxUploadMb: 100,
      allowRegistration: true,
      requireApproval: true,
      replicationFactor: 3
    }
  };
}

class DatabaseService {
  constructor() {
    this.data = null;
    this.loadedPath = null;
    this.pool = null;
    this.pendingWrite = Promise.resolve();
    this.lastWriteError = null;
  }

  async initialize() {
    if (!config.storage.databaseUrl) {
      this.ensureLoaded();
      return;
    }

    if (this.pool && this.loadedPath === 'postgres') return;

    this.ensureLoaded();
    const seedData = JSON.stringify(this.data);
    const { Pool } = require('pg');
    this.pool = new Pool({ connectionString: config.storage.databaseUrl });
    this.pool.on('error', err => {
      this.lastWriteError = err;
      console.error('[Database] PostgreSQL connection error:', err.message);
    });

    try {
      await this.pool.query(`
        CREATE TABLE IF NOT EXISTS datamesh_state (
          id TEXT PRIMARY KEY CHECK (id = 'primary'),
          state JSONB NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      await this.pool.query(
        'INSERT INTO datamesh_state (id, state) VALUES ($1, $2::jsonb) ON CONFLICT (id) DO NOTHING',
        ['primary', seedData]
      );
      const result = await this.pool.query('SELECT state FROM datamesh_state WHERE id = $1', ['primary']);
      if (!result.rows[0]) {
        throw new Error('Persistent database state could not be initialized.');
      }
      const parsed = typeof result.rows[0].state === 'string'
        ? JSON.parse(result.rows[0].state)
        : result.rows[0].state;
      const defaults = createEmptyDb();
      this.data = {
        ...defaults,
        ...parsed,
        settings: {
          ...defaults.settings,
          ...(parsed.settings || {})
        }
      };
      this.loadedPath = 'postgres';
    } catch (err) {
      await this.pool.end();
      this.pool = null;
      throw err;
    }
  }

  generateId(prefix = 'id') {
    return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
  }

  getDbPath() {
    return config.storage.databaseFile;
  }

  ensureLoaded() {
    const dbPath = this.getDbPath();
    if (this.pool && this.data && this.loadedPath === 'postgres') {
      return this.data;
    }
    if (this.data && this.loadedPath === dbPath) {
      return this.data;
    }

    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    if (fs.existsSync(dbPath)) {
      try {
        const raw = fs.readFileSync(dbPath, 'utf8');
        const parsed = JSON.parse(raw);
        const defaults = createEmptyDb();
        this.data = {
          ...defaults,
          ...parsed,
          settings: {
            ...defaults.settings,
            ...(parsed.settings || {})
          }
        };
      } catch (err) {
        console.error('[Database] Failed to parse database file, backing up and reinitializing:', err.message);
        try {
          fs.copyFileSync(dbPath, `${dbPath}.corrupt-${Date.now()}`);
        } catch {}
        this.data = createEmptyDb();
        this.loadedPath = dbPath;
        this.save();
        return this.data;
      }
    } else {
      this.data = createEmptyDb();
      this.loadedPath = dbPath;
      this.save();
      return this.data;
    }

    this.loadedPath = dbPath;
    return this.data;
  }

  save() {
    if (this.pool) {
      const snapshot = JSON.stringify(this.data);
      const persist = async () => {
        try {
          const result = await this.pool.query(
            'UPDATE datamesh_state SET state = $1::jsonb, updated_at = NOW() WHERE id = $2',
            [snapshot, 'primary']
          );
          if (result.rowCount !== 1) {
            throw new Error('Persistent database state row is missing.');
          }
          this.lastWriteError = null;
        } catch (err) {
          this.lastWriteError = err;
          throw err;
        }
      };
      this.pendingWrite = this.pendingWrite.catch(() => {}).then(persist);
      this.pendingWrite.catch(() => {});
      return this.pendingWrite;
    }

    const dbPath = this.getDbPath();
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    const tmpPath = `${dbPath}.tmp-${process.pid}-${Date.now()}`;
    const serialized = JSON.stringify(this.data, null, 2);
    fs.writeFileSync(tmpPath, serialized, 'utf8');
    fs.renameSync(tmpPath, dbPath);
  }

  async flush() {
    if (!this.pool) return;
    await this.pendingWrite;
    if (this.lastWriteError) throw this.lastWriteError;
  }

  async close() {
    if (!this.pool) return;
    try {
      await this.flush();
    } finally {
      await this.pool.end();
      this.pool = null;
      this.loadedPath = null;
    }
  }

  resetCache() {
    this.data = null;
    this.loadedPath = null;
  }

  getCollection(name) {
    const db = this.ensureLoaded();
    if (!Array.isArray(db[name])) {
      db[name] = [];
    }
    return db[name];
  }

  getSettings() {
    const db = this.ensureLoaded();
    return { ...db.settings };
  }

  updateSettings(partial = {}) {
    const db = this.ensureLoaded();
    if (typeof partial.allowRegistration === 'boolean') {
      db.settings.allowRegistration = partial.allowRegistration;
    }
    if (typeof partial.requireApproval === 'boolean') {
      db.settings.requireApproval = partial.requireApproval;
    }
    if (partial.maxUploadMb !== undefined) {
      const n = Number(partial.maxUploadMb);
      if (Number.isFinite(n) && n >= 1 && n <= 100) {
        db.settings.maxUploadMb = Math.round(n);
      }
    }
    if (partial.replicationFactor !== undefined) {
      const r = Number(partial.replicationFactor);
      if (Number.isFinite(r) && r >= 1 && r <= 4) {
        db.settings.replicationFactor = Math.round(r);
      }
    }
    this.save();
    return { ...db.settings };
  }
}

module.exports = new DatabaseService();
