/**
 * Fills a database with demo data so every screen has something to show. Safe to run again:
 * every row has an id worked out from a stable key and is only ever inserted if it is missing,
 * so a second run changes nothing. Dates are set from "now" on the run that creates a row.
 *
 * It writes straight to the tables. It queues no email, calls no meeting provider and no AI.
 */
import { Prisma, PrismaClient } from '../../src/generated/prisma/client';
import {
  ApplicationNoticeKind,
  ApplicationStatus,
  AssessmentAssignmentStatus,
  AssessmentDistributionStatus,
  AssessmentSessionStatus,
  AssessmentStatus,
  AssessmentTargetType,
  AttendanceStatus,
  CertificateStatus,
  CohortStatus,
  EnrollmentStatus,
  ProgressStatus,
  ResourceType,
  Role,
  StudentStatus,
  TrackStatus,
  TutorStatus,
  UserStatus,
} from '../../src/generated/prisma/enums';
import { mark, type MarkableQuestion } from '../../src/modules/assessments/scoring';
import {
  certificateSerial,
  newCertificateCode,
} from '../../src/modules/certificates/certificate-codes';
import { DEFAULT_CERTIFICATE_TITLE } from '../../src/modules/certificates/certificates.dto';
import {
  ALL_DEMO_EMAILS,
  APPLICANTS,
  COHORTS,
  type CohortKey,
  type DemoQuestion,
  demoChance,
  demoEmail,
  demoId,
  demoPhone,
  ENTRY_TEST_MINUTES,
  ENTRY_TEST_PASS_MARK,
  ENTRY_TEST_QUESTIONS,
  FORM_FIELDS,
  FORM_NAME,
  MEETINGS,
  MILESTONES,
  MOTIVATIONS,
  QUALIFICATIONS,
  STAFF,
  STUDENTS,
  TIMEZONE,
  TRACK_TEST_ATTEMPTS,
  TRACK_TEST_MINUTES,
  TRACK_TEST_PASS_MARK,
  TRACK_TEST_QUESTIONS,
  type TrackKey,
  TRACKS,
  UNCERTIFIED_GRADUATE,
} from './data';

const DAY = 86_400_000;
const MINUTE = 60_000;
const SESSION_MINUTES = 90;
/** Joining later than this counts as late (the attendance rules' default). */
const LATE_AFTER_MINUTES = 10;
const TERMS_VERSION = '1.0';

export interface SeedOptions {
  /** The moment dates are measured from. Defaults to the real time. */
  now?: Date;
  /** Called once, and only when at least one demo account has to be created. */
  passwordHash: () => Promise<string>;
}

export interface SeedResult {
  /** Rows inserted by this run, by table. */
  created: Record<string, number>;
  /** Rows that were already there, by table. */
  found: Record<string, number>;
  accountsCreated: number;
  /** What happened to the super admin: one of ours was made or found, or another exists. */
  superAdmin: 'created' | 'found' | 'left-alone';
  accounts: { role: Role; email: string }[];
}

class Tally {
  readonly created: Record<string, number> = {};
  readonly found: Record<string, number> = {};
  add(table: string, wanted: number, inserted: number): void {
    this.created[table] = (this.created[table] ?? 0) + inserted;
    this.found[table] = (this.found[table] ?? 0) + (wanted - inserted);
  }
}

const dayOf = (instant: Date): string =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instant);

const fullName = (person: { firstName: string; lastName: string }) =>
  `${person.firstName} ${person.lastName}`;

const json = (value: unknown) => value as Prisma.InputJsonValue;

export async function seedDemo(prisma: PrismaClient, options: SeedOptions): Promise<SeedResult> {
  const now = options.now ?? new Date();

  // Whoever runs the platform already is left alone; a demo one is made only if there is none.
  const superEmail = demoEmail('superadmin');
  const [otherSuperAdmins, existing] = await Promise.all([
    prisma.user.count({ where: { role: Role.SUPER_ADMIN, email: { not: superEmail } } }),
    prisma.user.findMany({ where: { email: { in: ALL_DEMO_EMAILS } }, select: { email: true } }),
  ]);
  const have = new Set(existing.map((user) => user.email));
  const ownSuperAdmin = have.has(superEmail);
  const staff = STAFF.filter(
    (person) => person.key !== 'superadmin' || ownSuperAdmin || otherSuperAdmins === 0,
  );
  const wantedEmails = [
    ...staff.map((person) => person.email),
    ...STUDENTS.map((person) => person.email),
    ...APPLICANTS.map((person) => person.email),
  ];
  const missing = wantedEmails.filter((email) => !have.has(email));
  // The slow hash stays outside the transaction.
  const passwordHash = missing.length ? await options.passwordHash() : '';

  const tally = new Tally();
  await prisma.$transaction((tx) => write(tx, { now, staff, passwordHash, tally }), {
    maxWait: 15_000,
    timeout: 120_000,
  });

  return {
    created: tally.created,
    found: tally.found,
    accountsCreated: tally.created.users ?? 0,
    superAdmin: ownSuperAdmin ? 'found' : otherSuperAdmins === 0 ? 'created' : 'left-alone',
    accounts: [
      ...staff.map((person) => ({ role: person.role, email: person.email })),
      ...STUDENTS.map((person) => ({ role: Role.STUDENT, email: person.email })),
    ],
  };
}

interface WriteContext {
  now: Date;
  staff: typeof STAFF;
  passwordHash: string;
  tally: Tally;
}

