/** One syllabus item, as a track stores it. */
export interface SyllabusItem {
  title: string;
  description: string;
}

/** What a running cohort already depends on, item by item for the syllabus. */
export interface TrackLocks {
  name: boolean;
  status: boolean;
  syllabus: boolean[];
}

interface Run {
  startDate: Date;
  endDate: Date;
  /** The items its tutors marked as taught. Empty means nobody has marked any. */
  taught?: string[];
}

const key = (title: string) => title.trim().toLowerCase();

/**
 * How many items a cohort has finished when nobody has marked any: the syllabus is taken in
 * order and spread evenly over the cohort's dates.
 */
export function coveredItems(count: number, run: Run, now: Date): number {
  const length = run.endDate.getTime() - run.startDate.getTime();
  const gone = now.getTime() - run.startDate.getTime();
  if (gone <= 0) return 0;
  if (length <= 0 || gone >= length) return count;
  return Math.floor((gone / length) * count);
}

/**
 * Items the running cohorts have finished, or that a test or milestone of theirs names. Once a
 * cohort's tutors have marked an item as taught, their marks replace the estimate.
 */
export function lockedItems(
  syllabus: SyllabusItem[],
  runs: Run[],
  used: string[],
  now: Date,
): boolean[] {
  const estimated = runs.filter((run) => !run.taught?.length);
  const covered = Math.max(0, ...estimated.map((run) => coveredItems(syllabus.length, run, now)));
  const titles = new Set([...used, ...runs.flatMap((run) => run.taught ?? [])].map(key));
  return syllabus.map((item, index) => index < covered || titles.has(key(item.title)));
}

/**
 * The first locked item the new syllabus changes, drops or moves ahead of another; null when it
 * keeps them all. Open items may change freely, and new ones may be added.
 */
export function brokenLock(
  before: SyllabusItem[],
  locked: boolean[],
  after: SyllabusItem[],
): SyllabusItem | null {
  let last = -1;
  for (const [index, item] of before.entries()) {
    if (!locked[index]) continue;
    const at = after.findIndex(
      (other) => other.title === item.title && other.description === item.description,
    );
    if (at <= last) return item;
    last = at;
  }
  return null;
}
