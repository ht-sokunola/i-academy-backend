import { v7 as uuidv7 } from 'uuid';

/** Time-ordered UUIDv7 primary keys for new tables. */
export const newId = (): string => uuidv7();
