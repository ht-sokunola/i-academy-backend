import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { portalLinks, type PortalLinks } from '../../common/utils/portal-links';
import type { AppConfig, EmailConfig } from '../../config';
import { CLOCK, Clock } from '../../core/clock/clock';
import type { EntryTest } from '../assessments/distributions.service';
import { EmailOutbox } from '../email/email-outbox.service';

/** The parts of an application every email needs. */
export interface MailedApplication {
  id: string;
  applicantEmail: string;
  firstName: string;
  submittedAt: Date;
  cohort: { name: string; startDate: Date; endDate: Date } | null;
  track: { name: string } | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

const plural = (count: number, word: string) => `${count} ${count === 1 ? word : `${word}s`}`;

/** "45 minutes", "1 hour", "1 hour 30 minutes". */
export function formatDuration(minutes: number): string {
  if (minutes < 60) return plural(minutes, 'minute');
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? plural(hours, 'hour') : `${plural(hours, 'hour')} ${plural(rest, 'minute')}`;
}

/** Whole calendar months from one date to another. */
export function wholeMonths(from: Date, to: Date): number {
  return (
    (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + (to.getUTCMonth() - from.getUTCMonth())
  );
}

/** "Cybersecurity Training Programme", or just "Training Programme" with no track to name. */
export function programmeName(application: { track: { name: string } | null }): string {
  const track = application.track?.name.trim();
  return track ? `${track} Training Programme` : 'Training Programme';
}

// Fixed text written here, never caller input, so it goes into the email unescaped.
const PROCTORED_GUIDANCE = [
  '<li>Ensure your camera and microphone are on and stay on for the whole assessment</li>',
  '<li>The assessment opens in full screen — leaving full screen is recorded</li>',
].join('\n');
const UNPROCTORED_GUIDANCE =
  '<li>This assessment is not proctored — no camera or microphone is required</li>';

/** Queues the emails an application sends as it moves along. Each returns the outbox id. */
@Injectable()
export class ApplicationMailer {
  private readonly links: PortalLinks;
  private readonly timeZone: string;

  constructor(
    private readonly outbox: EmailOutbox,
    @Inject(CLOCK) private readonly clock: Clock,
    config: ConfigService,
  ) {
    this.links = portalLinks(config.getOrThrow<AppConfig>('app').webBaseUrl);
    this.timeZone = config.getOrThrow<EmailConfig>('email').timezone;
  }

  dispatch(ids: readonly string[]): Promise<void> {
    return this.outbox.dispatch(ids);
  }

  trackingUrl(applicationId: string): string {
    return this.links.applicationTracking(applicationId);
  }

  portalUrl(applicationId: string): string {
    return this.links.applicationPortal(applicationId);
  }

  queueReceived(application: MailedApplication, userId: string | null): Promise<string> {
    return this.outbox.enqueue({
      template: 'successful-application',
      to: application.applicantEmail,
      userId,
      subject: 'Application Received - Heirs Tech Academy',
      data: {
        ...this.common(application),
        ApplicationNumber: application.id,
        ApplicationDate: this.date(application.submittedAt),
        ApplicationStatus: 'Pending Review',
        ApplicantEmail: application.applicantEmail,
        ApplicationTrackingUrl: this.trackingUrl(application.id),
      },
    });
  }

  queueAssessmentReady(application: MailedApplication, test: EntryTest): Promise<string> {
    const now = this.clock.now();
    const opensLater = test.availableFrom !== null && test.availableFrom > now;
    const trackName = application.track?.name ?? '';
    const windowSummary = !test.availableUntil
      ? 'You may take this assessment at any time while your application is open.'
      : opensLater
        ? `Your assessment window opens on ${this.dateTime(test.availableFrom!)} and closes on ${this.dateTime(test.availableUntil)}.`
        : `You have ${plural(
            Math.max(0, Math.ceil((test.availableUntil.getTime() - now.getTime()) / DAY_MS)),
            'day',
          )} to complete this assessment — it closes on ${this.dateTime(test.availableUntil)}.`;
    return this.outbox.enqueue({
      template: 'assessment-ready',
      to: application.applicantEmail,
      subject: 'Your Assessment is Ready - Heirs Tech Academy',
      data: {
        ...this.common(application),
        ProgrammeName: programmeName(application),
        // Rows of a table: a missing one is said to be missing, not left blank.
        TrackName: trackName || 'Not chosen yet',
        CohortName: application.cohort?.name ?? 'To be confirmed',
        AssessmentTitle: test.title || `${trackName} Application Assessment`.trim(),
        AssessmentUrl: this.trackingUrl(application.id),
        OpensAt: opensLater ? this.dateTime(test.availableFrom!) : 'Available now',
        ClosesAt: test.availableUntil ? this.dateTime(test.availableUntil) : 'No fixed deadline',
        TimeAllowed: formatDuration(test.timeLimitMinutes),
        QuestionCount: test.questionCount
          ? plural(test.questionCount, 'question')
          : 'Shown when you begin',
        AttemptsAllowed: plural(test.maxAttempts, 'attempt'),
        PassingScore: `${test.passingScore}%`,
        Proctoring: test.isProctored
          ? 'Yes — camera and microphone required'
          : 'No — camera and microphone not required',
        WindowSummary: windowSummary,
      },
      html: { ProctoringGuidance: test.isProctored ? PROCTORED_GUIDANCE : UNPROCTORED_GUIDANCE },
    });
  }

  /** The test is open and closes soon; nothing has been submitted. */
  queueAssessmentReminder(application: MailedApplication, closesAt: Date): Promise<string> {
    const days = Math.max(0, Math.ceil((closesAt.getTime() - this.clock.now().getTime()) / DAY_MS));
    return this.outbox.enqueue({
      template: 'assessment-reminder',
      to: application.applicantEmail,
      subject: 'Reminder: Your Assessment is Still Pending - Heirs Tech Academy',
      data: {
        ...this.common(application),
        ProgrammeName: programmeName(application),
        AssessmentUrl: this.trackingUrl(application.id),
        AssessmentDeadline: this.dateTime(closesAt),
        DaysRemaining: plural(days, 'day'),
      },
    });
  }

  /** The test closed and nothing was submitted. `closedAt` is null when it was closed early. */
  queueAssessmentExpired(application: MailedApplication, closedAt: Date | null): Promise<string> {
    return this.outbox.enqueue({
      template: 'assessment-expired',
      to: application.applicantEmail,
      subject: 'Assessment Deadline Passed - Heirs Tech Academy',
      data: {
        ...this.common(application),
        ProgrammeName: programmeName(application),
        AssessmentDeadline: closedAt ? this.dateTime(closedAt) : 'the published deadline',
      },
    });
  }

  queueAssessmentGraded(
    application: MailedApplication,
    result: {
      correctAnswers: number;
      totalQuestions: number;
      scorePercentage: number;
      passed: boolean;
      passingScore: number;
    },
  ): Promise<string> {
    return this.outbox.enqueue({
      template: 'assessment-graded',
      to: application.applicantEmail,
      subject: 'Your Assessment Results - Heirs Tech Academy',
      data: {
        ...this.common(application),
        ProgrammeName: programmeName(application),
        ResultsPortalUrl: this.trackingUrl(application.id),
        AssessmentScore: `${result.correctAnswers} / ${result.totalQuestions}`,
        AssessmentGrade: `${result.passed ? 'Pass' : 'Fail'} (${result.passingScore}% required)`,
        AssessmentPercentage: String(Math.round(result.scorePercentage)),
      },
    });
  }

  queueAdmissionOffered(
    application: MailedApplication,
    counts: { accepted: number; total: number },
  ): Promise<string> {
    return this.outbox.enqueue({
      template: 'accepted-application',
      to: application.applicantEmail,
      subject: 'Congratulations! Admission Offer - Heirs Tech Academy',
      data: {
        ...this.common(application),
        OfferSummary: application.cohort
          ? `an offer to join ${application.cohort.name} of our ${programmeName(application)}`
          : `an offer to join our ${programmeName(application)}`,
        // The tally is only said when there is one: an application outside a form has none.
        SelectionNote:
          counts.total > 0 && counts.accepted > 0
            ? `You should be very proud of your achievement of being amongst the ${plural(counts.accepted, 'participant')} selected for this cohort out of ${plural(counts.total, 'applicant')}.`
            : 'You should be very proud of this achievement.',
        // Where the offer is accepted or declined: nothing else happens until it is.
        PortalUrl: this.portalUrl(application.id),
      },
    });
  }

  queueRejected(application: MailedApplication): Promise<string> {
    return this.outbox.enqueue({
      template: 'rejected-application',
      to: application.applicantEmail,
      subject: 'Application Update - Heirs Tech Academy',
      data: {
        ...this.common(application),
        ProgrammeName: programmeName(application),
      },
    });
  }

  /** The admission letter, sent when the offer is accepted: what to send in, and where. */
  queueOnboarding(application: MailedApplication, userId: string): Promise<string> {
    return this.outbox.enqueue({
      template: 'onboarding',
      to: application.applicantEmail,
      userId,
      subject: 'Onboarding Details - Welcome to Heirs Tech Academy!',
      data: {
        ...this.common(application),
        ProgrammeName: programmeName(application),
        AdmissionSummary: this.admissionSummary(application),
        OnboardingFormUrl: this.portalUrl(application.id),
      },
    });
  }

  /**
   * Sent when the applicant hands in their onboarding form and documents. It says they were
   * received and will be reviewed, nothing more: the welcome goes out when the student is
   * enrolled, from the students module.
   */
  queueOnboardingReceived(
    application: MailedApplication,
    counts: { documents: number },
  ): Promise<string> {
    return this.outbox.enqueue({
      template: 'onboarding-received',
      to: application.applicantEmail,
      subject: 'Onboarding Documents Received - Heirs Tech Academy',
      data: {
        ...this.common(application),
        ProgrammeName: programmeName(application),
        ReceivedSummary: counts.documents
          ? `your onboarding form and ${plural(counts.documents, 'document')}`
          : 'your onboarding form',
        PortalUrl: this.portalUrl(application.id),
      },
    });
  }

  queueDocumentsRejected(
    application: MailedApplication,
    rejected: { fileName: string; rejectionReason: string | null }[],
  ): Promise<string> {
    return this.outbox.enqueue({
      template: 'document-rejection',
      to: application.applicantEmail,
      subject: 'Documents Require Attention - Heirs Tech Academy Onboarding',
      data: {
        ...this.common(application),
        RejectedDocuments: rejected
          .map((doc) => `- ${doc.fileName}: ${doc.rejectionReason || 'No reason provided'}`)
          .join('\n'),
        PortalUrl: this.portalUrl(application.id),
      },
    });
  }

  private common(application: MailedApplication): Record<string, string> {
    return {
      Name: application.firstName.trim() || 'there',
      Email: application.applicantEmail,
    };
  }

  /**
   * One sentence saying what the applicant was admitted to, built from what the application
   * really has: a track, a cohort and its dates may each be missing, and a sentence with a
   * hole in it is worse than a shorter one.
   */
  private admissionSummary(application: MailedApplication): string {
    const track = application.track?.name.trim();
    const cohort = application.cohort;
    if (!cohort) {
      return track
        ? `You have been admitted into the ${track} track.`
        : 'Your place on the programme has been confirmed.';
    }
    const where = track ? `the ${track} track of ${cohort.name}` : cohort.name;
    const months = wholeMonths(cohort.startDate, cohort.endDate);
    const length = months >= 1 ? ` for ${plural(months, 'month')},` : '';
    return `You have been admitted into ${where}, which runs${length} from ${this.date(cohort.startDate)} to ${this.date(cohort.endDate)}.`;
  }

  private date(value: Date): string {
    return new Intl.DateTimeFormat('en-GB', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: this.timeZone,
    }).format(value);
  }

  private dateTime(value: Date): string {
    return new Intl.DateTimeFormat('en-GB', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZoneName: 'short',
      timeZone: this.timeZone,
    }).format(value);
  }
}
