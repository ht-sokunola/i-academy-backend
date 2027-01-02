import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RequestTimeout } from '../../common/decorators/timeout.decorator';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { Role } from '../../generated/prisma/enums';
import { AiProviderSettingsDto } from './ai-provider.dto';
import { AiProviderService } from './ai-provider.service';
import {
  AiProviderSettingsViewDto,
  AiProviderTestDto,
  SavedAiProviderDto,
} from './ai-provider.responses';

/** Each of these calls the provider, and a key is not something to be guessed at speed. */
const CHECKING = { default: { limit: 10, ttl: 60_000 } };
/** Longer than the two checks (model and fallback model) can take together. */
const CHECK_ROUTE_MS = 20_000;

/** Every change is in the audit log by route and person, like any other; the body never is. */
@ApiTags('ai-provider')
@ApiBearerAuth()
@Roles(Role.SUPER_ADMIN)
@Controller('ai-provider')
export class AiProviderController {
  constructor(private readonly ai: AiProviderService) {}

  @Get()
  @ApiOperation({ summary: 'The AI provider in force and what is saved for each. Never a key.' })
  @ApiOkResponse({ type: AiProviderSettingsViewDto })
  settings(): Promise<AiProviderSettingsViewDto> {
    return this.ai.settings();
  }

  @Throttle(CHECKING)
  @RequestTimeout(CHECK_ROUTE_MS)
  @Put()
  @ApiOperation({ summary: 'Choose Google, Anthropic, OpenAI or Azure OpenAI, and save its setup' })
  @ApiOkResponse({ type: SavedAiProviderDto })
  save(
    @Body() dto: AiProviderSettingsDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<SavedAiProviderDto> {
    return this.ai.save(dto, user);
  }

  @Delete()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Forget what is saved, keys included, and use the environment settings',
  })
  @ApiOkResponse({ type: AiProviderSettingsViewDto })
  clear(): Promise<AiProviderSettingsViewDto> {
    return this.ai.clear();
  }

  @Throttle(CHECKING)
  @RequestTimeout(CHECK_ROUTE_MS)
  @Post('test')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Check the provider in force still accepts its key and model' })
  @ApiOkResponse({ type: AiProviderTestDto })
  test(): Promise<AiProviderTestDto> {
    return this.ai.test();
  }
}
