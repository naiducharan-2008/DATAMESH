const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../config');

function createEmptyDb() {
  return {
    version: 1,
    users: [],
    sessions: [],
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
  }

  generateId(prefix = 'id') {
    return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
  }

  getDbPath() {
    return config.storage.databaseFile;
  }

  ensureLoaded() {
    const dbPath = this.getDbPath();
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
