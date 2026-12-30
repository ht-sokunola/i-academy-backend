import { Injectable } from '@nestjs/common';
import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { PrismaService } from './prisma.service';

export type PrismaTxHost = TransactionHost<TransactionalAdapterPrisma<PrismaService>>;
export type PrismaDb = PrismaTxHost['tx'];

/**
 * Base for feature repositories. `db` is the active transaction
 * client inside `@Transactional()` and the plain client otherwise, so services never pass `tx`.
 */
@Injectable()
export abstract class PrismaRepository {
  constructor(
    protected readonly txHost: TransactionHost<TransactionalAdapterPrisma<PrismaService>>,
  ) {}

  protected get db(): PrismaDb {
    return this.txHost.tx;
  }
}
