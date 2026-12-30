import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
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
  private readonly webBaseUrl: string;
  private readonly timeZone: string;

  constructor(
    private readonly outbox: EmailOutbox,
    @Inject(CLOCK) private readonly clock: Clock,
    config: ConfigService,
  ) {
    this.webBaseUrl = config.getOrThrow<AppConfig>('app').webBaseUrl;
    this.timeZone = config.getOrThrow<EmailConfig>('email').timezone;
  }

  dispatch(ids: readonly string[]): Promise<void> {
    return this.outbox.dispatch(ids);
  }

  trackingUrl(applicationId: string): string {
    return `${this.webBaseUrl}/application/tracking/${applicationId}`;
  }

  portalUrl(applicationId: string): string {
    return `${this.webBaseUrl}/application/portal/${applicationId}`;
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
        ? `Your assessment window opens on ${this.date(test.availableFrom!)} and closes on ${this.date(test.availableUntil)}.`
        : `You have ${plural(
            Math.max(0, Math.ceil((test.availableUntil.getTime() - now.getTime()) / DAY_MS)),
            'day',
          )} to complete this assessment — it closes on ${this.date(test.availableUntil)}.`;
    return this.outbox.enqueue({
      template: 'assessment-ready',
      to: application.applicantEmail,
      subject: 'Your Assessment is Ready - Heirs Tech Academy',
      data: {
        ...this.common(application),
        TrackName: trackName,
        CohortName: application.cohort?.name ?? '',
        AssessmentTitle: test.title || `${trackName} Application Assessment`,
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
        TrackName: application.track?.name ?? '',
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
        TrackName: application.track?.name ?? '',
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
        TrackName: application.track?.name ?? '',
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
        Year: this.cohortYear(application),
        TrackName: application.track?.name ?? '',
        CohortName: application.cohort?.name ?? '',
        AcceptedApplicants: String(counts.accepted),
        TotalApplicants: String(counts.total),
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
        TrackName: application.track?.name ?? '',
        SelectedTrack: application.cohort?.name ?? '',
      },
    });
  }

  queueOnboarding(application: MailedApplication, userId: string): Promise<string> {
    const cohortName = application.cohort?.name ?? '';
    return this.outbox.enqueue({
      template: 'onboarding',
      to: application.applicantEmail,
      userId,
      subject: 'Onboarding Details - Welcome to Heirs Tech Academy!',
      data: {
        ...this.common(application),
        ...this.cohortDates(application),
        Year: this.cohortYear(application),
        TrackName: application.track?.name ?? cohortName,
        CohortName: cohortName,
        ApplicantTrack: cohortName,
        OnboardingDeadline: '',
        OnboardingFormUrl: this.portalUrl(application.id),
        OrientationDate: '',
        OrientationTime: '',
      },
    });
  }

  queueOnboardingComplete(application: MailedApplication): Promise<string> {
    const cohortName = application.cohort?.name ?? '';
    const trackName = application.track?.name ?? cohortName;
    return this.outbox.enqueue({
      template: 'onboarding-complete',
      to: application.applicantEmail,
      subject: 'Onboarding Complete - Welcome to Heirs Tech Academy!',
      data: {
        ...this.common(application),
        ...this.cohortDates(application),
        Year: this.cohortYear(application),
        TrackName: trackName,
        CohortName: cohortName,
        ApplicantTrack: trackName,
        OrientationDate: '',
        LoginUrl: `${this.webBaseUrl}/login`,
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

  private cohortYear(application: MailedApplication): string {
    return application.cohort ? String(application.cohort.startDate.getUTCFullYear()) : '';
  }

  private cohortDates(application: MailedApplication): Record<string, string> {
    const cohort = application.cohort;
    if (!cohort) return { CohortStartDate: '', CohortEndDate: '', CohortDuration: '' };
    const months =
      (cohort.endDate.getUTCFullYear() - cohort.startDate.getUTCFullYear()) * 12 +
      (cohort.endDate.getUTCMonth() - cohort.startDate.getUTCMonth());
    return {
      CohortStartDate: this.date(cohort.startDate),
      CohortEndDate: this.date(cohort.endDate),
      CohortDuration: String(months),
    };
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
