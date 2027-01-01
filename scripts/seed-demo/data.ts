/**
 * What the demo seed creates, as plain data. Nothing here touches the database.
 *
 * Every row the seed makes has an id worked out from a stable key (`demoId`), so a second run
 * finds the same rows and `--remove` knows exactly which rows are the seed's.
 */
import { createHash } from 'node:crypto';
import { ApplicationStatus, Role, StudentStatus } from '../../src/generated/prisma/enums';

/** Every demo account is `demo.<something>@example.com`. */
export const DEMO_EMAIL_PREFIX = 'demo.';
export const DEMO_EMAIL_DOMAIN = 'example.com';
export const demoEmail = (name: string): string =>
  `${DEMO_EMAIL_PREFIX}${name}@${DEMO_EMAIL_DOMAIN}`;

/** A UUID that is always the same for the same key. */
export function demoId(key: string): string {
  const hash = createHash('sha1').update(`i-academy-demo-seed:${key}`).digest();
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join('-');
}

/** A number from 0 up to (not including) 1 that is always the same for the same key. */
export function demoChance(key: string): number {
  return createHash('sha1').update(`chance:${key}`).digest().readUInt32BE(0) / 2 ** 32;
}

export const TIMEZONE = 'Africa/Lagos';

// ── Tracks, cohorts, form ────────────────────────────────────────────────────

export type TrackKey = 'se' | 'da' | 'pd';
export type CohortKey = 'current' | 'past';

export const MILESTONES = ['Foundations', 'Core skills', 'Applied project', 'Capstone'] as const;

export const TRACKS: {
  key: TrackKey;
  name: string;
  courseCode: string;
  courseTitle: string;
  description: string;
  syllabus: { title: string; description: string }[];
  resources: { title: string; description: string; url: string; published: boolean }[];
}[] = [
  {
    key: 'se',
    name: 'Software Engineering (seeded demo)',
    courseCode: 'DEMO-SEED-SE',
    courseTitle: 'Software Engineering',
    description:
      'Demo data. Building and shipping web applications: version control, JavaScript, APIs, databases and testing.',
    syllabus: [
      { title: 'Git and collaboration', description: 'Branches, pull requests and code review.' },
      { title: 'JavaScript fundamentals', description: 'Values, functions, modules and async.' },
      { title: 'APIs and HTTP', description: 'Designing, calling and securing REST APIs.' },
      {
        title: 'Databases and testing',
        description: 'Relational modelling, SQL and automated tests.',
      },
    ],
    resources: [
      {
        title: 'Pro Git (book)',
        description: 'The reference for week 1. Read chapters 1 to 3.',
        url: 'https://git-scm.com/book/en/v2',
        published: true,
      },
      {
        title: 'MDN JavaScript guide',
        description: 'Background reading for the JavaScript weeks.',
        url: 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide',
        published: true,
      },
      {
        title: 'MDN: an overview of HTTP',
        description: 'Read before the APIs session.',
        url: 'https://developer.mozilla.org/en-US/docs/Web/HTTP',
        published: true,
      },
      {
        title: 'PostgreSQL tutorial',
        description: 'Draft: to be published before the databases week.',
        url: 'https://www.postgresql.org/docs/current/tutorial.html',
        published: false,
      },
    ],
  },
  {
    key: 'da',
    name: 'Data Analytics (seeded demo)',
    courseCode: 'DEMO-SEED-DA',
    courseTitle: 'Data Analytics',
    description:
      'Demo data. From spreadsheets to SQL and Python: cleaning, analysing and presenting data.',
    syllabus: [
      { title: 'Spreadsheets to SQL', description: 'Moving from cells to queries.' },
      { title: 'Data cleaning', description: 'Missing values, duplicates and types.' },
      { title: 'Analysis with Python', description: 'Dataframes, grouping and joins.' },
      { title: 'Visualisation and storytelling', description: 'Charts that answer a question.' },
    ],
    resources: [
      {
        title: 'PostgreSQL tutorial',
        description: 'The SQL used in weeks 1 and 2.',
        url: 'https://www.postgresql.org/docs/current/tutorial.html',
        published: true,
      },
      {
        title: 'The Python tutorial',
        description: 'Work through sections 3 to 5 before the Python weeks.',
        url: 'https://docs.python.org/3/tutorial/',
        published: true,
      },
      {
        title: 'Getting started with pandas',
        description: 'Reference for the analysis module.',
        url: 'https://pandas.pydata.org/docs/getting_started/index.html',
        published: true,
      },
    ],
  },
  {
    key: 'pd',
    name: 'Product Design (seeded demo)',
    courseCode: 'DEMO-SEED-PD',
    courseTitle: 'Product Design',
    description:
      'Demo data. Research, wireframes, prototypes and accessible interfaces for digital products.',
    syllabus: [
      { title: 'Design thinking', description: 'Framing problems and understanding users.' },
      { title: 'Wireframing', description: 'Low-fidelity layouts and flows.' },
      { title: 'Prototyping', description: 'Interactive prototypes and usability tests.' },
      { title: 'Accessible interfaces', description: 'Contrast, keyboard use and semantics.' },
    ],
    resources: [
      {
        title: 'Ten usability heuristics',
        description: 'The checklist used in design critiques.',
        url: 'https://www.nngroup.com/articles/ten-usability-heuristics/',
        published: true,
      },
      {
        title: 'Introduction to web accessibility',
        description: 'Required reading for the accessibility module.',
        url: 'https://www.w3.org/WAI/fundamentals/accessibility-intro/',
        published: true,
      },
      {
        title: 'Figma help centre',
        description: 'Where to look when a tool question comes up.',
        url: 'https://help.figma.com/',
        published: true,
      },
    ],
  },
];