async function write(tx: Prisma.TransactionClient, ctx: WriteContext): Promise<void> {
  const { now, staff, tally } = ctx;
  /** A whole number of days from today, at an hour of the day in UTC (09:00 is 10:00 in Lagos). */
  const at = (days: number, hourUtc = 9, minute = 0): Date =>
    new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + days, hourUtc, minute),
    );
  const plus = (from: Date, minutes: number): Date => new Date(from.getTime() + minutes * MINUTE);

  const trackId = (key: TrackKey) => demoId(`track:${key}`);
  const cohortId = (key: CohortKey) => demoId(`cohort:${key}`);
  const courseId = (key: TrackKey) => demoId(`course:${key}`);
  const formId = demoId('form');

  // ── Accounts ───────────────────────────────────────────────────────────────

  const people = [
    ...staff.map((person) => ({ ...person, status: UserStatus.ACTIVE, phone: null })),
    ...STUDENTS.map((person) => ({
      ...person,
      role: Role.STUDENT,
      status: UserStatus.ACTIVE,
      phone: demoPhone(person.n),
    })),
    // Someone who has applied has an account, but cannot sign in until they are admitted.
    ...APPLICANTS.map((person) => ({
      ...person,
      role: Role.STUDENT,
      status: UserStatus.PENDING,
      phone: demoPhone(100 + person.n),
      gender: null,
      state: null,
    })),
  ];
  const emails = people.map((person) => person.email);
  const already = new Set(
    (await tx.user.findMany({ where: { email: { in: emails } }, select: { email: true } })).map(
      (user) => user.email,
    ),
  );
  const newUsers = people.filter((person) => !already.has(person.email));
  if (newUsers.length && !ctx.passwordHash) {
    throw new Error('A demo account appeared or vanished while the seed was starting. Run again.');
  }
  const insertedUsers = await tx.user.createMany({
    data: newUsers.map((person) => ({
      id: demoId(`user:${person.email}`),
      email: person.email,
      passwordHash: ctx.passwordHash,
      role: person.role,
      status: person.status,
    })),
    skipDuplicates: true,
  });
  tally.add('users', people.length, insertedUsers.count);
  const userIdOf = new Map(
    (
      await tx.user.findMany({
        where: { email: { in: emails } },
        select: { id: true, email: true },
      })
    ).map((user) => [user.email, user.id] as const),
  );
  const uid = (email: string): string => {
    const id = userIdOf.get(email);
    if (!id) throw new Error(`Demo account ${email} is missing.`);
    return id;
  };

  const profiles = await tx.profile.createMany({
    data: people.map((person) => ({
      id: demoId(`profile:${person.email}`),
      userId: uid(person.email),
      firstName: person.firstName,
      lastName: person.lastName,
      phone: person.phone,
      gender: person.gender,
      state: person.state,
      country: 'Nigeria',
    })),
    skipDuplicates: true,
  });
  tally.add('profiles', people.length, profiles.count);

  const staffByKey = new Map(staff.map((person) => [person.key, person]));
  const staffOf = (key: 'admin' | 'trainer' | 'tutor' | 'tutor2') => {
    const person = staffByKey.get(key);
    if (!person) throw new Error(`Demo ${key} is missing.`);
    return { ...person, id: uid(person.email), name: fullName(person) };
  };
  const admin = staffOf('admin');

  // ── Tracks, form, cohorts, courses ─────────────────────────────────────────

  const tracks = await tx.track.createMany({
    data: TRACKS.map((track) => ({
      id: trackId(track.key),
      name: track.name,
      description: track.description,
      syllabus: json(track.syllabus),
      status: TrackStatus.ACTIVE,
    })),
    skipDuplicates: true,
  });
  tally.add('tracks', TRACKS.length, tracks.count);

  const forms = await tx.applicationForm.createMany({
    data: [
      {
        id: formId,
        name: FORM_NAME,
        description: 'Demo data: the form the seeded applications were made on.',
        isActive: true,
        fields: json(FORM_FIELDS),
      },
    ],
    skipDuplicates: true,
  });
  tally.add('application_forms', 1, forms.count);

  const cohortDates: Record<CohortKey, { start: Date; end: Date; opens: Date; closes: Date }> = {
    current: { start: at(-42), end: at(70), opens: at(-100), closes: at(-1) },
    past: { start: at(-290), end: at(-110), opens: at(-350), closes: at(-300) },
  };
  const cohorts = await tx.cohort.createMany({
    data: COHORTS.map((cohort) => ({
      id: cohortId(cohort.key),
      name: cohort.name,
      description: cohort.description,
      instructorName: staffOf('tutor').name,
      startDate: cohortDates[cohort.key].start,
      endDate: cohortDates[cohort.key].end,
      maxStudents: 30,
      status: cohort.key === 'current' ? CohortStatus.ACTIVE : CohortStatus.COMPLETED,
      // Left closed on purpose: the public "apply" page takes whichever active cohort is
      // accepting applications, and this one must not take that place from a real cohort.
      acceptingApplications: false,
      applicationStartAt: cohortDates[cohort.key].opens,
      applicationEndAt: cohortDates[cohort.key].closes,
      entryTestStartAt: cohortDates[cohort.key].opens,
      entryTestEndAt: cohortDates[cohort.key].start,
      applicationFormId: formId,
    })),
    skipDuplicates: true,
  });
  tally.add('cohorts', COHORTS.length, cohorts.count);

  const cohortTracks = await tx.cohortTrack.createMany({
    data: COHORTS.flatMap((cohort) =>
      TRACKS.map((track) => ({
        id: demoId(`cohort-track:${cohort.key}:${track.key}`),
        cohortId: cohortId(cohort.key),
        trackId: trackId(track.key),
        assignedAt: cohortDates[cohort.key].opens,
      })),
    ),
    skipDuplicates: true,
  });
  tally.add('cohort_tracks', COHORTS.length * TRACKS.length, cohortTracks.count);

  const courses = await tx.course.createMany({
    data: TRACKS.map((track) => ({
      id: courseId(track.key),
      code: track.courseCode,
      title: track.courseTitle,
      description: track.description,
      durationWeeks: 16,
      capacity: 30,
    })),
    skipDuplicates: true,
  });
  tally.add('courses', TRACKS.length, courses.count);
  const moduleRows = TRACKS.flatMap((track) =>
    track.syllabus.map((item, index) => ({
      id: demoId(`module:${track.key}:${index}`),
      courseId: courseId(track.key),
      title: item.title,
      order: index + 1,
      summary: item.description,
    })),
  );
  const modules = await tx.courseModule.createMany({ data: moduleRows, skipDuplicates: true });
  tally.add('course_modules', moduleRows.length, modules.count);

  // ── Tutors ─────────────────────────────────────────────────────────────────

  const teachers = staff.filter((person) => person.tutor);
  const tutors = await tx.tutor.createMany({
    data: teachers.map((person) => ({
      id: demoId(`tutor:${person.email}`),
      userId: uid(person.email),
      bio: person.tutor!.bio,
      headline: person.tutor!.headline,
      timezone: TIMEZONE,
      yearsExperience: person.tutor!.yearsExperience,
      status: TutorStatus.ACTIVE,
      specialties: json(person.tutor!.specialties),
    })),
    skipDuplicates: true,
  });
  tally.add('tutors', teachers.length, tutors.count);
  const tutorIdOf = new Map(
    (
      await tx.tutor.findMany({
        where: { userId: { in: teachers.map((person) => uid(person.email)) } },
        select: { id: true, userId: true },
      })
    ).map((tutor) => [tutor.userId, tutor.id] as const),
  );
  const tutorId = (email: string) => tutorIdOf.get(uid(email))!;

  const slots = teachers.flatMap((person) =>
    person.tutor!.availability.map((slot, index) => ({
      id: demoId(`availability:${person.email}:${index}`),
      tutorId: tutorId(person.email),
      dayOfWeek: slot.dayOfWeek,
      startTime: slot.start,
      endTime: slot.end,
      note: slot.note ?? null,
    })),
  );
  const availabilities = await tx.tutorAvailability.createMany({
    data: slots,
    skipDuplicates: true,
  });
  tally.add('tutor_availabilities', slots.length, availabilities.count);

  const teaching = teachers.flatMap((person) =>
    person.tutor!.tracks.map((entry) => ({
      id: demoId(`track-tutor:${person.email}:${entry.track}`),
      trackId: trackId(entry.track),
      tutorId: tutorId(person.email),
      role: entry.role,
      assignedAt: cohortDates.past.opens,
    })),
  );
  const trackTutors = await tx.trackTutor.createMany({ data: teaching, skipDuplicates: true });
  tally.add('track_tutors', teaching.length, trackTutors.count);

  // ── Students and the applications some of them came from ───────────────────

  const studentRows = await tx.student.findMany({
    where: { userId: { in: STUDENTS.map((person) => uid(person.email)) } },
    select: { id: true, userId: true },
  });
  const studentIdOf = new Map(studentRows.map((row) => [row.userId, row.id] as const));
  const sid = (email: string) => studentIdOf.get(uid(email)) ?? demoId(`student:${email}`);
  const applicationId = (email: string) => demoId(`application:${email}`);

  const onboardingStatuses: StudentStatus[] = [
    StudentStatus.ONBOARDING,
    StudentStatus.ONBOARDING_SUBMITTED,
    StudentStatus.ONBOARDING_ACCEPTED,
  ];
  const isOnboarding = (status: StudentStatus) => onboardingStatuses.includes(status);
  const enrolledOn = (student: (typeof STUDENTS)[number]): Date =>
    student.cohort === 'past'
      ? at(-292)
      : isOnboarding(student.status)
        ? at(-12 + (student.n % 5))
        : at(-45 + (student.n % 3));
  const hasContact = (student: (typeof STUDENTS)[number]) =>
    student.cohort === 'current' &&
    student.status !== StudentStatus.ONBOARDING &&
    student.status !== StudentStatus.WITHDRAWN;

  const responsesFor = (
    person: { firstName: string; lastName: string; track: TrackKey; n: number },
    phone: string,
  ) => [
    {
      fieldId: 'system-first-name',
      fieldType: 'text',
      fieldLabel: 'First Name',
      answer: person.firstName,
    },
    {
      fieldId: 'system-last-name',
      fieldType: 'text',
      fieldLabel: 'Last Name',
      answer: person.lastName,
    },
    {
      fieldId: 'system-track',
      fieldType: 'select',
      fieldLabel: 'Preferred Track',
      answer: trackId(person.track),
    },
    { fieldId: 'demo-phone', fieldType: 'tel', fieldLabel: 'Phone number', answer: phone },
    {
      fieldId: 'demo-qualification',
      fieldType: 'select',
      fieldLabel: 'Highest qualification',
      answer: QUALIFICATIONS[person.n % QUALIFICATIONS.length],
    },
    {
      fieldId: 'demo-motivation',
      fieldType: 'textarea',
      fieldLabel: 'Why do you want to join this programme?',
      answer: MOTIVATIONS[person.n % MOTIVATIONS.length],
    },
  ];

  const admitted = STUDENTS.filter((student) => student.fromApplication);
  const applicationRows: Prisma.ApplicationCreateManyInput[] = [
    // An accepted offer stays ADMISSION_ACCEPTED while the student onboards and after.
    ...admitted.map((student) => {
      const accepted = enrolledOn(student);
      const submitted = new Date(accepted.getTime() - (20 + student.n) * DAY);
      const done = student.status !== StudentStatus.ONBOARDING;
      return {
        id: applicationId(student.email),
        applicantEmail: student.email,
        firstName: student.firstName,
        lastName: student.lastName,
        phone: demoPhone(student.n),
        status: ApplicationStatus.ADMISSION_ACCEPTED,
        metadata: json({
          userId: uid(student.email),
          studentId: sid(student.email),
          admissionAcceptedAt: accepted.toISOString(),
          termsAcceptedAt: accepted.toISOString(),
          termsAcceptedVersion: TERMS_VERSION,
          ...(done
            ? {
                onboardingCompleted: true,
                onboardingSubmittedAt: plus(accepted, 2 * 24 * 60).toISOString(),
                emergencyContactCount: 1,
              }
            : {}),
          ...(student.status === StudentStatus.ENROLLED
            ? { documentsApprovedAt: plus(accepted, 4 * 24 * 60).toISOString() }
            : {}),
        }),
        submittedAt: submitted,
        reviewedAt: new Date(submitted.getTime() + 6 * DAY),
        reviewerId: admin.id,
        applicationFormId: formId,
        cohortId: cohortId('current'),
        trackId: trackId(student.track),
        responses: json(responsesFor(student, demoPhone(student.n))),
      };
    }),
    ...APPLICANTS.map((applicant) => {
      const submitted = at(-applicant.submittedDaysAgo, 14, 20);
      const reviewed = applicant.status !== ApplicationStatus.PENDING;
      return {
        id: applicationId(applicant.email),
        applicantEmail: applicant.email,
        firstName: applicant.firstName,
        lastName: applicant.lastName,
        phone: demoPhone(100 + applicant.n),
        status: applicant.status,
        metadata: json({ userId: uid(applicant.email) }),
        submittedAt: submitted,
        reviewedAt: reviewed ? new Date(submitted.getTime() + DAY) : null,
        reviewerId: reviewed ? admin.id : null,
        applicationFormId: formId,
        cohortId: cohortId('current'),
        trackId: trackId(applicant.track),
        responses: json(responsesFor(applicant, demoPhone(100 + applicant.n))),
      };
    }),
  ];
  const applications = await tx.application.createMany({
    data: applicationRows,
    skipDuplicates: true,
  });
  tally.add('applications', applicationRows.length, applications.count);

  const reviewing = APPLICANTS.filter((a) => a.status === ApplicationStatus.REVIEWING);
  const noteRows = reviewing.map((applicant, index) => ({
    id: demoId(`note:${applicant.email}`),
    applicationId: applicationId(applicant.email),
    authorId: admin.id,
    note:
      index === 0
        ? 'Strong motivation. Check the qualification certificate before scheduling the test.'
        : 'Asked for a different track by email; confirm before moving on.',
    createdAt: at(-applicant.submittedDaysAgo + 1, 15),
  }));
  const notes = await tx.applicationNote.createMany({ data: noteRows, skipDuplicates: true });
  tally.add('application_notes', noteRows.length, notes.count);

  // Student numbers follow the real format, `HTA/<year>/<six digits>`, counted up from the
  // highest already given, under the same lock the admissions flow takes.
  const withoutRecord = STUDENTS.filter((student) => !studentIdOf.has(uid(student.email)));
  const numberOf = new Map<string, string>();
  if (withoutRecord.length) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('students:number'))`;
    const next = new Map<string, number>();
    for (const student of withoutRecord) {
      const prefix = `HTA/${enrolledOn(student).getUTCFullYear()}/`;
      if (!next.has(prefix)) {
        const last = await tx.student.findFirst({
          where: { studentNumber: { startsWith: prefix } },
          orderBy: { studentNumber: 'desc' },
          select: { studentNumber: true },
        });
        const previous = last ? Number.parseInt(last.studentNumber.slice(prefix.length), 10) : 0;
        next.set(prefix, (Number.isNaN(previous) ? 0 : previous) + 1);
      }
      const number = next.get(prefix)!;
      next.set(prefix, number + 1);
      numberOf.set(student.email, `${prefix}${String(number).padStart(6, '0')}`);
    }
  }
  const students = await tx.student.createMany({
    data: withoutRecord.map((student) => ({
      id: demoId(`student:${student.email}`),
      userId: uid(student.email),
      studentNumber: numberOf.get(student.email)!,
      enrollmentDate: enrolledOn(student),
      status: student.status,
      cohortId: cohortId(student.cohort),
      trackId: trackId(student.track),
      graduationDate: student.status === StudentStatus.GRADUATED ? cohortDates.past.end : null,
      applicationId: student.fromApplication ? applicationId(student.email) : null,
    })),
    skipDuplicates: true,
  });
  tally.add('students', STUDENTS.length, students.count);

  const contactRows = STUDENTS.filter(hasContact).map((student) => ({
    id: demoId(`contact:${student.email}`),
    studentId: sid(student.email),
    name: `${student.gender === 'Female' ? 'Mr' : 'Mrs'} ${student.lastName}`,
    relationship: 'Parent',
    phone: demoPhone(500 + student.n),
    email: demoEmail(`contact${String(student.n).padStart(2, '0')}`),
    address: `${student.state}, Nigeria`,
  }));
  const contacts = await tx.emergencyContact.createMany({
    data: contactRows,
    skipDuplicates: true,
  });
  tally.add('emergency_contacts', contactRows.length, contacts.count);

  // ── Meetings and who attended ──────────────────────────────────────────────

  const attending = STUDENTS.filter(
    (student) => student.cohort === 'current' && student.status === StudentStatus.ENROLLED,
  );
  /** For each student, the sessions they have a verdict for, to mirror into the course record. */
  const verdicts: { email: string; slug: string; start: Date; end: Date; join: Date | null }[] = [];
  const meetingRows: Prisma.MeetingCreateManyInput[] = [];
  const participantRows: Prisma.MeetingParticipantCreateManyInput[] = [];
  const firstSessionOf = new Map<string, string>();

  for (const meeting of MEETINGS) {
    const organizer = staffOf(meeting.organizer);
    let start = at(meeting.day);
    if (meeting.day === 0) {
      // Under way right now, so it always falls on today whatever the hour.
      start = plus(now, -15);
      if (dayOf(start) !== dayOf(now)) start = now;
    }
    const end = plus(start, SESSION_MINUTES);
    const id = demoId(`meeting:${meeting.slug}`);
    const created = new Date(Math.min(start.getTime() - 7 * DAY, now.getTime()));
    meetingRows.push({
      id,
      title: meeting.title,
      description: meeting.description,
      meetingType: 'scheduled',
      status: 'scheduled',
      startTime: start,
      endTime: end,
      timezone: TIMEZONE,
      // No video service is involved: the link is a placeholder and attendance is by hand.
      provider: 'none',
      providerMeetingId: `demo-seed-${meeting.slug}`,
      joinUrl: `https://example.com/demo-meetings/${meeting.slug}`,
      cohortId: cohortId('current'),
      trackId: meeting.track ? trackId(meeting.track) : null,
      organizerId: organizer.id,
      organizerEmail: organizer.email,
      organizerName: organizer.name,
      createdAt: created,
      updatedAt: created,
    });
    participantRows.push({
      meetingId: id,
      email: organizer.email,
      userId: organizer.id,
      name: organizer.name,
      role: 'organizer',
    });
    const invited = attending.filter(
      (student) => !meeting.track || student.track === meeting.track,
    );
    invited.forEach((student, index) => {
      const key = `${meeting.slug}:${student.n}`;
      let attended: boolean | null = null;
      if (meeting.day < 0 && !(meeting.partlyMarked && index >= 3)) {
        if (student.lowAttendance) {
          // Comes to the first session and then stops.
          if (!firstSessionOf.has(student.email)) firstSessionOf.set(student.email, meeting.slug);
          attended = firstSessionOf.get(student.email) === meeting.slug;
        } else if (student.n === 1) {
          attended = meeting.slug !== 'se-week-2';
        } else {
          attended = demoChance(`absent:${key}`) >= 0.12;
        }
      }
      const join = attended ? plus(start, Math.floor(demoChance(`join:${key}`) * 14)) : null;
      const leave = attended ? plus(end, -Math.floor(demoChance(`leave:${key}`) * 8)) : null;
      participantRows.push({
        meetingId: id,
        email: student.email,
        userId: uid(student.email),
        name: fullName(student),
        role: 'attendee',
        attended,
        joinTime: join,
        leaveTime: leave,
      });
      if (attended !== null)
        verdicts.push({ email: student.email, slug: meeting.slug, start, end, join });
    });
  }
  const meetings = await tx.meeting.createMany({ data: meetingRows, skipDuplicates: true });
  tally.add('meetings', meetingRows.length, meetings.count);
  const participants = await tx.meetingParticipant.createMany({
    data: participantRows,
    skipDuplicates: true,
  });
  tally.add('meeting_participants', participantRows.length, participants.count);

  // ── Course records: enrolments, attendance and progress (what reports read) ─

  const onCourse = STUDENTS.filter((student) => !isOnboarding(student.status));
  const enrollmentId = (email: string) => demoId(`enrollment:${email}`);
  const enrollments = await tx.enrollment.createMany({
    data: onCourse.map((student) => ({
      id: enrollmentId(student.email),
      studentId: sid(student.email),
      courseId: courseId(student.track),
      status:
        student.status === StudentStatus.GRADUATED
          ? EnrollmentStatus.COMPLETED
          : student.status === StudentStatus.WITHDRAWN
            ? EnrollmentStatus.WITHDRAWN
            : EnrollmentStatus.ACTIVE,
      startDate: cohortDates[student.cohort].start,
      completionDate: student.status === StudentStatus.GRADUATED ? cohortDates.past.end : null,
    })),
    skipDuplicates: true,
  });
  tally.add('enrollments', onCourse.length, enrollments.count);

  const attendanceRows: Prisma.AttendanceRecordCreateManyInput[] = verdicts.map((verdict) => {
    const key = `${verdict.slug}:${verdict.email}`;
    const late =
      verdict.join !== null &&
      verdict.join.getTime() - verdict.start.getTime() > LATE_AFTER_MINUTES * MINUTE;
    const excused = verdict.join === null && demoChance(`excused:${key}`) < 0.25;
    return {
      id: demoId(`attendance:${key}`),
      enrollmentId: enrollmentId(verdict.email),
      sessionDate: verdict.start,
      status: verdict.join
        ? late
          ? AttendanceStatus.LATE
          : AttendanceStatus.PRESENT
        : excused
          ? AttendanceStatus.EXCUSED
          : AttendanceStatus.ABSENT,
      notes: excused ? 'Told the tutor in advance.' : null,
      recordedAt: verdict.end,
    };
  });
  for (const student of onCourse) {
    const sessions: { key: string; date: Date; present: boolean }[] = [];
    if (student.cohort === 'past') {
      const total = student.status === StudentStatus.WITHDRAWN ? 4 : 6;
      for (let index = 0; index < total; index++) {
        sessions.push({
          key: `past-${index}`,
          date: at(-283 + index * 28),
          present:
            student.status === StudentStatus.WITHDRAWN
              ? index < 2
              : demoChance(`past:${student.n}:${index}`) >= 0.1,
        });
      }
    } else if (student.status === StudentStatus.WITHDRAWN) {
      sessions.push({ key: 'kick-off', date: at(-35), present: true });
      sessions.push({ key: 'se-week-1', date: at(-28), present: false });
    }
    for (const session of sessions) {
      attendanceRows.push({
        id: demoId(`attendance:${session.key}:${student.email}`),
        enrollmentId: enrollmentId(student.email),
        sessionDate: session.date,
        status: session.present ? AttendanceStatus.PRESENT : AttendanceStatus.ABSENT,
        recordedAt: plus(session.date, SESSION_MINUTES),
      });
    }
  }
  const attendance = await tx.attendanceRecord.createMany({
    data: attendanceRows,
    skipDuplicates: true,
  });
  tally.add('attendance_records', attendanceRows.length, attendance.count);

  const progressRows: Prisma.ProgressSnapshotCreateManyInput[] = onCourse.flatMap((student) => {
    const start = cohortDates[student.cohort].start;
    const done =
      student.status === StudentStatus.GRADUATED
        ? MILESTONES.length
        : student.status === StudentStatus.WITHDRAWN
          ? 1
          : 2;
    return MILESTONES.map((milestone, index) => {
      const chance = demoChance(`score:${student.n}:${index}`);
      const score = Math.round(student.lowAttendance ? 42 + chance * 25 : 58 + chance * 40);
      const underWay = index === done && student.status === StudentStatus.ENROLLED;
      return {
        id: demoId(`progress:${student.email}:${index}`),
        enrollmentId: enrollmentId(student.email),
        milestone,
        status:
          index < done
            ? ProgressStatus.COMPLETED
            : underWay
              ? ProgressStatus.IN_PROGRESS
              : ProgressStatus.NOT_STARTED,
        score: index < done ? score : null,
        recordedAt:
          index < done
            ? new Date(start.getTime() + (index + 1) * (student.cohort === 'past' ? 42 : 14) * DAY)
            : new Date(Math.min(now.getTime(), start.getTime() + 40 * DAY)),
      };
    });
  });
  const progress = await tx.progressSnapshot.createMany({
    data: progressRows,
    skipDuplicates: true,
  });
  tally.add('progress_snapshots', progressRows.length, progress.count);

  // ── Assessments ────────────────────────────────────────────────────────────

  const trackTest = demoId('assessment:track');
  const entryTest = demoId('assessment:entry');
  const trackDistribution = demoId('distribution:track');
  const entryDistribution = demoId('distribution:entry');
  const se = TRACKS[0];

  const isKnowledge = (item: DemoQuestion) => item.topic === 'Computing basics';
  const assessments = await tx.assessment.createMany({
    data: [
      {
        id: trackTest,
        courseType: se.name,
        difficulty: 'beginner',
        questionType: 'multiple_choice',
        candidateLevel: 'beginner',
        focusAreas: se.syllabus.map((item) => item.title),
        variant: 'track',
        numQuestions: TRACK_TEST_QUESTIONS.length,
        estimatedDuration: TRACK_TEST_MINUTES,
        status: AssessmentStatus.READY,
        cohortId: cohortId('current'),
        trackId: trackId('se'),
        createdById: admin.id,
        createdAt: at(-12),
        generatedAt: at(-12),
      },
      {
        id: entryTest,
        courseType: 'Entry assessment (seeded demo)',
        difficulty: 'beginner',
        questionType: 'multiple_choice',
        candidateLevel: 'beginner',
        focusAreas: ['Numerical reasoning', 'Logical reasoning', 'Computing basics'],
        variant: 'application',
        numQuestions: ENTRY_TEST_QUESTIONS.length,
        knowledgeQuestions: ENTRY_TEST_QUESTIONS.filter(isKnowledge).length,
        aptitudeQuestions: ENTRY_TEST_QUESTIONS.filter((item) => !isKnowledge(item)).length,
        estimatedDuration: ENTRY_TEST_MINUTES,
        status: AssessmentStatus.READY,
        cohortId: cohortId('current'),
        trackId: null,
        createdById: admin.id,
        createdAt: at(-99),
        generatedAt: at(-99),
      },
    ],
    skipDuplicates: true,
  });
  tally.add('assessments', 2, assessments.count);

  const questionsOf = (assessment: string, name: string, list: DemoQuestion[]) =>
    list.map((item, index) => ({
      id: demoId(`question:${name}:${index}`),
      assessmentId: assessment,
      key: `q${index + 1}`,
      position: index + 1,
      type: 'multiple_choice',
      question: item.question,
      options: json(item.options),
      correctAnswer: item.options[item.correct],
      explanation: item.explanation,
      difficulty: 'beginner',
      topic: item.topic,
      section: name === 'entry' ? (isKnowledge(item) ? 'track_knowledge' : 'aptitude') : null,
    }));
  const questionRows = [
    ...questionsOf(trackTest, 'track', TRACK_TEST_QUESTIONS),
    ...questionsOf(entryTest, 'entry', ENTRY_TEST_QUESTIONS),
  ];
  const questions = await tx.assessmentQuestion.createMany({
    data: questionRows,
    skipDuplicates: true,
  });
  tally.add('assessment_questions', questionRows.length, questions.count);

  const distributions = await tx.assessmentDistribution.createMany({
    data: [
      {
        id: trackDistribution,
        assessmentId: trackTest,
        title: 'Software Engineering mid-programme test',
        description: 'Covers weeks 1 to 4. Two attempts; the better score counts.',
        targetType: AssessmentTargetType.GROUP,
        cohortId: cohortId('current'),
        trackId: trackId('se'),
        status: AssessmentDistributionStatus.ACTIVE,
        availableFrom: at(-10),
        availableUntil: at(7, 22),
        maxAttempts: 2,
        timeLimitMinutes: TRACK_TEST_MINUTES,
        passingScore: TRACK_TEST_PASS_MARK,
        createdById: admin.id,
        createdAt: at(-11),
        publishedAt: at(-10),
      },
      {
        // Covers every track and stays open for a year. While it is open the worker's repair
        // pass sees an entry test for each track and does not ask the AI to write one.
        id: entryDistribution,
        assessmentId: entryTest,
        title: `Entry assessment - ${COHORTS[0].name}`,
        description: 'Sat by applicants before an admission decision.',
        targetType: AssessmentTargetType.GROUP,
        cohortId: cohortId('current'),
        trackId: null,
        status: AssessmentDistributionStatus.ACTIVE,
        availableFrom: at(-98),
        availableUntil: at(365),
        maxAttempts: 1,
        timeLimitMinutes: ENTRY_TEST_MINUTES,
        passingScore: ENTRY_TEST_PASS_MARK,
        createdById: admin.id,
        createdAt: at(-99),
        publishedAt: at(-98),
      },
    ],
    skipDuplicates: true,
  });
  tally.add('assessment_distributions', 2, distributions.count);

  interface Attempt {
    name: 'track' | 'entry';
    email: string;
    assessmentId: string;
    distributionId: string;
    questions: DemoQuestion[];
    passMark: number;
    minutes: number;
    userId: string | null;
    applicationId: string | null;
    takerName: string;
    assignedAt: Date;
    /** Questions answered correctly, or how far an unfinished attempt has got. */
    correct: number | 'in-progress' | null;
    startedAt: Date;
  }
  const attemptOf = new Map(TRACK_TEST_ATTEMPTS.map((attempt) => [attempt.student, attempt]));
  const attempts: Attempt[] = [
    // Publishing hands the test to every student on the track, whatever their status.
    ...STUDENTS.filter((student) => student.cohort === 'current' && student.track === 'se').map(
      (student): Attempt => ({
        name: 'track',
        email: student.email,
        assessmentId: trackTest,
        distributionId: trackDistribution,
        questions: TRACK_TEST_QUESTIONS,
        passMark: TRACK_TEST_PASS_MARK,
        minutes: TRACK_TEST_MINUTES,
        userId: uid(student.email),
        applicationId: null,
        takerName: fullName(student),
        assignedAt: at(-10),
        correct: attemptOf.get(student.n)?.correct ?? null,
        startedAt:
          attemptOf.get(student.n)?.correct === 'in-progress'
            ? plus(now, -8)
            : at(-9 + (student.n % 5), 16),
      }),
    ),
    ...APPLICANTS.filter((applicant) => applicant.entryTestCorrect !== undefined).map(
      (applicant): Attempt => ({
        name: 'entry',
        email: applicant.email,
        assessmentId: entryTest,
        distributionId: entryDistribution,
        questions: ENTRY_TEST_QUESTIONS,
        passMark: ENTRY_TEST_PASS_MARK,
        minutes: ENTRY_TEST_MINUTES,
        userId: null,
        applicationId: applicationId(applicant.email),
        takerName: fullName(applicant),
        assignedAt: at(-applicant.submittedDaysAgo + 3, 11),
        correct: applicant.entryTestCorrect!,
        startedAt: at(-applicant.submittedDaysAgo + 3, 11),
      }),
    ),
  ];

  const assignmentRows: Prisma.AssessmentAssignmentCreateManyInput[] = [];
  const sessionRows: Prisma.AssessmentSessionCreateManyInput[] = [];
  const scoreRows: Prisma.AssessmentScoreCreateManyInput[] = [];
  for (const attempt of attempts) {
    const assignment = demoId(`assignment:${attempt.name}:${attempt.email}`);
    const session = demoId(`session:${attempt.name}:${attempt.email}`);
    const keys = attempt.questions.map((_, index) => `q${index + 1}`);
    const base = {
      id: assignment,
      distributionId: attempt.distributionId,
      assessmentId: attempt.assessmentId,
      userId: attempt.userId,
      applicationId: attempt.applicationId,
      email: attempt.email,
      name: attempt.takerName,
      assignedAt: attempt.assignedAt,
    };
    if (attempt.correct === null) {
      assignmentRows.push({ ...base, status: AssessmentAssignmentStatus.ASSIGNED });
      continue;
    }
    const sessionBase = {
      id: session,
      assignmentId: assignment,
      assessmentId: attempt.assessmentId,
      distributionId: attempt.distributionId,
      userId: attempt.userId,
      questionOrder: keys,
      timeLimitMinutes: attempt.minutes,
      startedAt: attempt.startedAt,
      expiresAt: plus(attempt.startedAt, attempt.minutes),
    };
    if (attempt.correct === 'in-progress') {
      const answered = Object.fromEntries(
        attempt.questions
          .slice(0, 3)
          .map((item, index) => [keys[index], item.options[item.correct]]),
      );
      assignmentRows.push({
        ...base,
        status: AssessmentAssignmentStatus.IN_PROGRESS,
        attemptsUsed: 1,
        startedAt: attempt.startedAt,
      });
      sessionRows.push({
        ...sessionBase,
        status: AssessmentSessionStatus.IN_PROGRESS,
        answers: json(answered),
        savedAt: plus(attempt.startedAt, 6),
      });
      continue;
    }
    const right = attempt.correct;
    const answers = Object.fromEntries(
      attempt.questions.map((item, index) => [
        keys[index],
        item.options[index < right ? item.correct : (item.correct + 1) % item.options.length],
      ]),
    );
    // Marked by the same function the API uses, so the stored result is a real one.
    const markable: MarkableQuestion[] = attempt.questions.map((item, index) => ({
      key: keys[index],
      type: 'multiple_choice',
      options: item.options,
      correctAnswer: item.options[item.correct],
    }));
    const marked = mark(markable, answers, attempt.passMark);
    const finished = plus(attempt.startedAt, Math.round(attempt.minutes * 0.7));
    assignmentRows.push({
      ...base,
      status: AssessmentAssignmentStatus.COMPLETED,
      attemptsUsed: 1,
      bestScore: marked.scorePercentage,
      latestScore: marked.scorePercentage,
      passed: marked.passed,
      startedAt: attempt.startedAt,
      completedAt: finished,
    });
    sessionRows.push({
      ...sessionBase,
      status: AssessmentSessionStatus.COMPLETED,
      answers: json(answers),
      savedAt: finished,
      completedAt: finished,
    });
    scoreRows.push({
      assessmentId: attempt.assessmentId,
      sessionId: session,
      assignmentId: assignment,
      email: attempt.email,
      totalQuestions: marked.totalQuestions,
      correctAnswers: marked.correctAnswers,
      incorrectAnswers: marked.incorrectAnswers,
      scorePercentage: marked.scorePercentage,
      passed: marked.passed,
      passingScore: attempt.passMark,
      detailedResults: json(marked.results),
      scoredAt: finished,
    });
  }
  const assignments = await tx.assessmentAssignment.createMany({
    data: assignmentRows,
    skipDuplicates: true,
  });
  tally.add('assessment_assignments', assignmentRows.length, assignments.count);
  const sessions = await tx.assessmentSession.createMany({
    data: sessionRows,
    skipDuplicates: true,
  });
  tally.add('assessment_sessions', sessionRows.length, sessions.count);
  const scores = await tx.assessmentScore.createMany({ data: scoreRows, skipDuplicates: true });
  tally.add('assessment_scores', scoreRows.length, scores.count);

  // An applicant whose test was marked has been told, so the worker has nothing left to email.
  const noticeRows = APPLICANTS.filter((applicant) => applicant.entryTestCorrect !== undefined).map(
    (applicant) => ({
      id: demoId(`notice:graded:${applicant.email}`),
      applicationId: applicationId(applicant.email),
      kind: ApplicationNoticeKind.ASSESSMENT_GRADED,
      sentAt: at(-applicant.submittedDaysAgo + 3, 12),
    }),
  );
  const notices = await tx.applicationNotice.createMany({ data: noticeRows, skipDuplicates: true });
  tally.add('application_notices', noticeRows.length, notices.count);

  // ── Resources ──────────────────────────────────────────────────────────────

  const lead: Record<TrackKey, 'tutor' | 'trainer' | 'tutor2'> = {
    se: 'tutor',
    da: 'trainer',
    pd: 'tutor2',
  };
  const resourceRows = TRACKS.flatMap((track) =>
    track.resources.map((resource, index) => ({
      id: demoId(`resource:${track.key}:${index}`),
      title: resource.title,
      description: resource.description,
      type: ResourceType.LINK,
      url: resource.url,
      trackId: trackId(track.key),
      createdById: staffOf(lead[track.key]).id,
      isPublished: resource.published,
      position: index,
      createdAt: at(-40 + index * 7),
    })),
  );
  const resources = await tx.resource.createMany({ data: resourceRows, skipDuplicates: true });
  tally.add('resources', resourceRows.length, resources.count);

  // ── Notifications ──────────────────────────────────────────────────────────

  const cohortInbox = STUDENTS.filter((student) => student.cohort === 'current');
  const teachersInbox = [staffOf('trainer'), staffOf('tutor'), staffOf('tutor2')];
  const messages: {
    key: string;
    title: string;
    message: string;
    type: string;
    priority: string;
    sent: Date | null;
    /** The share of the cohort that has read it; the first student has read only the welcome. */
    read: number;
    to: 'cohort' | 'teachers';
  }[] = [
    {
      key: 'welcome',
      title: 'Welcome to the programme',
      message: 'Your timetable and track resources are now in the portal. See you at kick-off.',
      type: 'announcement',
      priority: 'normal',
      sent: at(-40),
      read: 0.8,
      to: 'cohort',
    },
    {
      key: 'test-open',
      title: 'Mid-programme test is open',
      message: 'Software Engineering students: the mid-programme test is open for the next week.',
      type: 'info',
      priority: 'high',
      sent: at(-10),
      read: 0.5,
      to: 'cohort',
    },
    {
      key: 'attendance',
      title: 'Attendance reminder',
      message:
        'Attendance below 50% puts your place at risk. Speak to your tutor if you need help.',
      type: 'warning',
      priority: 'normal',
      sent: at(-5),
      read: 0.2,
      to: 'cohort',
    },
    {
      key: 'demo-day',
      title: 'Demo day date confirmed',
      message: 'Demo day will be held in the final week. Teams will be announced next week.',
      type: 'announcement',
      priority: 'normal',
      sent: at(-1),
      read: 0,
      to: 'cohort',
    },
    {
      key: 'mark-attendance',
      title: 'Please mark last week’s attendance',
      message: 'One finished session still has people without a mark. Please complete it.',
      type: 'info',
      priority: 'normal',
      sent: at(-2),
      read: 0,
      to: 'teachers',
    },
    {
      key: 'holiday-draft',
      title: 'Holiday schedule',
      message: 'Draft: sessions pause for the public holiday and resume the following Monday.',
      type: 'info',
      priority: 'low',
      sent: null,
      read: 0,
      to: 'cohort',
    },
  ];
  const notificationRows: Prisma.NotificationCreateManyInput[] = [];
  const recipientRows: Prisma.NotificationRecipientCreateManyInput[] = [];
  for (const item of messages) {
    const id = demoId(`notification:${item.key}`);
    const recipients =
      item.to === 'cohort'
        ? cohortInbox.map((student) => ({ userId: uid(student.email), n: student.n }))
        : teachersInbox.map((person, index) => ({ userId: person.id, n: 100 + index }));
    notificationRows.push({
      id,
      title: item.title,
      message: item.message,
      type: item.type,
      priority: item.priority,
      targetAll: false,
      cohortId: item.to === 'cohort' ? cohortId('current') : null,
      targetUserIds: item.to === 'teachers' ? recipients.map((person) => person.userId) : [],
      totalRecipients: item.sent ? recipients.length : 0,
      createdById: admin.id,
      createdAt: item.sent ?? at(-1, 15),
      sentAt: item.sent,
    });
    if (!item.sent) continue;
    const sent = item.sent;
    for (const person of recipients) {
      const read =
        person.n === 1
          ? item.key === 'welcome'
          : demoChance(`read:${item.key}:${person.n}`) < item.read;
      recipientRows.push({
        notificationId: id,
        userId: person.userId,
        deliveredAt: sent,
        readAt: read
          ? plus(sent, 30 + Math.floor(demoChance(`when:${item.key}:${person.n}`) * 600))
          : null,
      });
    }
  }
  const notifications = await tx.notification.createMany({
    data: notificationRows,
    skipDuplicates: true,
  });
  tally.add('notifications', notificationRows.length, notifications.count);
  const recipients = await tx.notificationRecipient.createMany({
    data: recipientRows,
    skipDuplicates: true,
  });
  tally.add('notification_recipients', recipientRows.length, recipients.count);

  // ── Certificates ───────────────────────────────────────────────────────────

  // Issued by the same rules as the certificates service: only to someone who is a graduate
  // now, placed in a cohort and track, with a name to print and no live certificate for that
  // placing; a random code, and a serial from the one sequence real certificates draw on. No
  // email is queued. One graduate is left without, so the "issue" screen has someone to offer.
  const graduates = STUDENTS.filter((student) => student.status === StudentStatus.GRADUATED);
  const toCertify = graduates.filter((student) => student.email !== UNCERTIFIED_GRADUATE);
  const certificateId = (email: string) => demoId(`certificate:${email}`);
  const holders = await tx.student.findMany({
    where: { id: { in: toCertify.map((student) => sid(student.email)) } },
    select: {
      id: true,
      status: true,
      cohortId: true,
      trackId: true,
      cohort: { select: { name: true } },
      track: { select: { name: true } },
      user: { select: { profile: { select: { firstName: true, lastName: true } } } },
      certificates: {
        where: { status: CertificateStatus.ISSUED },
        select: { cohortId: true, trackId: true },
      },
    },
  });
  const issuedBefore = await tx.certificate.findMany({
    where: { id: { in: toCertify.map((student) => certificateId(student.email)) } },
    select: { id: true },
  });
  const holderOf = new Map(holders.map((holder) => [holder.id, holder]));
  const seededBefore = new Set(issuedBefore.map((row) => row.id));
  const issuedAt = plus(cohortDates.past.end, 7 * 24 * 60);
  let certificatesIssued = 0;
  for (const student of toCertify) {
    const id = certificateId(student.email);
    // Seeded on an earlier run (and perhaps revoked since): left exactly as it is.
    if (seededBefore.has(id)) continue;
    const holder = holderOf.get(sid(student.email));
    const name = [holder?.user.profile?.firstName, holder?.user.profile?.lastName]
      .map((part) => part?.trim())
      .filter(Boolean)
      .join(' ');
    if (
      !holder?.cohortId ||
      !holder.trackId ||
      holder.status !== StudentStatus.GRADUATED ||
      !name ||
      holder.certificates.some(
        (live) => live.cohortId === holder.cohortId && live.trackId === holder.trackId,
      )
    ) {
      continue;
    }
    const [{ number }] = await tx.$queryRaw<{ number: bigint }[]>`
      SELECT nextval('certificate_serial_seq') AS number`;
    await tx.certificate.create({
      data: {
        id,
        code: newCertificateCode(),
        serial: certificateSerial(issuedAt, number),
        studentId: holder.id,
        cohortId: holder.cohortId,
        trackId: holder.trackId,
        recipientName: name.slice(0, 200),
        trackName: holder.track?.name ?? '',
        cohortName: holder.cohort?.name ?? '',
        title: DEFAULT_CERTIFICATE_TITLE,
        issuedAt,
        issuedById: admin.id,
      },
    });
    certificatesIssued += 1;
  }
  tally.add('certificates', toCertify.length, certificatesIssued);
}
