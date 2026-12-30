import { BeforeApplicationShutdown, Injectable } from '@nestjs/common';

/** Flips readiness to failing as soon as SIGTERM arrives so the LB drains us. */
@Injectable()
export class ShutdownStateService implements BeforeApplicationShutdown {
  private shuttingDown = false;

  get isShuttingDown(): boolean {
    return this.shuttingDown;
  }

  beforeApplicationShutdown(): void {
    this.shuttingDown = true;
  }
}
