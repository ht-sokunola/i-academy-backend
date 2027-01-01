import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ASSESSMENTS_QUEUE } from '../../core/queue/queue.constants';
import { AiProviderModule } from '../ai-provider/ai-provider.module';
import { AssessmentGenerationService } from './assessment-generation.service';
import { AssessmentProvisioningService } from './assessment-provisioning.service';
import { AssessmentResultsService } from './assessment-results.service';
import { AssessmentsController } from './assessments.controller';
import { AssessmentsService } from './assessments.service';
import { DistributionsController } from './distributions.controller';
import { DistributionsService } from './distributions.service';
import { questionGeneratorProvider } from './question-generator.provider';
import { SessionsController } from './sessions.controller';
import { SessionsService } from './sessions.service';

/**
 * Assessments, end to end: generation, distribution to cohorts, timed attempts, marking and
 * proctoring. The controller order matters: the two with fixed paths come before the one
 * whose `:id` would otherwise match them.
 */
@Module({
  imports: [AiProviderModule, BullModule.registerQueue({ name: ASSESSMENTS_QUEUE })],
  controllers: [DistributionsController, SessionsController, AssessmentsController],
  providers: [
    AssessmentsService,
    AssessmentResultsService,
    AssessmentGenerationService,
    AssessmentProvisioningService,
    DistributionsService,
    SessionsService,
    questionGeneratorProvider,
  ],
  exports: [
    AssessmentsService,
    AssessmentGenerationService,
    AssessmentProvisioningService,
    DistributionsService,
    SessionsService,
  ],
})
export class AssessmentsModule {}
