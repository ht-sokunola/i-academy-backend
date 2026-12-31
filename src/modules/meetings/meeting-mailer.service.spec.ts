import { formatMeetingTime, formatTimeZone } from './meeting-mailer.service';

describe('meeting email times', () => {
  const start = new Date('2027-01-21T09:00:00.000Z');

  it('shows the time on the meeting’s own clock', () => {
    const end = new Date('2027-01-21T10:30:00.000Z');
    expect(formatMeetingTime(start, end, 'Africa/Lagos')).toBe(
      'Thursday 21 January 2027, 10:00 to 11:30',
    );
    expect(formatMeetingTime(start, end, 'America/New_York')).toBe(
      'Thursday 21 January 2027, 04:00 to 05:30',
    );
    expect(formatTimeZone(start, 'Africa/Lagos')).toBe('Africa/Lagos (GMT+1)');
    expect(formatTimeZone(start, 'UTC')).toBe('UTC');
  });

  it('names both days when a meeting runs past midnight there', () => {
    const late = new Date('2027-01-21T22:30:00.000Z');
    const end = new Date('2027-01-21T23:30:00.000Z');
    expect(formatMeetingTime(late, end, 'Africa/Lagos')).toBe(
      'Thursday 21 January 2027, 23:30 to Friday 22 January 2027, 00:30',
    );
  });
});
