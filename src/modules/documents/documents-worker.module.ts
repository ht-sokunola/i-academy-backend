import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { DOCUMENTS_QUEUE } from './documents.constants';
import { DocumentsModule } from './documents.module';
import { DocumentsProcessor } from './documents.processor';

/** Consumer side, loaded only by the worker process. */
@Module({
  imports: [DocumentsModule, BullModule.registerQueue({ name: DOCUMENTS_QUEUE })],
  providers: [DocumentsProcessor],
})
export class DocumentsWorkerModule {}