export const COHORTS: { key: CohortKey; name: string; description: string }[] = [
  {
    key: 'current',
    name: 'Seeded Demo Cohort (current)',
    description: 'Demo data: a cohort that is running now, six weeks in.',
  },
  {
    key: 'past',
    name: 'Seeded Demo Cohort (completed)',
    description: 'Demo data: a cohort that has finished, with graduates.',
  },
];

export const FORM_NAME = 'Seeded demo application form';

const validation = (required: boolean, maxLength = '', customMessage = '') => ({
  required,
  minLength: '',
  maxLength,
  min: '',
  max: '',
  pattern: '',
  customMessage,
  acceptedFiles: '',
});

/** The three fields the portal builds into every form, then a few ordinary ones. */
export const FORM_FIELDS = [
  {
    id: 'system-first-name',
    type: 'text',
    label: 'First Name',
    placeholder: '',
    helpText: '',
    isSystem: true,
    validation: validation(true, '100', 'Please enter your first name'),
    options: [],
    optionsSource: 'manual',
    order: 0,
    colSpan: 2,
  },
  {
    id: 'system-last-name',
    type: 'text',
    label: 'Last Name',
    placeholder: '',
    helpText: '',
    isSystem: true,
    validation: validation(true, '100', 'Please enter your last name'),
    options: [],
    optionsSource: 'manual',
    order: 1,
    colSpan: 2,
  },
  {
    id: 'system-track',
    type: 'select',
    label: 'Preferred Track',
    placeholder: 'Select a track',
    helpText: '',
    isSystem: true,
    validation: validation(true, '', 'Please select a track'),
    options: [],
    optionsSource: 'manual',
    order: 2,
    colSpan: 4,
  },
  {
    id: 'demo-phone',
    type: 'tel',
    label: 'Phone number',
    placeholder: '',
    helpText: '',
    validation: validation(true),
    options: [],
    optionsSource: 'manual',
    order: 3,
    colSpan: 2,
  },
  {
    id: 'demo-qualification',
    type: 'select',
    label: 'Highest qualification',
    placeholder: 'Select one',
    helpText: '',
    validation: validation(true),
    options: [
      { label: 'Secondary school', value: 'secondary' },
      { label: 'Diploma', value: 'diploma' },
      { label: "Bachelor's degree", value: 'bachelors' },
      { label: "Master's degree", value: 'masters' },
    ],
    optionsSource: 'manual',
    order: 4,
    colSpan: 2,
  },
  {
    id: 'demo-motivation',
    type: 'textarea',
    label: 'Why do you want to join this programme?',
    placeholder: '',
    helpText: 'Two or three sentences.',
    validation: validation(true, '1000'),
    options: [],
    optionsSource: 'manual',
    order: 5,
    colSpan: 4,
  },
] as const;

