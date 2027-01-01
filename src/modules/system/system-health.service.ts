import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Queue } from 'bullmq';
import Redis from 'ioredis';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AppConfig, EmailConfig, StorageConfig } from '../../config';
import { PrismaService } from '../../core/prisma/prisma.service';
import {
  APPLICATIONS_QUEUE,
  ASSESSMENTS_QUEUE,
  COHORTS_QUEUE,
  EMAIL_DISPATCH_QUEUE,
  MAINTENANCE_QUEUE,
  NOTICES_QUEUE,
} from '../../core/queue/queue.constants';
import { REDIS } from '../../core/redis/redis.constants';
import { AiProviderService } from '../ai-provider/ai-provider.service';
import { DOCUMENTS_QUEUE } from '../documents/documents.constants';

/** Every queue the worker process consumes. */
export const SYSTEM_QUEUES = [
  EMAIL_DISPATCH_QUEUE,
  MAINTENANCE_QUEUE,
  ASSESSMENTS_QUEUE,
  COHORTS_QUEUE,
  APPLICATIONS_QUEUE,
  DOCUMENTS_QUEUE,
  NOTICES_QUEUE,
] as const;

const CHECK_TIMEOUT_MS = 3_000;

const withTimeout = <T>(work: Promise<T>, ms = CHECK_TIMEOUT_MS): Promise<T> => {
  let timer: NodeJS.Timeout;
  return Promise.race([
    work,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), ms);
    }),
  ]).finally(() => clearTimeout(timer));
};

/** Runs a check and times it. A failure is a fact to report, never an error to send out. */
async function probe(work: () => Promise<unknown>) {
  const startedAt = Date.now();
  try {
    await withTimeout(work());
    return { reachable: true, latencyMs: Date.now() - startedAt };
  } catch {
    return { reachable: false, latencyMs: null };
  }
}

/**
 * What the super admin's System page shows. Names and counts only: no key, password, token,
 * connection string, host name or bucket ever leaves here, and a failed check is reported as
 * unreachable without the underlying error text (which can quote a connection string).
 */
