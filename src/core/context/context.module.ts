import { Module } from '@nestjs/common';
import { ClsPluginTransactional } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import type { Request } from 'express';
import { ClsModule } from 'nestjs-cls';
import { newId } from '../../common/utils/id.util';
import { PrismaModule } from '../prisma/prisma.module';
import { PrismaService } from '../prisma/prisma.service';
import { CTX_IP, CTX_USER_AGENT } from './request-context';

@Module({
  imports: [
    ClsModule.forRoot({
      global: true,
      middleware: {
        mount: true,
        generateId: true,
        idGenerator: (req: Request) => (req as Request & { id?: string }).id ?? newId(),
        setup: (cls, req: Request) => {
          cls.set(CTX_IP, req.ip);
          cls.set(CTX_USER_AGENT, req.headers['user-agent']?.slice(0, 300));
        },
      },
      plugins: [
        new ClsPluginTransactional({
          imports: [PrismaModule],
          adapter: new TransactionalAdapterPrisma({ prismaInjectionToken: PrismaService }),
        }),
      ],
    }),
  ],
})
export class ContextModule {}