export const QUALIFICATIONS = ['secondary', 'diploma', 'bachelors', 'masters'] as const;
export const MOTIVATIONS = [
  'I want to move from support work into a technical role and need structured practice.',
  'I have been teaching myself for a year and want to work on real projects with feedback.',
  'My team needs these skills and I would like to lead that work.',
  'I am changing career and this programme matches where I want to be in two years.',
] as const;

// ── People ───────────────────────────────────────────────────────────────────

export interface DemoStaff {
  key: 'superadmin' | 'admin' | 'trainer' | 'tutor' | 'tutor2';
  email: string;
  role: Role;
  firstName: string;
  lastName: string;
  gender: string;
  state: string;
  /** Tutors and trainers only. */
  tutor?: {
    headline: string;
    bio: string;
    yearsExperience: number;
    specialties: string[];
    tracks: { track: TrackKey; role: string }[];
    /** Day of the week (0 = Sunday) and the hours, as minutes from midnight. */
    availability: { dayOfWeek: number; start: number; end: number; note?: string }[];
  };
}

const hours = (from: number, to: number) => ({ start: from * 60, end: to * 60 });

export const STAFF: DemoStaff[] = [
  {
    key: 'superadmin',
    email: demoEmail('superadmin'),
    role: Role.SUPER_ADMIN,
    firstName: 'Adaeze',
    lastName: 'Okonkwo',
    gender: 'Female',
    state: 'Lagos',
  },
  {
    key: 'admin',
    email: demoEmail('admin'),
    role: Role.ADMIN,
    firstName: 'Tunde',
    lastName: 'Bakare',
    gender: 'Male',
    state: 'Lagos',
  },
  {
    key: 'trainer',
    email: demoEmail('trainer'),
    role: Role.TRAINER,
    firstName: 'Ifeoma',
    lastName: 'Nwosu',
    gender: 'Female',
    state: 'Enugu',
    tutor: {
      headline: 'Data analyst and trainer',
      bio: 'Demo account. Eight years in analytics teams; teaches SQL and data cleaning.',
      yearsExperience: 8,
      specialties: ['SQL', 'Data cleaning', 'Python'],
      tracks: [
        { track: 'da', role: 'Lead trainer' },
        { track: 'se', role: 'Trainer' },
      ],
      availability: [
        { dayOfWeek: 2, ...hours(10, 13) },
        { dayOfWeek: 4, ...hours(10, 13), note: 'Office hours after the session' },
      ],
    },
  },
  {
    key: 'tutor',
    email: demoEmail('tutor'),
    role: Role.TUTOR,
    firstName: 'Emeka',
    lastName: 'Obi',
    gender: 'Male',
    state: 'Anambra',
    tutor: {
      headline: 'Full-stack engineer',
      bio: 'Demo account. Builds web applications and mentors junior engineers.',
      yearsExperience: 6,
      specialties: ['JavaScript', 'APIs', 'Testing'],
      tracks: [{ track: 'se', role: 'Lead tutor' }],
      availability: [
        { dayOfWeek: 1, ...hours(9, 12) },
        { dayOfWeek: 2, ...hours(14, 17), note: 'One-to-one reviews' },
        { dayOfWeek: 3, ...hours(9, 12) },
        { dayOfWeek: 5, ...hours(9, 12) },
      ],
    },
  },
  {
    key: 'tutor2',
    email: demoEmail('tutor2'),
    role: Role.TUTOR,
    firstName: 'Halima',
    lastName: 'Yusuf',
    gender: 'Female',
    state: 'Kaduna',
    tutor: {
      headline: 'Product designer',
      bio: 'Demo account. Designs mobile and web products; runs design critiques.',
      yearsExperience: 5,
      specialties: ['Research', 'Prototyping', 'Accessibility'],
      tracks: [
        { track: 'pd', role: 'Lead tutor' },
        { track: 'da', role: 'Assistant tutor' },
      ],
      availability: [
        { dayOfWeek: 1, ...hours(13, 16) },
        { dayOfWeek: 4, ...hours(13, 16) },
      ],
    },
  },
];

