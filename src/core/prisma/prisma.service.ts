import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import type { DbConfig } from '../../config';
import { PrismaClient } from '../../generated/prisma/client';

/**
 * The only database client.
 *
 * Sessions are pinned to UTC on purpose. The Prisma pg adapter sends every JS Date as a
 * zone-less UTC wall-clock string, which Postgres reads in the *session* zone; any other zone
 * (Africa/Lagos, or a server's local default) would shift every stored instant. Local-time logic
 * is therefore always explicit in SQL (`AT TIME ZONE 'Africa/Lagos'`).
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);

  constructor(config: ConfigService) {
    const db = config.getOrThrow<DbConfig>('db');
    super({
      adapter: new PrismaPg({
        connectionString: db.url,
        max: db.poolMax,
        options: '-c timezone=UTC',
        connectionTimeoutMillis: 5_000,
        idleTimeoutMillis: 30_000,
      }),
    });
  }

  // Awaited, so the app only reports ready once the DB is reachable.
  async onModuleInit(): Promise<void> {
    await this.$connect();
    this.logger.log('Connected to PostgreSQL');
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
