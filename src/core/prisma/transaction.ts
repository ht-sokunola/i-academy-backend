export const PG_UNIQUE_VIOLATION = 'P2002';

/** True when a Prisma error is a unique-constraint violation. */
export function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === 'object' && err !== null && 'code' in err && err.code === PG_UNIQUE_VIOLATION
  );
}