export interface DemoStudent {
  n: number;
  email: string;
  firstName: string;
  lastName: string;
  gender: string;
  state: string;
  cohort: CohortKey;
  track: TrackKey;
  status: StudentStatus;
  /** Came through an application, which is linked to the student record. */
  fromApplication: boolean;
  /** Attends fewer than half of their sessions. */
  lowAttendance: boolean;
}

const S = StudentStatus;
type StudentTuple = [
  string,
  string,
  'Female' | 'Male',
  string,
  CohortKey,
  TrackKey,
  StudentStatus,
  ('app' | 'low')?,
];
const STUDENT_ROWS: StudentTuple[] = [
  ['Chidinma', 'Eze', 'Female', 'Lagos', 'current', 'se', S.ENROLLED, 'app'],
  ['Babajide', 'Adeyemi', 'Male', 'Oyo', 'current', 'se', S.ENROLLED, 'app'],
  ['Amina', 'Bello', 'Female', 'Kano', 'current', 'se', S.ENROLLED],
  ['Oluwaseun', 'Ojo', 'Male', 'Ogun', 'current', 'se', S.ENROLLED, 'app'],
  ['Kelechi', 'Nnamdi', 'Male', 'Enugu', 'current', 'se', S.ENROLLED, 'low'],
  ['Fatima', 'Abubakar', 'Female', 'Kaduna', 'current', 'se', S.ENROLLED],
  ['Tamuno', 'George', 'Male', 'Rivers', 'current', 'da', S.ENROLLED, 'app'],
  ['Blessing', 'Okoro', 'Female', 'Edo', 'current', 'da', S.ENROLLED],
  ['Yusuf', 'Garba', 'Male', 'FCT', 'current', 'da', S.ENROLLED, 'low'],
  ['Ngozi', 'Umeh', 'Female', 'Anambra', 'current', 'da', S.ENROLLED, 'app'],
  ['Damilola', 'Fashola', 'Female', 'Lagos', 'current', 'pd', S.ENROLLED],
  ['Ibrahim', 'Sani', 'Male', 'Kano', 'current', 'pd', S.ENROLLED],
  ['Uche', 'Onyeka', 'Male', 'Imo', 'current', 'se', S.ONBOARDING, 'app'],
  ['Zainab', 'Lawal', 'Female', 'Kwara', 'current', 'da', S.ONBOARDING, 'app'],
  ['Efe', 'Oghene', 'Male', 'Delta', 'current', 'pd', S.ONBOARDING_SUBMITTED, 'app'],
  ['Funmilayo', 'Akande', 'Female', 'Osun', 'current', 'da', S.ONBOARDING_ACCEPTED, 'app'],
  ['Chukwudi', 'Agu', 'Male', 'Abia', 'current', 'pd', S.ONBOARDING_ACCEPTED, 'app'],
  ['Hauwa', 'Musa', 'Female', 'Borno', 'current', 'se', S.WITHDRAWN],
  ['Segun', 'Afolabi', 'Male', 'Lagos', 'past', 'se', S.GRADUATED],
  ['Adaobi', 'Ike', 'Female', 'Enugu', 'past', 'se', S.GRADUATED],
  ['Musa', 'Danjuma', 'Male', 'Plateau', 'past', 'da', S.GRADUATED],
  ['Ebiere', 'Dokubo', 'Female', 'Bayelsa', 'past', 'da', S.GRADUATED],
  ['Tolulope', 'Bankole', 'Female', 'Ekiti', 'past', 'pd', S.GRADUATED],
  ['Obinna', 'Chukwu', 'Male', 'Anambra', 'past', 'pd', S.WITHDRAWN],
];

