import { assertUnused } from './in-use';

describe('assertUnused', () => {
  it('passes when nothing depends on it', () => {
    expect(() => assertUnused('The track', [[0, 'student', 'students']])).not.toThrow();
  });

  it('names what depends on it', () => {
    expect(() =>
      assertUnused(
        'The track',
        [
          [1, 'cohort', 'cohorts'],
          [0, 'resource', 'resources'],
          [3, 'students', 'students'],
          [2, 'application', 'applications'],
        ],
        'Archive it instead.',
      ),
    ).toThrow(
      'The track can’t be deleted because it has 1 cohort, 3 students and 2 applications. Archive it instead.',
    );
  });
});
