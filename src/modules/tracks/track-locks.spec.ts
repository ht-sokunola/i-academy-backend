import { brokenLock, coveredItems, lockedItems } from './track-locks';

const run = {
  startDate: new Date('2027-01-01T00:00:00Z'),
  endDate: new Date('2027-01-11T00:00:00Z'),
};
const items = ['One', 'Two', 'Three', 'Four', 'Five'].map((title) => ({ title, description: 'x' }));

describe('what a cohort has covered', () => {
  it('spreads the syllabus over the run, counting finished items only', () => {
    const on = (day: string) => coveredItems(5, run, new Date(`${day}T00:00:00Z`));
    expect(['2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03', '2027-01-06'].map(on)).toEqual([
      0, 0, 0, 1, 2,
    ]);
    expect(on('2027-02-01')).toBe(5);
  });

  it('adds items that a test or milestone names', () => {
    expect(lockedItems(items, [run], [' four '], new Date('2027-01-03T00:00:00Z'))).toEqual([
      true,
      false,
      false,
      true,
      false,
    ]);
    expect(lockedItems(items, [], [], new Date('2027-01-03T00:00:00Z'))).not.toContain(true);
  });
});

describe('what tutors marked as taught', () => {
  it('replaces the estimate, and only for the cohort it was marked for', () => {
    const late = new Date('2027-01-09T00:00:00Z');
    const marked = { ...run, taught: ['Two'] };
    expect(lockedItems(items, [marked], [], late)).toEqual([false, true, false, false, false]);
    expect(lockedItems(items, [marked, run], [], late)).toEqual([true, true, true, true, false]);
  });
});

describe('changing a syllabus with locked items', () => {
  const locked = [true, true, false, false, false];
  const [one, two, three] = items;

  it('allows changes around them', () => {
    expect(brokenLock(items, locked, [one, two, { title: 'New', description: 'y' }])).toBeNull();
  });

  it('refuses to reword, drop or reorder them', () => {
    expect(brokenLock(items, locked, [one, { ...two, description: 'y' }, three])).toBe(two);
    expect(brokenLock(items, locked, [two, three])).toBe(one);
    expect(brokenLock(items, locked, [two, one, three])).toBe(two);
  });
});
