import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { StorageConfig } from '../../config';
import { S3ObjectStorage } from './s3-object-storage';

const config: StorageConfig = {
  driver: 's3',
  directory: '',
  bucket: 'files',
  region: 'eu-west-1',
  endpoint: '',
};

describe('S3ObjectStorage', () => {
  let sent: PutObjectCommand['input'][];
  beforeEach(() => {
    sent = [];
    jest.spyOn(S3Client.prototype, 'send').mockImplementation(((command: PutObjectCommand) => {
      sent.push(command.input);
      return Promise.resolve({});
    }) as never);
  });
  afterEach(() => jest.restoreAllMocks());

  it('asks for encryption and says how a browser should treat each file', async () => {
    const storage = new S3ObjectStorage(config);
    await storage.put('a.pdf', Buffer.from('x'), 'application/pdf');
    await storage.put('a.png', Buffer.from('x'), 'image/png');
    await storage.put('a.doc', Buffer.from('x'), 'application/msword');
    await storage.put('a.svg', Buffer.from('x'), 'image/svg+xml');
    expect(sent.map((input) => input.ContentDisposition)).toEqual([
      'inline',
      'inline',
      'attachment',
      'attachment',
    ]);
    expect(sent.every((input) => input.ServerSideEncryption === 'AES256')).toBe(true);
  });

  it('leaves the encryption header out for another S3-compatible store', async () => {
    await new S3ObjectStorage({ ...config, endpoint: 'http://minio:9000' }).put(
      'a.pdf',
      Buffer.from('x'),
      'application/pdf',
    );
    expect(sent[0].ServerSideEncryption).toBeUndefined();
  });
});
