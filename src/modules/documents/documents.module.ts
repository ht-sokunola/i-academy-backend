import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { AiProviderModule } from '../ai-provider/ai-provider.module';
import { documentReaderProvider } from './document-reader.provider';
import { DocumentVerificationRunner } from './document-verification.runner';
import { DOCUMENTS_QUEUE } from './documents.constants';
import { DocumentsController } from './documents.controller';
import { DocumentsService } from './documents.service';

/** Document reading and verification behind `/verification`. */
@Module({
  imports: [AiProviderModule, BullModule.registerQueue({ name: DOCUMENTS_QUEUE })],
  controllers: [DocumentsController],
  providers: [DocumentsService, DocumentVerificationRunner, documentReaderProvider],
  exports: [DocumentsService, DocumentVerificationRunner],
})
export class DocumentsModule {}