/** `demo.student@example.com` is the first; the rest are `demo.student02` to `demo.student24`. */
export const STUDENTS: DemoStudent[] = STUDENT_ROWS.map(
  ([firstName, lastName, gender, state, cohort, track, status, flag], index) => ({
    n: index + 1,
    email: demoEmail(index === 0 ? 'student' : `student${String(index + 1).padStart(2, '0')}`),
    firstName,
    lastName,
    gender,
    state,
    cohort,
    track,
    status,
    fromApplication: flag === 'app',
    lowAttendance: flag === 'low',
  }),
);

/**
 * The graduate who is given no certificate (Tolulope Bankole, Product Design), so the admin's
 * "issue certificates" screen has someone eligible to show. The other graduates all hold one.
 */
export const UNCERTIFIED_GRADUATE = demoEmail('student23');

export interface DemoApplicant {
  n: number;
  email: string;
  firstName: string;
  lastName: string;
  track: TrackKey;
  status: ApplicationStatus;
  /** How many of the entry test's questions they got right, when they have sat it. */
  entryTestCorrect?: number;
  /** Days ago the application came in. */
  submittedDaysAgo: number;
}

const A = ApplicationStatus;
type ApplicantTuple = [string, string, TrackKey, ApplicationStatus, number, number?];
const APPLICANT_ROWS: ApplicantTuple[] = [
  ['Kunle', 'Adewale', 'se', A.PENDING, 2],
  ['Rukayat', 'Salami', 'da', A.PENDING, 4],
  ['Chiamaka', 'Nwachukwu', 'pd', A.REVIEWING, 9],
  ['Abdullahi', 'Idris', 'se', A.REVIEWING, 11],
  ['Bukola', 'Ogunleye', 'da', A.ASSESSMENT_SCHEDULED, 16],
  ['Ikenna', 'Eze', 'se', A.ASSESSMENT_SCHEDULED, 18],
  ['Maryam', 'Shehu', 'pd', A.ASSESSMENT_SUBMITTED, 24, 5],
  ['Daniel', 'Etim', 'se', A.ASSESSMENT_SUBMITTED, 26, 2],
  ['Folake', 'Odukoya', 'da', A.ADMISSION_OFFERED, 38, 6],
  ['Sunday', 'Akpan', 'pd', A.REJECTED, 45],
];

export const APPLICANTS: DemoApplicant[] = APPLICANT_ROWS.map(
  ([firstName, lastName, track, status, submittedDaysAgo, entryTestCorrect], index) => ({
    n: index + 1,
    email: demoEmail(`applicant${String(index + 1).padStart(2, '0')}`),
    firstName,
    lastName,
    track,
    status,
    submittedDaysAgo,
    entryTestCorrect,
  }),
);

/** Every address the seed may create. `--remove` deletes these accounts and no others. */
export const ALL_DEMO_EMAILS: string[] = [
  ...STAFF.map((person) => person.email),
  ...STUDENTS.map((person) => person.email),
  ...APPLICANTS.map((person) => person.email),
];

/** Fictional numbers in the Nigerian mobile format. */
export const demoPhone = (n: number): string => `+234800555${String(n).padStart(4, '0')}`;

// ── Meetings ─────────────────────────────────────────────────────────────────

export interface DemoMeeting {
  slug: string;
  title: string;
  description: string;
  /** Whole days from today; the session runs 10:00 to 11:30 in Lagos. `0` is "now". */
  day: number;
  track: TrackKey | null;
  organizer: 'admin' | 'trainer' | 'tutor' | 'tutor2';
  /** A finished session where only the first few people were marked. */
  partlyMarked?: boolean;
}

