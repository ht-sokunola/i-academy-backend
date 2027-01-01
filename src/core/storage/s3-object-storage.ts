import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Logger } from '@nestjs/common';
import type { StorageConfig } from '../../config';
import { ObjectStorage } from './object-storage';

/** Types a browser shows safely by itself; the portal previews them. Anything else downloads. */
const SHOWN_INLINE = /^(application\/pdf|image\/(png|jpeg|gif|webp)|audio\/(mpeg|wav|ogg))$/;

/** S3, with credentials from the standard AWS chain (task role in production). */
export class S3ObjectStorage extends ObjectStorage {
  private readonly logger = new Logger(S3ObjectStorage.name);
  private readonly client: S3Client;
  private readonly bucket: string;
  private readonly encryption: { ServerSideEncryption?: 'AES256' };

  constructor(config: StorageConfig) {
    super();
    this.bucket = config.bucket;
    // Asked for on every file, not left to the bucket's setting. Other S3-compatible stores
    // (MinIO without a key service) refuse the header, so it is sent to AWS only.
    this.encryption = config.endpoint ? {} : { ServerSideEncryption: 'AES256' };
    this.client = new S3Client({
      region: config.region,
      maxAttempts: 3,
      ...(config.endpoint ? { endpoint: config.endpoint, forcePathStyle: true } : {}),
    });
  }

  async put(key: string, body: Buffer, contentType: string): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        ContentDisposition: SHOWN_INLINE.test(contentType) ? 'inline' : 'attachment',
        ...this.encryption,
      }),
    );
  }

  async get(key: string): Promise<Buffer> {
    const object = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    if (!object.Body) throw new Error(`Stored file has no content: ${key}`);
    return Buffer.from(await object.Body.transformToByteArray());
  }

  signedUrl(key: string, ttlSeconds: number): Promise<string> {
    return getSignedUrl(this.client, new GetObjectCommand({ Bucket: this.bucket, Key: key }), {
      expiresIn: ttlSeconds,
    });
  }

  /** Called after the database no longer points at the file, so a failure is logged, not thrown. */
  async delete(key: string): Promise<void> {
    try {
      await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
    } catch (err) {
      this.logger.error({ err, key }, 'Could not delete a stored file; it is now orphaned');
    }
  }
}
