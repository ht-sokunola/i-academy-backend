import { Module } from '@nestjs/common';
import { AiCaller } from './ai-caller';
import { AiConnection } from './ai-connection';
import { AiProviderController } from './ai-provider.controller';
import { AiProviderService } from './ai-provider.service';

/** Which AI provider is in force, and the one way to call it. Used by the api and the worker. */
@Module({
  controllers: [AiProviderController],
  providers: [AiProviderService, AiConnection, AiCaller],
  exports: [AiProviderService, AiCaller],
})
export class AiProviderModule {}
