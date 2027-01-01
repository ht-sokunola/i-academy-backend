import { availabilityWindow, focusAreas } from './assessment-provisioning.service';

const NOW = new Date('2027-01-20T11:00:00Z');
const cohort = {
  entryTestStartAt: null,
  entryTestEndAt: null,
  applicationStartAt: new Date('2027-01-10T00:00:00Z'),
  applicationEndAt: new Date('2027-02-10T00:00:00Z'),
  startDate: new Date('2027-03-01T00:00:00Z'),
  endDate: new Date('2027-09-01T00:00:00Z'),
};

describe('when an entry test is open', () => {
  it('uses the entry test dates when the cohort has them', () => {
    const window = {
      entryTestStartAt: new Date('2027-01-25T08:00:00Z'),
      entryTestEndAt: new Date('2027-02-14T17:30:00Z'),
    };
    expect(availabilityWindow({ ...cohort, ...window }, NOW)).toEqual({
      from: window.entryTestStartAt,
      until: window.entryTestEndAt,
    });
  });

  it('follows the application window to the end of its last day', () => {
    expect(availabilityWindow(cohort, NOW)).toEqual({
      from: cohort.applicationStartAt,
      until: new Date('2027-02-11T00:00:00Z'),
    });
  });

  it('falls back to the run dates when the window is missing or over', () => {
    const run = { from: cohort.startDate, until: cohort.endDate };
    expect(availabilityWindow({ ...cohort, applicationEndAt: null }, NOW)).toEqual(run);
    expect(
      availabilityWindow({ ...cohort, applicationEndAt: new Date('2027-01-19T00:00:00Z') }, NOW),
    ).toEqual(run);
  });

  it('opens for thirty days from now when every date has passed', () => {
    const over = { ...cohort, applicationEndAt: null, endDate: new Date('2027-01-01T00:00:00Z') };
    expect(availabilityWindow(over, NOW)).toEqual({
      from: NOW,
      until: new Date('2027-02-19T11:00:00Z'),
    });
  });
});

describe('topics for an entry test', () => {
  it('uses the syllabus titles, once each, up to ten', () => {
    expect(
      focusAreas([{ title: ' Networks ' }, { title: 'Networks' }, { title: 'Linux' }], 'X'),
    ).toEqual(['Networks', 'Linux']);
    const many = Array.from({ length: 14 }, (_, i) => ({ title: `Topic ${i}` }));
    expect(focusAreas(many, 'X')).toHaveLength(10);
  });

  it('falls back to the track name', () => {
    expect(focusAreas([], 'Cloud')).toEqual(['Cloud']);
    expect(focusAreas(null, 'Cloud')).toEqual(['Cloud']);
    expect(focusAreas([{ description: 'untitled' }, 'loose text'], 'Cloud')).toEqual(['Cloud']);
  });
});
