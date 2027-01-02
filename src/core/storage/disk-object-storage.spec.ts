import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import request from 'supertest';
import { DiskObjectStorage, LOCAL_FILES_PATH } from './disk-object-storage';

const BASE = 'http://localhost:3009';

describe('DiskObjectStorage', () => {
  let directory: string;
  let api: DiskObjectStorage;
  let app: express.Express;
  const open = (url: string) => request(app).get(url.replace(BASE, ''));

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'files-'));
    api = new DiskObjectStorage(directory, BASE);
    app = express();
    app.use(LOCAL_FILES_PATH, api.serve);
  });
  afterEach(() => rm(directory, { recursive: true, force: true }));

  it('lets the worker read what the API stored', async () => {
    await api.put('students/1/id.pdf', Buffer.from('file'), 'application/pdf');
    const worker = new DiskObjectStorage(directory, BASE);
    expect((await worker.get('students/1/id.pdf')).toString()).toBe('file');
  });

  it('opens a signed link and nothing else', async () => {
    await api.put('a/my id.png', Buffer.from('file'), 'image/png');
    await api.put('b.png', Buffer.from('other'), 'image/png');
    const url = await api.signedUrl('a/my id.png', 60);
    const opened = await open(url).expect(200);
    expect(opened.headers['content-type']).toContain('image/png');
    expect(opened.headers['content-disposition']).toBe('inline');

    await open(url.replace('my%20id.png', 'other.png')).expect(403);
    await open(`${BASE}${LOCAL_FILES_PATH}/b.png`).expect(403);
    await open(await api.signedUrl('a/my id.png', -1)).expect(403);
  });

  it('downloads a type a browser could run', async () => {
    await api.put('a.svg', Buffer.from('<svg/>'), 'image/svg+xml');
    const opened = await open(await api.signedUrl('a.svg', 60)).expect(200);
    expect(opened.headers['content-disposition']).toBe('attachment');
  });

  it('forgets a deleted file, and does not mind deleting it twice', async () => {
    await api.put('a.png', Buffer.from('file'), 'image/png');
    await api.delete('a.png');
    await api.delete('a.png');
    await open(await api.signedUrl('a.png', 60)).expect(404);
  });

  it('never leaves its folder', async () => {
    await expect(api.put('../outside.txt', Buffer.from('x'), 'text/plain')).rejects.toThrow();
  });
});