export const MEETINGS: DemoMeeting[] = [
  {
    slug: 'kick-off',
    title: 'Cohort kick-off and orientation',
    description: 'Welcome, programme outline and how the weeks are organised.',
    day: -35,
    track: null,
    organizer: 'admin',
  },
  {
    slug: 'se-week-1',
    title: 'SE week 1: Git and collaboration',
    description: 'Branching, pull requests and reviewing each other’s work.',
    day: -28,
    track: 'se',
    organizer: 'tutor',
  },
  {
    slug: 'da-week-1',
    title: 'DA week 1: Spreadsheets to SQL',
    description: 'From cells and filters to tables and queries.',
    day: -24,
    track: 'da',
    organizer: 'trainer',
  },
  {
    slug: 'se-week-2',
    title: 'SE week 2: JavaScript fundamentals',
    description: 'Functions, modules and asynchronous code.',
    day: -21,
    track: 'se',
    organizer: 'tutor',
  },
  {
    slug: 'pd-week-1',
    title: 'PD week 1: Design thinking',
    description: 'Framing a problem and planning user interviews.',
    day: -17,
    track: 'pd',
    organizer: 'tutor2',
  },
  {
    slug: 'se-week-3',
    title: 'SE week 3: APIs and HTTP',
    description: 'Requests, responses, status codes and a first REST API.',
    day: -14,
    track: 'se',
    organizer: 'tutor',
  },
  {
    slug: 'da-week-2',
    title: 'DA week 2: Data cleaning',
    description: 'Missing values, duplicates and getting types right.',
    day: -10,
    track: 'da',
    organizer: 'trainer',
  },
  {
    slug: 'town-hall',
    title: 'Mid-programme town hall',
    description: 'Progress so far, questions, and what the second half looks like.',
    day: -7,
    track: null,
    organizer: 'admin',
  },
  {
    slug: 'se-week-4',
    title: 'SE week 4: Databases',
    description: 'Modelling data and writing SQL for an application.',
    day: -3,
    track: 'se',
    organizer: 'tutor',
    partlyMarked: true,
  },
  {
    slug: 'se-week-5',
    title: 'SE week 5: Testing',
    description: 'Unit and end-to-end tests, and what is worth testing.',
    day: 0,
    track: 'se',
    organizer: 'tutor',
  },
  {
    slug: 'da-week-3',
    title: 'DA week 3: Analysis with Python',
    description: 'Dataframes, grouping and joining.',
    day: 2,
    track: 'da',
    organizer: 'trainer',
  },
  {
    slug: 'se-week-6',
    title: 'SE week 6: Deployment',
    description: 'Environments, pipelines and shipping safely.',
    day: 4,
    track: 'se',
    organizer: 'tutor',
  },
  {
    slug: 'pd-week-2',
    title: 'PD week 2: Wireframing',
    description: 'Low-fidelity layouts and user flows.',
    day: 7,
    track: 'pd',
    organizer: 'tutor2',
  },
];

// ── Assessments ──────────────────────────────────────────────────────────────

export interface DemoQuestion {
  question: string;
  options: string[];
  /** Index into `options`. */
  correct: number;
  explanation: string;
  topic: string;
}

