import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import { ObjectStorage } from './object-storage';
import { SHOWN_INLINE } from './shown-inline';

export const LOCAL_FILES_PATH = '/local-files';

/**
 * Keeps files in a folder, for local work without an S3 bucket. Unlike the in-memory store, the
 * API and the worker see the same files and they survive a restart. Refused in staging and
 * production. Links open through `serve`, and stop working when the API restarts.
 */
export class DiskObjectStorage extends ObjectStorage {
  private readonly root: string;
  private readonly secret = randomBytes(32);

  constructor(
    directory: string,
    private readonly baseUrl: string,
  ) {
    super();
    this.root = resolve(directory);
  }

  async put(key: string, body: Buffer, contentType: string): Promise<void> {
    const path = this.pathOf(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, body);
    await writeFile(`${path}.type`, contentType);
  }

  get(key: string): Promise<Buffer> {
    return readFile(this.pathOf(key));
  }

  signedUrl(key: string, ttlSeconds: number): Promise<string> {
    const expires = String(Date.now() + ttlSeconds * 1000);
    const path = key.split('/').map(encodeURIComponent).join('/');
    const query = new URLSearchParams({ expires, signature: this.sign(key, expires) });
    return Promise.resolve(`${this.baseUrl}${LOCAL_FILES_PATH}/${path}?${query.toString()}`);
  }

  async delete(key: string): Promise<void> {
    const path = this.pathOf(key);
    await Promise.all([rm(path, { force: true }), rm(`${path}.type`, { force: true })]);
  }

  /** Answers the links `signedUrl` gives out, the way S3 would. */
  readonly serve = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    try {
      const key = decodeURIComponent(req.path.slice(1));
      const { expires, signature } = req.query;
      if (!this.isValid(key, expires, signature)) {
        res.status(403).end();
        return;
      }
      const path = this.pathOf(key);
      const contentType = await readFile(`${path}.type`, 'utf8');
      // The portal runs on another port and shows these in pages and frames, as it does S3 files.
      res.removeHeader('X-Frame-Options');
      res.removeHeader('Content-Security-Policy');
      res.set({
        'Content-Type': contentType,
        'Content-Disposition': SHOWN_INLINE.test(contentType) ? 'inline' : 'attachment',
        'Cross-Origin-Resource-Policy': 'cross-origin',
        'Cache-Control': 'private, no-store',
      });
      res.sendFile(path, { dotfiles: 'allow', cacheControl: false }, (err) => {
        if (err && !res.headersSent) res.status(404).end();
      });
    } catch {
      res.status(404).end();
    }
  };

  private isValid(key: string, expires: unknown, signature: unknown): boolean {
    if (typeof expires !== 'string' || typeof signature !== 'string') return false;
    const expected = Buffer.from(this.sign(key, expires));
    const given = Buffer.from(signature);
    return (
      expected.length === given.length &&
      timingSafeEqual(expected, given) &&
      Number(expires) > Date.now()
    );
  }

  private sign(key: string, expires: string): string {
    return createHmac('sha256', this.secret).update(`${expires}:${key}`).digest('hex');
  }

  private pathOf(key: string): string {
    const path = resolve(this.root, key);
    if (!path.startsWith(this.root + sep)) throw new Error('Not a valid file key');
    return path;
  }
}
