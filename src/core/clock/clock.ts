export interface Clock {
  now(): Date;
}

/** Injection token for the clock so tests can move time. */
export const CLOCK = Symbol('CLOCK');

export class SystemClock implements Clock {
  now(): Date {
    return new Date();
  }
}
