import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { SystemHealthService, SYSTEM_QUEUES } from './system-health.service';
import { SystemController } from './system.controller';

@Module({
  imports: [BullModule.registerQueue(...SYSTEM_QUEUES.map((name) => ({ name })))],
  controllers: [SystemController],
  providers: [SystemHealthService],
})
export class SystemModule {}
