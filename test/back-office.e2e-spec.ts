import request from 'supertest';
import { Role } from '../src/generated/prisma/enums';
import {
  auth,
  createTestApp,
  createUser,
  resetState,
  TestContext,
  TestUser,
} from './helpers/test-app';

describe('Back office', () => {
  let ctx: TestContext;
  let superAdmin: TestUser;
  let admin: TestUser;

  beforeAll(async () => {
    ctx = await createTestApp();
  });
  afterAll(async () => ctx.app.close());
  beforeEach(async () => {
    await resetState(ctx);
    superAdmin = await createUser(ctx, Role.SUPER_ADMIN);
    admin = await createUser(ctx, Role.ADMIN);
  });

  const api = () => request(ctx.http);

  describe('role permissions', () => {
    it('is for the super admin only', async () => {
      await api().get('/api/v1/role-permissions').set(auth(admin.token)).expect(403);
      await api().get('/api/v1/role-permissions/meta').set(auth(admin.token)).expect(403);
      await api()
        .put('/api/v1/role-permissions')
        .set(auth(admin.token))
        .send({ mappings: { ADMIN: ['full_access'] } })
        .expect(403);
    });

    it('returns the defaults until something is saved, and the catalogue', async () => {
      const res = await api()
        .get('/api/v1/role-permissions')
        .set(auth(superAdmin.token))
        .expect(200);
      expect(res.body.data.STUDENT).toEqual([
        'view_own_progress',
        'download_certificates',
        'enroll_programs',
      ]);
      expect(res.body.data.SUPER_ADMIN).toContain('full_access');
      const meta = await api()
        .get('/api/v1/role-permissions/meta')
        .set(auth(superAdmin.token))
        .expect(200);
      expect(meta.body.data.categories.map((c: { name: string }) => c.name)).toEqual([
        'Academic',
        'Content & Programs',
        'User Management',
        'Administration',
        'System',
      ]);
    });

    it('replaces the roles given and leaves the others as saved', async () => {
      await api()
        .put('/api/v1/role-permissions')
        .set(auth(superAdmin.token))
        .send({
          mappings: {
            SUPER_ADMIN: ['full_access'],
            ADMIN: ['manage_cohorts', 'manage_cohorts', 'view_cohorts'],
          },
        })
        .expect(200);
      const res = await api()
        .put('/api/v1/role-permissions')
        .set(auth(superAdmin.token))
        .send({ mappings: { TUTOR: ['view_cohorts'] } })
        .expect(200);
      expect(res.body.data).toEqual({
        SUPER_ADMIN: ['full_access'],
        ADMIN: ['manage_cohorts', 'view_cohorts'],
        TUTOR: ['view_cohorts'],
      });
    });

    it('rejects an unknown role or permission and a super admin without full access', async () => {
      const put = (mappings: unknown) =>
        api().put('/api/v1/role-permissions').set(auth(superAdmin.token)).send({ mappings });
      expect((await put({ WIZARD: ['view_cohorts'] })).status).toBe(400);
      expect((await put({ ADMIN: ['fly'] })).body.message).toBe(
        'Invalid permission "fly" for role "ADMIN"',
      );
      expect((await put({ SUPER_ADMIN: ['view_cohorts'] })).body.message).toBe(
        'SUPER_ADMIN must always have full_access permission',
      );
      expect((await put({ ADMIN: 'view_cohorts' })).status).toBe(400);
      expect((await put(undefined)).status).toBe(400);
      expect(await ctx.prisma.rolePermission.count()).toBe(0);
    });
  });

  describe('audit log', () => {
    it('is not for anyone signed out (admins read a narrower view: see insights.e2e-spec)', async () => {
      await api().get('/api/v1/audit-logs').expect(401);
      await api().get('/api/v1/audit-logs').set(auth(admin.token)).expect(200);
    });

    it('lists entries newest first with outcome counts, and filters them', async () => {
      const at = (minutes: number) =>
        new Date(Date.parse('2027-01-10T10:00:00Z') + minutes * 60_000);
      await ctx.prisma.auditLog.deleteMany();
      await ctx.prisma.auditLog.createMany({
        data: [
          {
            method: 'POST',
            path: '/api/v1/users',
            statusCode: 201,
            userId: admin.id,
            createdAt: at(1),
          },
          {
            method: 'PATCH',
            path: '/api/v1/users/x/status',
            statusCode: 403,
            userId: admin.id,
            createdAt: at(2),
          },
          { method: 'POST', path: '/api/v1/auth/login', statusCode: 401, createdAt: at(3) },
          {
            method: 'DELETE',
            path: '/api/v1/cohorts/y',
            statusCode: 500,
            userId: superAdmin.id,
            createdAt: at(4),
          },
        ],
      });
      const get = (query: string) =>
        api().get(`/api/v1/audit-logs${query}`).set(auth(superAdmin.token));

      const all = await get('').expect(200);
      expect(all.body.data.map((l: { statusCode: number }) => l.statusCode)).toEqual([
        500, 401, 403, 201,
      ]);
      expect(all.body.pagination).toEqual({ page: 1, limit: 50, total: 4, totalPages: 1 });
      expect(all.body.counts).toEqual({ total: 4, success: 1, clientErrors: 2, serverErrors: 1 });

      const errors = await get('?statusMin=400&statusMax=500').expect(200);
      expect(errors.body.pagination.total).toBe(2);
      // Counts still describe every outcome for the other filters.
      expect(errors.body.counts).toMatchObject({ success: 1, serverErrors: 1 });

      const byUser = await get(`?userId=${admin.id}&method=post`).expect(200);
      expect(byUser.body.data).toHaveLength(1);
      expect(byUser.body.data[0].path).toBe('/api/v1/users');

      const byPath = await get('?path=cohorts').expect(200);
      expect(byPath.body.pagination.total).toBe(1);

      const byDate = await get(
        `?startDate=${at(2).toISOString()}&endDate=${at(3).toISOString()}`,
      ).expect(200);
      expect(byDate.body.pagination.total).toBe(2);

      await get('?startDate=yesterday').expect(400);
      await get('?userId=nope').expect(400);
      await get('?limit=101').expect(400);
    });
  });
});
