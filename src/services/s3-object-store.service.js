const {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client
} = require('@aws-sdk/client-s3');
const config = require('../config');

class S3ObjectStoreService {
  constructor() {
    this.client = null;
  }

  isEnabled() {
    return config.objectStorage.enabled;
  }

  validateConfiguration() {
    if (!config.objectStorage.configured) return;
    const missing = [];
    if (!config.objectStorage.bucket) missing.push('S3_BUCKET');
    if (!config.objectStorage.accessKeyId) missing.push('S3_ACCESS_KEY_ID');
    if (!config.objectStorage.secretAccessKey) missing.push('S3_SECRET_ACCESS_KEY');
    if (missing.length) {
      throw new Error(`S3 object storage is partially configured; set ${missing.join(', ')} or remove the S3 settings.`);
    }
  }

  getClient() {
    this.validateConfiguration();
    if (!this.isEnabled()) {
      throw new Error('S3 object storage is not configured.');
    }
    if (!this.client) {
      const { endpoint, region, accessKeyId, secretAccessKey, forcePathStyle } = config.objectStorage;
      this.client = new S3Client({
        region,
        ...(endpoint ? { endpoint } : {}),
        forcePathStyle,
        credentials: { accessKeyId, secretAccessKey }
      });
    }
    return this.client;
  }

  getObjectKey(key) {
    const normalized = String(key || '').replace(/^\/+/, '');
    if (!normalized || normalized.split('/').some(part => !part || part === '.' || part === '..')) {
      throw new Error('Invalid object storage key.');
    }
    return config.objectStorage.prefix
      ? `${config.objectStorage.prefix}/${normalized}`
      : normalized;
  }

  serviceError(err, fallbackMessage) {
    const statusCode = err.$metadata?.httpStatusCode;
    const notFound = statusCode === 404 || err.name === 'NoSuchKey' || err.name === 'NotFound';
    const wrapped = new Error(notFound ? 'Stored file was not found in object storage.' : fallbackMessage);
    wrapped.status = notFound ? 404 : 503;
    wrapped.cause = err;
    return wrapped;
  }

  async put(key, body, contentType = 'application/octet-stream') {
    try {
      await this.getClient().send(new PutObjectCommand({
        Bucket: config.objectStorage.bucket,
        Key: this.getObjectKey(key),
        Body: body,
        ContentType: contentType
      }));
    } catch (err) {
      throw this.serviceError(err, 'Persistent file storage is temporarily unavailable.');
    }
  }

  async get(key) {
    try {
      const response = await this.getClient().send(new GetObjectCommand({
        Bucket: config.objectStorage.bucket,
        Key: this.getObjectKey(key)
      }));
      if (!response.Body) {
        throw new Error('Object storage returned an empty object body.');
      }
      return Buffer.from(await response.Body.transformToByteArray());
    } catch (err) {
      if (err.status) throw err;
      throw this.serviceError(err, 'Persistent file storage is temporarily unavailable.');
    }
  }

  async exists(key) {
    try {
      await this.getClient().send(new HeadObjectCommand({
        Bucket: config.objectStorage.bucket,
        Key: this.getObjectKey(key)
      }));
      return true;
    } catch (err) {
      const status = err.$metadata?.httpStatusCode;
      if (status === 404 || err.name === 'NotFound' || err.Code === 'NotFound' || err.Code === 'NoSuchKey') {
        return false;
      }
      throw err;
    }
  }

  async delete(key) {
    try {
      await this.getClient().send(new DeleteObjectCommand({
        Bucket: config.objectStorage.bucket,
        Key: this.getObjectKey(key)
      }));
    } catch (err) {
      throw this.serviceError(err, 'Persistent file storage is temporarily unavailable.');
    }
  }
}

module.exports = new S3ObjectStoreService();
