import { DomainError } from './domain.error';
import { ErrorCode } from './error-codes';

/** How many records of one kind depend on something: count, singular, plural. */
export type Use = readonly [count: number, one: string, many: string];

/**
 * Refuses (409) to delete something other records depend on, and says which. Deleting it would
 * take those records with it, or leave them pointing at nothing.
 */
export function assertUnused(what: string, uses: readonly Use[], instead?: string): void {
  const found = uses
    .filter(([count]) => count > 0)
    .map(([count, one, many]) => `${count} ${count === 1 ? one : many}`);
  if (!found.length) return;
  const last = found.pop() as string;
  const list = found.length ? `${found.join(', ')} and ${last}` : last;
  throw DomainError.conflict(
    ErrorCode.CONFLICT,
    `${what} can’t be deleted because it has ${list}.${instead ? ` ${instead}` : ''}`,
  );
}

export const stillActive = (message: string) => DomainError.conflict(ErrorCode.CONFLICT, message);
