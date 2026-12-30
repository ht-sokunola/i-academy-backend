import request from 'supertest';
import { MemoryObjectStorage } from '../src/core/storage/memory-object-storage';
import { ObjectStorage } from '../src/core/storage/object-storage';
import { Role, StudentStatus, TrackStatus } from '../src/generated/prisma/enums';
import {
  auth,
  createTestApp,
  createUser,
  resetState,
  TestContext,
  TestUser,
} from './helpers/test-app';

const NOW = '2027-01-20T12:00:00+01:00';
const MISSING = '0190a000-0000-7000-8000-000000000000';
const PDF = Buffer.from('%PDF-1.4 week one notes').toString('base64');
const MP3 = Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00]).toString('base64');

describe('Resources', () => {
  let ctx: TestContext;
  let storage: MemoryObjectStorage;
  let admin: TestUser;
  let tutor: TestUser;
  let student: TestUser;
  let cyber: string;
  let cloud: string;

  beforeAll(async () => {
    ctx = await createTestApp(NOW);
    storage = ctx.app.get(ObjectStorage);
  });
  afterAll(async () => ctx.app.close());
  beforeEach(async () => {
    ctx.clock.set(NOW);
    await resetState(ctx);
    storage.files.clear();
    admin = await createUser(ctx, Role.ADMIN);
    const track = async (name: string) =>
      (
        await ctx.prisma.track.create({
          data: { name, description: 'x', status: TrackStatus.ACTIVE, syllabus: [] },
        })
      ).id;
    cyber = await track('Cybersecurity');
    cloud = await track('Cloud');
    // The tutor teaches Cybersecurity; the student is on it too.
    tutor = await createUser(ctx, Role.TUTOR);
    await ctx.prisma.tutor.create({
      data: { userId: tutor.id, tracks: { create: { trackId: cyber } } },
    });
    student = await createUser(ctx, Role.STUDENT);
    await ctx.prisma.student.update({
      where: { userId: student.id },
      data: { trackId: cyber, status: StudentStatus.ENROLLED },
    });
  });

  const api = () => request(ctx.http);
  const as = (user: TestUser) => auth(user.token);
  const link = (trackId: string, extra: object = {}) => ({
    title: 'Intro <b>video</b>',
    type: 'YOUTUBE',
    url: 'https://www.youtube.com/watch?v=abc123',
    trackId,
    ...extra,
  });
  const create = async (user: TestUser, body: object) =>
    (await api().post('/api/v1/resources').set(as(user)).send(body).expect(201)).body.data as {
      id: string;
      url: string;
      fileKey: string | null;
    };
  const upload = (user: TestUser, trackId: string, file: object = {}) =>
    api()
      .post('/api/v1/resources/upload')
      .set(as(user))
      .send({
        trackId,
        fileName: 'week-1.pdf',
        contentType: 'application/pdf',
        base64Data: PDF,
        ...file,
      });

  it('shows each person the material of the tracks they can reach', async () => {
    const published = await create(admin, link(cyber, { isPublished: true, position: 2 }));
    const draft = await create(
      tutor,
      link(cyber, { title: 'Draft notes', type: 'LINK', position: 1 }),
    );
    const elsewhere = await create(admin, link(cloud, { isPublished: true }));
    expect(published).toMatchObject({
      title: 'Intro video',
      url: 'https://www.youtube.com/watch?v=abc123',
      fileKey: null,
      isPublished: true,
      track: { id: cyber, name: 'Cybersecurity' },
      createdBy: { id: admin.id },
    });

    const all = await api().get('/api/v1/resources').set(as(admin)).expect(200);
    expect(all.body.pagination.total).toBe(3);
    const taught = await api().get('/api/v1/resources').set(as(tutor)).expect(200);
    expect(taught.body.data.map((row: { id: string }) => row.id)).toEqual([draft.id, published.id]);
    // A student sees published material only, even when asking for drafts.
    const mine = await api()
      .get('/api/v1/resources?isPublished=false')
      .set(as(student))
      .expect(200);
    expect(mine.body.data.map((row: { id: string }) => row.id)).toEqual([published.id]);
    const byType = await api()
      .get('/api/v1/resources?type=LINK&search=draft')
      .set(as(admin))
      .expect(200);
    expect(byType.body.data).toHaveLength(1);
    // Asking for another track by id gets nothing rather than that track's material.
    const other = await api().get(`/api/v1/resources?trackId=${cloud}`).set(as(tutor)).expect(200);
    expect(other.body.data).toEqual([]);

    await api().get(`/api/v1/resources/${published.id}`).set(as(student)).expect(200);
    await api().get(`/api/v1/resources/${draft.id}`).set(as(student)).expect(404);
    await api().get(`/api/v1/resources/${elsewhere.id}`).set(as(tutor)).expect(404);
    await api().get(`/api/v1/resources/${MISSING}`).set(as(admin)).expect(404);
    await api().get('/api/v1/resources').expect(401);
  });

  it('lets staff add material to their own tracks, with safe links only', async () => {
    await api().post('/api/v1/resources').set(as(tutor)).send(link(cloud)).expect(403);
    await api().post('/api/v1/resources').set(as(student)).send(link(cyber)).expect(403);
    const missing = await api()
      .post('/api/v1/resources')
      .set(as(admin))
      .send(link(MISSING))
      .expect(400);
    expect(missing.body.field).toBe('trackId');
    for (const url of [
      'javascript:alert(1)',
      'applications/123/passport.pdf',
      'resources/../x.pdf',
    ]) {
      const res = await api()
        .post('/api/v1/resources')
        .set(as(admin))
        .send(link(cyber, { url }))
        .expect(400);
      expect(res.body.field).toBe('url');
    }
    await api()
      .post('/api/v1/resources')
      .set(as(admin))
      .send(link(cyber, { thumbnail: 'data:image/png;base64,AAAA' }))
      .expect(400);
    await api()
      .post('/api/v1/resources')
      .set(as(admin))
      .send(link(cyber, { metadata: { nested: { deep: true } } }))
      .expect(400);
  });

  it('stores an uploaded file privately and hands out a fresh link each time', async () => {
    const uploaded = await upload(tutor, cyber).expect(200);
    const { key } = uploaded.body.data as { key: string };
    expect(uploaded.body.data).toMatchObject({ mimeType: 'application/pdf', size: 23 });
    expect(key).toContain(`resources/${cyber}/`);
    expect(storage.files.has(key)).toBe(true);
    await upload(tutor, cyber, {
      contentType: 'audio/mpeg',
      base64Data: MP3,
      fileName: 'talk.mp3',
    }).expect(200);
    await upload(tutor, cyber, { contentType: 'audio/mpeg' }).expect(400);
    await upload(tutor, cyber, { contentType: 'application/zip' }).expect(400);
    await upload(tutor, cloud).expect(403);
    await upload(student, cyber).expect(403);

    // A file uploaded for one track cannot be attached to a resource on another.
    const wrong = await api()
      .post('/api/v1/resources')
      .set(as(admin))
      .send(link(cloud, { type: 'PDF', url: key }))
      .expect(400);
    expect(wrong.body.field).toBe('url');

    const resource = await create(tutor, link(cyber, { type: 'PDF', url: key, isPublished: true }));
    expect(resource.fileKey).toBe(key);
    expect(resource.url).toBe(`memory://files/${key}?expiresIn=43200`);
    const stored = await ctx.prisma.resource.findUniqueOrThrow({ where: { id: resource.id } });
    expect(stored.url).toBe(key);
  });

  it('changes and removes material, cleaning up files it no longer uses', async () => {
    const first = (await upload(tutor, cyber).expect(200)).body.data.key as string;
    const second = (await upload(tutor, cyber).expect(200)).body.data.key as string;
    const resource = await create(
      tutor,
      link(cyber, { type: 'PDF', url: first, description: 'Notes' }),
    );

    const changed = await api()
      .patch(`/api/v1/resources/${resource.id}`)
      .set(as(tutor))
      .send({
        title: 'Week 1',
        description: null,
        isPublished: true,
        url: second,
        metadata: { pages: 12 },
      })
      .expect(200);
    expect(changed.body.data).toMatchObject({
      title: 'Week 1',
      description: null,
      isPublished: true,
      fileKey: second,
      metadata: { pages: 12 },
    });
    expect(storage.files.has(first)).toBe(false);
    expect(storage.files.has(second)).toBe(true);

    await api()
      .patch(`/api/v1/resources/${resource.id}`)
      .set(as(tutor))
      .send({ trackId: cloud })
      .expect(403);
    await api()
      .patch(`/api/v1/resources/${resource.id}`)
      .set(as(student))
      .send({ title: 'x' })
      .expect(403);
    const elsewhere = await create(admin, link(cloud));
    await api()
      .patch(`/api/v1/resources/${elsewhere.id}`)
      .set(as(tutor))
      .send({ title: 'x' })
      .expect(404);
    await api().delete(`/api/v1/resources/${elsewhere.id}`).set(as(tutor)).expect(404);

    const removed = await api()
      .delete(`/api/v1/resources/${resource.id}`)
      .set(as(tutor))
      .expect(200);
    expect(removed.body).toEqual({ success: true, data: null });
    expect(storage.files.has(second)).toBe(false);
    await api().get(`/api/v1/resources/${resource.id}`).set(as(admin)).expect(404);
    await api().delete(`/api/v1/resources/${resource.id}`).set(as(admin)).expect(404);
    const kept = await ctx.prisma.resource.findUniqueOrThrow({ where: { id: resource.id } });
    expect(kept.deletedAt).not.toBeNull();
  });
});
