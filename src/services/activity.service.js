const databaseService = require('./database.service');

class ActivityService {
  constructor(maxEvents = 200) {
    this.maxEvents = maxEvents;
  }

  recordActivity({ type, status = 'ok', message, actorId = null, actorName = null, actorRole = null, time = new Date().toISOString() }) {
    const events = databaseService.getCollection('activityEvents');
    const event = {
      id: databaseService.generateId('act'),
      time,
      type,
      status,
      message,
      actorId,
      actorName,
      actorRole
    };
    events.unshift(event);
    if (events.length > this.maxEvents) {
      events.length = this.maxEvents;
    }
    databaseService.save();
    return event;
  }

  recordRecovery({ type, status = 'ok', message, actorId = null, actorName = null, actorRole = null, time = new Date().toISOString() }) {
    const recovery = databaseService.getCollection('recoveryEvents');
    const event = {
      id: databaseService.generateId('rec'),
      time,
      type,
      status,
      message,
      actorId,
      actorName,
      actorRole
    };
    recovery.unshift(event);
    if (recovery.length > this.maxEvents) {
      recovery.length = this.maxEvents;
    }
    const events = databaseService.getCollection('activityEvents');
    events.unshift({
      ...event,
      id: databaseService.generateId('act')
    });
    if (events.length > this.maxEvents) {
      events.length = this.maxEvents;
    }
    databaseService.save();
    return event;
  }

  getActivity(limit = 100) {
    const events = databaseService.getCollection('activityEvents');
    return events.slice(0, limit);
  }

  getRecoveryEvents(limit = 50) {
    const events = databaseService.getCollection('recoveryEvents');
    return events.slice(0, limit);
  }

  clear() {
    const db = databaseService.ensureLoaded();
    db.activityEvents = [];
    db.recoveryEvents = [];
    databaseService.save();
  }
}

module.exports = new ActivityService();