export const TRACK_TEST_QUESTIONS: DemoQuestion[] = [
  {
    question: 'Which Git command creates a new branch and switches to it?',
    options: ['git branch -d feature', 'git switch -c feature', 'git merge feature', 'git stash'],
    correct: 1,
    explanation: '`git switch -c` creates the branch and checks it out in one step.',
    topic: 'Git and collaboration',
  },
  {
    question: 'What does a pull request let a team do before code is merged?',
    options: [
      'Review and discuss the change',
      'Delete the repository history',
      'Run the code in production',
      'Rename the default branch',
    ],
    correct: 0,
    explanation: 'A pull request is a place to review a change before it is merged.',
    topic: 'Git and collaboration',
  },
  {
    question: 'In JavaScript, what does `const` prevent?',
    options: [
      'Reading the variable',
      'Changing properties of an object it holds',
      'Reassigning the variable',
      'Using the variable inside a function',
    ],
    correct: 2,
    explanation: '`const` stops reassignment; an object it holds can still be changed.',
    topic: 'JavaScript fundamentals',
  },
  {
    question: 'What does an `async` function always return?',
    options: ['A callback', 'A promise', 'An array', 'undefined'],
    correct: 1,
    explanation: 'An async function wraps its result in a promise.',
    topic: 'JavaScript fundamentals',
  },
  {
    question: 'Which HTTP status code means the resource was not found?',
    options: ['200', '301', '404', '500'],
    correct: 2,
    explanation: '404 Not Found.',
    topic: 'APIs and HTTP',
  },
  {
    question: 'Which HTTP method is meant for reading a resource without changing it?',
    options: ['GET', 'POST', 'PUT', 'DELETE'],
    correct: 0,
    explanation: 'GET is safe: it reads and does not change state.',
    topic: 'APIs and HTTP',
  },
  {
    question: 'In SQL, which clause filters rows before they are grouped?',
    options: ['HAVING', 'ORDER BY', 'WHERE', 'LIMIT'],
    correct: 2,
    explanation: 'WHERE filters rows; HAVING filters groups.',
    topic: 'Databases and testing',
  },
  {
    question: 'What is the main purpose of a unit test?',
    options: [
      'To check one small piece of code in isolation',
      'To measure how fast the server is',
      'To deploy the application',
      'To replace code review',
    ],
    correct: 0,
    explanation: 'A unit test checks one unit on its own.',
    topic: 'Databases and testing',
  },
];

export const ENTRY_TEST_QUESTIONS: DemoQuestion[] = [
  {
    question: 'What comes next in the sequence 2, 4, 8, 16?',
    options: ['18', '24', '32', '64'],
    correct: 2,
    explanation: 'Each number is double the one before.',
    topic: 'Numerical reasoning',
  },
  {
    question: 'A class has 40 learners and 25% are absent. How many are present?',
    options: ['10', '25', '30', '35'],
    correct: 2,
    explanation: '25% of 40 is 10, so 30 are present.',
    topic: 'Numerical reasoning',
  },
  {
    question: 'All tutors are staff. Some staff are admins. Which statement must be true?',
    options: [
      'All tutors are admins',
      'Every tutor is a member of staff',
      'No admin is a tutor',
      'All staff are tutors',
    ],
    correct: 1,
    explanation: 'Only the first premise is certain for every tutor.',
    topic: 'Logical reasoning',
  },
  {
    question: 'Which of these is the best description of an algorithm?',
    options: [
      'A type of computer',
      'A step-by-step set of instructions for solving a problem',
      'A programming language',
      'A file that stores data',
    ],
    correct: 1,
    explanation: 'An algorithm is a sequence of steps that solves a problem.',
    topic: 'Computing basics',
  },
  {
    question: 'Which unit is the largest?',
    options: ['Kilobyte', 'Megabyte', 'Gigabyte', 'Byte'],
    correct: 2,
    explanation: 'A gigabyte is about a thousand megabytes.',
    topic: 'Computing basics',
  },
  {
    question: 'You find a mistake in work you have already submitted. What is the best next step?',
    options: [
      'Say nothing',
      'Tell the tutor and send a corrected version',
      'Delete the submission',
      'Blame a teammate',
    ],
    correct: 1,
    explanation: 'Owning and correcting the mistake is what a team needs.',
    topic: 'Working with others',
  },
];

/** Which of the track test's takers did what. The first student is left to sit it themselves. */
export const TRACK_TEST_ATTEMPTS: { student: number; correct: number | 'in-progress' }[] = [
  { student: 2, correct: 8 },
  { student: 3, correct: 7 },
  { student: 4, correct: 6 },
  { student: 6, correct: 4 },
  { student: 5, correct: 'in-progress' },
];
export const TRACK_TEST_PASS_MARK = 70;
export const TRACK_TEST_MINUTES = 45;
export const ENTRY_TEST_PASS_MARK = 50;
export const ENTRY_TEST_MINUTES = 30;