@Injectable()
export class SystemHealthService {
  private readonly queues: Queue[];

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly aiProvider: AiProviderService,
    @Inject(REDIS) private readonly redis: Redis,
    @InjectQueue(EMAIL_DISPATCH_QUEUE) email: Queue,
    @InjectQueue(MAINTENANCE_QUEUE) maintenance: Queue,
    @InjectQueue(ASSESSMENTS_QUEUE) assessments: Queue,
    @InjectQueue(COHORTS_QUEUE) cohorts: Queue,
    @InjectQueue(APPLICATIONS_QUEUE) applications: Queue,
    @InjectQueue(DOCUMENTS_QUEUE) documents: Queue,
    @InjectQueue(NOTICES_QUEUE) notices: Queue,
  ) {
    this.queues = [email, maintenance, assessments, cohorts, applications, documents, notices];
  }

  async detail() {
    const [database, redis, queues, migrations, meetingProvider, ai, version] = await Promise.all([
      probe(() => this.prisma.$queryRaw`SELECT 1`),
      probe(() => this.redis.ping()),
      Promise.all(this.queues.map((queue) => this.queue(queue))),
      this.migrations(),
      this.meetingProvider(),
      this.ai(),
      this.version(),
    ]);
    const failedJobs = queues.reduce((sum, queue) => sum + (queue.failed ?? 0), 0);
    // One worker process consumes every queue, so it is connected when any queue has a worker.
    const known = queues.filter((queue) => queue.workers !== null);
    const workerConnected = known.length ? known.some((queue) => (queue.workers ?? 0) > 0) : null;
    const down = !database.reachable || !redis.reachable;
    const degraded =
      failedJobs > 0 ||
      workerConnected === false ||
      queues.some((queue) => !queue.reachable) ||
      (migrations.pending ?? 0) > 0 ||
      migrations.failed > 0;
    return {
      status: down ? ('down' as const) : degraded ? ('degraded' as const) : ('ok' as const),
      checkedAt: new Date().toISOString(),
      app: {
        version,
        environment: this.config.getOrThrow<AppConfig>('app').env,
        uptimeSeconds: Math.round(process.uptime()),
        startedAt: new Date(Date.now() - process.uptime() * 1000).toISOString(),
        nodeVersion: process.version,
      },
      database,
      redis,
      migrations,
      worker: { connected: workerConnected },
      failedJobs,
      queues,
      // Which service is chosen, by name. Never how it is reached or what it is signed in with.
      email: { transport: this.config.getOrThrow<EmailConfig>('email').transport },
      storage: { driver: this.config.getOrThrow<StorageConfig>('storage').driver },
      ai,
      meetings: { provider: meetingProvider },
    };
  }

  private async queue(queue: Queue) {
    try {
      const [counts, oldest, workers] = await withTimeout(
        Promise.all([
          queue.getJobCounts('waiting', 'active', 'failed', 'delayed'),
          // Oldest first: the job that has waited longest.
          queue.getJobs(['waiting'], 0, 0, true),
          // Some hosted Redis services refuse the command this needs; then it is not known.
          queue.getWorkersCount().catch(() => null),
        ]),
      );
      const first = oldest[0];
      return {
        name: queue.name,
        reachable: true,
        waiting: counts.waiting ?? 0,
        active: counts.active ?? 0,
        failed: counts.failed ?? 0,
        delayed: counts.delayed ?? 0,
        oldestWaitingAgeSeconds: first
          ? Math.max(0, Math.round((Date.now() - first.timestamp) / 1000))
          : null,
        workers,
      };
    } catch {
      return {
        name: queue.name,
        reachable: false,
        waiting: null,
        active: null,
        failed: null,
        delayed: null,
        oldestWaitingAgeSeconds: null,
        workers: null,
      };
    }
  }

  /**
   * Migrations the database has, against the ones shipped beside the app. The production image
   * carries no `prisma/` folder (a separate job migrates), so there `pending` is null: not known.
   */
  private async migrations() {
    let applied: string[] = [];
    let failed = 0;
    try {
      const rows = await withTimeout(
        this.prisma.$queryRaw<{ name: string; done: boolean }[]>`
          SELECT "migration_name" AS name, ("finished_at" IS NOT NULL) AS done
          FROM "_prisma_migrations" WHERE "rolled_back_at" IS NULL`,
      );
      applied = rows.filter((row) => row.done).map((row) => row.name);
      failed = rows.length - applied.length;
    } catch {
      return { applied: null, failed: 0, pending: null };
    }
    try {
      const entries = await readdir(join(process.cwd(), 'prisma', 'migrations'), {
        withFileTypes: true,
      });
      const shipped = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
      const have = new Set(applied);
      return {
        applied: applied.length,
        failed,
        pending: shipped.filter((name) => !have.has(name)).length,
      };
    } catch {
      return { applied: applied.length, failed, pending: null };
    }
  }

  private async meetingProvider(): Promise<string | null> {
    try {
      const row = await withTimeout(
        this.prisma.meetingProviderSetting.findUnique({
          where: { id: 1 },
          select: { provider: true },
        }),
      );
      return row?.provider ?? 'none';
    } catch {
      return null;
    }
  }

  /** The provider in force: the super admin's saved choice, or the environment settings. */
  private async ai(): Promise<{ provider: string | null; configured: boolean }> {
    try {
      return await withTimeout(this.aiProvider.summary());
    } catch {
      return { provider: null, configured: false };
    }
  }

  private async version(): Promise<string | null> {
    try {
      const file = await readFile(join(process.cwd(), 'package.json'), 'utf8');
      const version = (JSON.parse(file) as { version?: unknown }).version;
      return typeof version === 'string' ? version : null;
    } catch {
      return null;
    }
  }
}
