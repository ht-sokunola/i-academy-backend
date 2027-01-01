import { CohortStatus } from '../../generated/prisma/enums';
import { applicationSpan, CohortDates, overlaps, runSpan } from './cohort-dates';

const NOW = new Date('2027-05-10T09:00:00Z');
const day = (value: string) => new Date(`${value}T00:00:00Z`);
const cohort = (overrides: Partial<CohortDates> = {}): CohortDates => ({
  status: CohortStatus.UPCOMING,
  startDate: day('2027-03-01'),
  endDate: day('2027-09-01'),
  acceptingApplications: false,
  applicationStartAt: null,
  applicationEndAt: null,
  ...overrides,
});

describe('cohort dates', () => {
  it('counts the last day, so the next cohort starts the day after', () => {
    const first = runSpan(cohort(), NOW)!;
    const from = (start: string) =>
      runSpan(cohort({ startDate: day(start), endDate: day('2028-01-01') }), NOW)!;
    expect(overlaps(first, from('2027-09-01'))).toBe(true);
    expect(overlaps(first, from('2027-09-02'))).toBe(false);
  });

  it('holds no dates for a draft, and only past ones for a cohort ended early', () => {
    expect(runSpan(cohort({ status: CohortStatus.DRAFT }), NOW)).toBeNull();
    expect(runSpan(cohort({ status: CohortStatus.COMPLETED }), NOW)).toEqual({
      from: day('2027-03-01').getTime(),
      to: day('2027-05-09').getTime(),
    });
    const notStarted = cohort({ status: CohortStatus.COMPLETED, startDate: day('2027-06-01') });
    expect(runSpan(notStarted, NOW)).toBeNull();
  });

  it('holds an application window that is open or still to come, not one switched off', () => {
    const window = { applicationStartAt: day('2027-05-01'), applicationEndAt: day('2027-06-01') };
    expect(applicationSpan(cohort(window), NOW)).toBeNull();
    expect(applicationSpan(cohort({ ...window, acceptingApplications: true }), NOW)).not.toBeNull();
    const later = { ...window, applicationStartAt: day('2027-05-20') };
    expect(applicationSpan(cohort(later), NOW)).not.toBeNull();
    expect(applicationSpan(cohort({ acceptingApplications: true }), NOW)).toEqual({
      from: -Infinity,
      to: Infinity,
    });
  });
});
