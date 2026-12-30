import { ObjectStorage } from './object-storage';

/** Keeps files in the process. For tests and local work without an S3 bucket. */
export class MemoryObjectStorage extends ObjectStorage {
  readonly files = new Map<string, { body: Buffer; contentType: string }>();

  put(key: string, body: Buffer, contentType: string): Promise<void> {
    this.files.set(key, { body, contentType });
    return Promise.resolve();
  }

  get(key: string): Promise<Buffer> {
    const file = this.files.get(key);
    return file ? Promise.resolve(file.body) : Promise.reject(new Error(`No such file: ${key}`));
  }

  signedUrl(key: string, ttlSeconds: number): Promise<string> {
    return Promise.resolve(`memory://files/${key}?expiresIn=${ttlSeconds}`);
  }

  delete(key: string): Promise<void> {
    this.files.delete(key);
    return Promise.resolve();
  }
}
