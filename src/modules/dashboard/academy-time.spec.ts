import { lastHours, lastMonths, localWeek, startOfLocalDay } from './academy-time';

const LAGOS = 'Africa/Lagos';

describe('academy time', () => {
  it('finds local midnight, including in zones offset by half an hour', () => {
    // 23:30 UTC on the 20th is already 00:30 on the 21st in Lagos (UTC+1).
    expect(startOfLocalDay(new Date('2027-01-20T23:30:00Z'), LAGOS).toISOString()).toBe(
      '2027-01-20T23:00:00.000Z',
    );
    expect(startOfLocalDay(new Date('2027-01-20T12:00:00Z'), 'Asia/Kolkata').toISOString()).toBe(
      '2027-01-19T18:30:00.000Z',
    );
  });

  it('runs the week from Monday to Monday, across a clock change', () => {
    // Wednesday 20 January 2027.
    expect(localWeek(new Date('2027-01-20T11:00:00Z'), LAGOS)).toEqual({
      from: new Date('2027-01-17T23:00:00.000Z'),
      to: new Date('2027-01-24T23:00:00.000Z'),
    });
    // A Sunday belongs to the week that began the Monday before.
    expect(localWeek(new Date('2027-01-24T20:00:00Z'), LAGOS).from.toISOString()).toBe(
      '2027-01-17T23:00:00.000Z',
    );
    // London's clocks go forward on Sunday 28 March 2027: that week is an hour short.
    expect(localWeek(new Date('2027-03-24T12:00:00Z'), 'Europe/London')).toEqual({
      from: new Date('2027-03-22T00:00:00.000Z'),
      to: new Date('2027-03-28T23:00:00.000Z'),
    });
  });

  it('lists months and hours oldest first, crossing a year and a day', () => {
    const months = lastMonths(new Date('2027-02-10T12:00:00Z'), LAGOS, 12);
    expect(months).toHaveLength(12);
    expect(months[0]).toEqual({ key: '2026-03', label: 'Mar' });
    expect(months.at(-1)).toEqual({ key: '2027-02', label: 'Feb' });
    // 31 December 23:30 UTC is already January in Lagos.
    expect(lastMonths(new Date('2026-12-31T23:30:00Z'), LAGOS, 1)).toEqual([
      { key: '2027-01', label: 'Jan' },
    ]);

    const hours = lastHours(new Date('2027-01-20T00:10:00Z'), LAGOS, 3);
    expect(hours).toEqual([
      { key: '2027-01-19 23', label: '23:00' },
      { key: '2027-01-20 00', label: '00:00' },
      { key: '2027-01-20 01', label: '01:00' },
    ]);
  });
});
