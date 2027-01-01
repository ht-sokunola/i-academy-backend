import type { ConfigService } from '@nestjs/config';
import { emailFaults } from '../../../test/helpers/email-slots';
import type { EmailOutbox, OutboxMessage } from '../email/email-outbox.service';
import { ApplicationMailer, type MailedApplication } from './application-mailer.service';

const NOW = new Date('2027-01-20T11:00:00Z');

/** A mailer whose outbox only remembers what it was given. */
function mailer() {
  const sent: OutboxMessage[] = [];
  const outbox = {
    enqueue: (message: OutboxMessage) => {
      sent.push(message);
      return Promise.resolve('id');
    },
  } as unknown as EmailOutbox;
  const config = {
    getOrThrow: (key: string) =>
      key === 'app' ? { webBaseUrl: 'https://portal.test' } : { timezone: 'Africa/Lagos' },
  } as unknown as ConfigService;
  return { mailer: new ApplicationMailer(outbox, { now: () => NOW }, config), sent };
}

const full: MailedApplication = {
  id: '0190a000-0000-7000-8000-000000000001',
  applicantEmail: 'ada@example.com',
  firstName: 'Ada',
  submittedAt: new Date('2027-01-10T09:00:00Z'),
  cohort: {
    name: 'Cohort 7',
    startDate: new Date('2027-03-01T00:00:00Z'),
    endDate: new Date('2027-09-01T00:00:00Z'),
  },
  track: { name: 'Cybersecurity' },
};
/** An application an admin made by hand can lack a track, and an old one its cohort. */
const noTrack: MailedApplication = { ...full, track: null };
const bare: MailedApplication = { ...full, track: null, cohort: null, firstName: ' ' };

const test = {
  distributionId: '0190a000-0000-7000-8000-000000000002',
  title: 'Entry test',
  availableFrom: new Date('2027-01-19T08:00:00Z'),
  availableUntil: new Date('2027-01-30T08:00:00Z'),
  timeLimitMinutes: 60,
  maxAttempts: 1,
  passingScore: 50,
  isProctored: true,
  questionCount: 20,
};

describe('ApplicationMailer', () => {
  it('writes the admission letter around what the application has, never around a gap', async () => {
    const { mailer: m, sent } = mailer();
    await m.queueOnboarding(full, 'user');
    await m.queueOnboarding(noTrack, 'user');
    await m.queueOnboarding(bare, 'user');
    expect(sent.map((message) => message.data.AdmissionSummary)).toEqual([
      'You have been admitted into the Cybersecurity track of Cohort 7, which runs for 6 months, from 1 March 2027 to 1 September 2027.',
      'You have been admitted into Cohort 7, which runs for 6 months, from 1 March 2027 to 1 September 2027.',
      'Your place on the programme has been confirmed.',
    ]);
    // The track slot holds the track, and falls back to no name at all, never the cohort's.
    expect(sent.map((message) => message.data.ProgrammeName)).toEqual([
      'Cybersecurity Training Programme',
      'Training Programme',
      'Training Programme',
    ]);
    expect(JSON.stringify(sent[0].data)).not.toContain('OrientationDate');
    expect(sent[0].data.OnboardingFormUrl).toBe(
      'https://portal.test/application/portal/0190a000-0000-7000-8000-000000000001',
    );
    for (const message of sent) expect(emailFaults(message.template, message)).toEqual([]);
  });

  it('says a short cohort’s dates without a "0 months"', async () => {
    const { mailer: m, sent } = mailer();
    await m.queueOnboarding(
      { ...full, cohort: { ...full.cohort!, endDate: new Date('2027-03-20T00:00:00Z') } },
      'user',
    );
    expect(sent[0].data.AdmissionSummary).toBe(
      'You have been admitted into the Cybersecurity track of Cohort 7, which runs from 1 March 2027 to 20 March 2027.',
    );
  });

  it('acknowledges onboarding documents as received, not as accepted', async () => {
    const { mailer: m, sent } = mailer();
    await m.queueOnboardingReceived(full, { documents: 3 });
    await m.queueOnboardingReceived(bare, { documents: 1 });
    await m.queueOnboardingReceived(bare, { documents: 0 });
    expect(sent.map((message) => message.data.ReceivedSummary)).toEqual([
      'your onboarding form and 3 documents',
      'your onboarding form and 1 document',
      'your onboarding form',
    ]);
    expect(sent[0]).toMatchObject({
      template: 'onboarding-received',
      subject: 'Onboarding Documents Received - Heirs Tech Academy',
    });
    expect(sent[0].subject).not.toMatch(/complete|welcome/i);
    expect(sent[0].data.PortalUrl).toBe(
      'https://portal.test/application/portal/0190a000-0000-7000-8000-000000000001',
    );
    for (const message of sent) expect(emailFaults(message.template, message)).toEqual([]);
  });

  it('leaves no empty slot in any email, with or without a track and a cohort', async () => {
    for (const application of [full, noTrack, bare]) {
      const { mailer: m, sent } = mailer();
      await m.queueReceived(application, 'user');
      await m.queueAssessmentReady(application, test);
      await m.queueAssessmentReady(application, { ...test, availableUntil: null, title: '' });
      await m.queueAssessmentReminder(application, test.availableUntil);
      await m.queueAssessmentExpired(application, test.availableUntil);
      await m.queueAssessmentExpired(application, null);
      await m.queueAssessmentGraded(application, {
        correctAnswers: 12,
        totalQuestions: 20,
        scorePercentage: 60,
        passed: true,
        passingScore: 50,
      });
      await m.queueAdmissionOffered(application, { accepted: 3, total: 40 });
      await m.queueRejected(application);
      await m.queueOnboarding(application, 'user');
      await m.queueOnboardingReceived(application, { documents: 2 });
      await m.queueDocumentsRejected(application, [
        { fileName: 'ada-obi_passport.pdf', rejectionReason: 'Unreadable' },
      ]);
      expect(sent).toHaveLength(12);
      for (const message of sent) {
        expect({
          template: message.template,
          faults: emailFaults(message.template, message),
        }).toEqual({ template: message.template, faults: [] });
      }
    }
  });
});
