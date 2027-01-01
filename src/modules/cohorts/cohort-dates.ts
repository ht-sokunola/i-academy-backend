import { CohortStatus } from '../../generated/prisma/enums';

const DAY_MS = 24 * 60 * 60 * 1000;

/** The dates of a cohort that no other cohort may share. */
export interface CohortDates {
  status: CohortStatus;
  startDate: Date;
  endDate: Date;
  acceptingApplications: boolean;
  applicationStartAt: Date | null;
  applicationEndAt: Date | null;
}

/** First and last day, both included, in milliseconds. Open-ended ones reach infinity. */
export interface Span {
  from: number;
  to: number;
}

export function startOfDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

/** When applications stop: once the closing day is over, not as it starts. */
export const applicationsCloseAt = (lastDay: Date): Date =>
  new Date(startOfDay(lastDay).getTime() + DAY_MS);

/**
 * The days a cohort runs. A draft holds none until it leaves draft. A completed cohort keeps the
 * days it has had, so one ended early gives the rest back.
 */
export function runSpan(cohort: CohortDates, now: Date): Span | null {
  if (cohort.status === CohortStatus.DRAFT) return null;
  const from = startOfDay(cohort.startDate).getTime();
  const end = startOfDay(cohort.endDate).getTime();
  const to =
    cohort.status === CohortStatus.COMPLETED
      ? Math.min(end, startOfDay(now).getTime() - DAY_MS)
      : end;
  return to < from ? null : { from, to };
}

/**
 * The days a cohort takes applications: its window while applications are on, or a window still
 * to come. Applications switched off part way through hold nothing.
 */
export function applicationSpan(cohort: CohortDates, now: Date): Span | null {
  if (cohort.status === CohortStatus.DRAFT || cohort.status === CohortStatus.COMPLETED) return null;
  const { applicationStartAt: start, applicationEndAt: end } = cohort;
  const planned = start !== null && end !== null && start > now;
  if (!cohort.acceptingApplications && !planned) return null;
  return {
    from: start ? startOfDay(start).getTime() : -Infinity,
    to: end ? startOfDay(end).getTime() : Infinity,
  };
}

export const overlaps = (a: Span, b: Span): boolean => a.from <= b.to && b.from <= a.to;

export const sameSpan = (a: Span | null, b: Span | null): boolean =>
  a?.from === b?.from && a?.to === b?.to;
