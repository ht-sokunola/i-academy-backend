import request from 'supertest';
import { newId } from '../src/common/utils/id.util';
import { CohortStatus, ResourceType, Role, TrackStatus } from '../src/generated/prisma/enums';
import {
  auth,
  createTestApp,
  createUser,
  resetState,
  TestContext,
  TestUser,
} from './helpers/test-app';

/** Every list takes `?sort=&order=`, on the columns it names and no others. */
describe('Sorting lists', () => {
  let ctx: TestContext;
  let superAdmin: TestUser;

  beforeAll(async () => {
    ctx = await createTestApp();
  });
  afterAll(async () => ctx.app.close());
  beforeEach(async () => {
    await resetState(ctx);
    superAdmin = await createUser(ctx, Role.SUPER_ADMIN);
  });

  const get = (path: string) => request(ctx.http).get(`/api/v1${path}`).set(auth(superAdmin.token));
  const names = async (path: string) => {
    const response = await get(path).expect(200);
    const { data } = response.body as { data: Array<{ name: string }> };
    return data.map((row) => row.name);
  };

  const track = (name: string, status: TrackStatus = TrackStatus.ACTIVE, description = 'x') =>
    ctx.prisma.track.create({ data: { name, description, syllabus: [], status } });
  const cohort = (name: string, startDate: string, status: CohortStatus) =>
    ctx.prisma.cohort.create({
      data: {
        name,
        description: 'x',
        startDate: new Date(startDate),
        endDate: new Date('2028-09-01'),
        maxStudents: 30,
        status,
      },
    });

  it('sorts cohorts by the column asked for, and filters by status at the same time', async () => {
    await cohort('B', '2027-03-01', CohortStatus.COMPLETED);
    await cohort('A', '2027-05-01', CohortStatus.COMPLETED);
    await cohort('C', '2027-01-01', CohortStatus.UPCOMING);

    expect(await names('/cohorts?sort=name')).toEqual(['A', 'B', 'C']);
    expect(await names('/cohorts?sort=startDate&order=desc')).toEqual(['A', 'B', 'C']);
    expect(await names('/cohorts?sort=startDate&status=COMPLETED')).toEqual(['B', 'A']);
  });

  it('pages through a sorted list without repeating a row', async () => {
    for (const name of ['D', 'B', 'A', 'C']) await track(name);
    expect(await names('/tracks?sort=status&limit=2&page=1')).toHaveLength(2);
    const both = [
      ...(await names('/tracks?sort=status&limit=2&page=1')),
      ...(await names('/tracks?sort=status&limit=2&page=2')),
    ];
    expect([...both].sort()).toEqual(['A', 'B', 'C', 'D']);
  });

  it('searches tracks by name or description, whatever the case', async () => {
    await track('Networks');
    await track('Cloud', TrackStatus.ARCHIVED, 'Virtual networks and storage');
    await track('Security');

    expect(await names('/tracks?search=NETWORK&sort=name')).toEqual(['Cloud', 'Networks']);
    expect(await names('/tracks?search=network&status=ARCHIVED')).toEqual(['Cloud']);
  });

  it('sorts resources and assessments by the column asked for', async () => {
    const { id: trackId } = await track('Cloud');
    await ctx.prisma.resource.createMany({
      data: ['Beta', 'Alpha'].map((title) => ({
        title,
        type: ResourceType.LINK,
        url: 'https://example.com',
        trackId,
        createdById: superAdmin.id,
      })),
    });
    await ctx.prisma.assessment.createMany({
      data: [10, 20].map((numQuestions) => ({
        id: newId(),
        courseType: 'Cloud',
        difficulty: 'beginner',
        questionType: 'mixed',
        focusAreas: [],
        variant: 'track',
        numQuestions,
        estimatedDuration: 30,
      })),
    });
    const resources = await get('/resources?sort=title').expect(200);
    const titles = (resources.body as { data: Array<{ title: string }> }).data;
    expect(titles.map((row) => row.title)).toEqual(['Alpha', 'Beta']);
    const assessments = await get('/assessments?sort=num_questions&order=desc').expect(200);
    const sizes = (assessments.body as { data: { assessments: Array<{ num_questions: number }> } })
      .data.assessments;
    expect(sizes.map((row) => row.num_questions)).toEqual([20, 10]);
  });

  it.each([
    ['/cohorts', ['name', 'startDate', 'endDate', 'status', 'students', 'tracks']],
    ['/tracks', ['name', 'createdAt', 'status', 'tutors', 'cohorts']],
    ['/application-forms', ['name', 'createdAt', 'status', 'applications']],
    ['/tutors', ['name', 'yearsExperience', 'status', 'createdAt']],
    ['/users', ['name', 'role', 'status', 'createdAt', 'lastLogin']],
    ['/students', ['name', 'studentNumber', 'cohort', 'track', 'status', 'enrollmentDate']],
    ['/applications', ['name', 'track', 'status', 'submittedAt']],
    ['/certificates', ['recipientName', 'trackName', 'cohortName', 'serial', 'issuedAt', 'status']],
    ['/resources', ['title', 'type', 'track', 'isPublished', 'createdAt']],
    ['/meetings', ['title', 'start_time', 'organizer_name', 'participants']],
    [
      '/assessments',
      [
        'course_type',
        'difficulty',
        'estimated_duration',
        'question_type',
        'num_questions',
        'created_at',
      ],
    ],
  ])('%s takes each of its columns in both directions, and no other', async (path, columns) => {
    for (const column of columns) {
      await get(`${path}?sort=${column}`).expect(200);
      await get(`${path}?sort=${column}&order=desc`).expect(200);
    }
    await get(`${path}?sort=passwordHash`).expect(400);
  });
});
