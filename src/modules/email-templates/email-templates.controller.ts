import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ADMIN_ROLES, Roles } from '../../common/decorators/roles.decorator';
import { paged } from '../../common/interceptors/response-envelope.interceptor';
import { ParseId } from '../../common/pipes/parse-id.pipe';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import {
  CreateEmailTemplateDto,
  ListEmailMessagesQueryDto,
  ListEmailTemplatesQueryDto,
  SendEmailDto,
  UpdateEmailTemplateDto,
} from './email-templates.dto';
import { EmailTemplatesService } from './email-templates.service';

/** Messages admins write and send to groups of people, and the templates they keep for them. */
@ApiTags('email-templates')
@ApiBearerAuth()
@Roles(...ADMIN_ROLES)
@Controller('email-templates')
export class EmailTemplatesController {
  constructor(private readonly templates: EmailTemplatesService) {}

  @Get()
  @ApiOperation({ summary: 'List email templates' })
  async list(@Query() query: ListEmailTemplatesQueryDto) {
    const result = await this.templates.list(query);
    return paged(result.templates, result.pagination);
  }

  @Post()
  @ApiOperation({ summary: 'Save an email template' })
  @ApiCreatedResponse({ description: 'The template' })
  create(@Body() dto: CreateEmailTemplateDto, @CurrentUser() user: AuthenticatedUser) {
    return this.templates.create(dto, user);
  }

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('send')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Send an email to a group. It is queued; the history shows how delivery went.',
  })
  @ApiOkResponse({ description: 'The message, marked SENDING' })
  send(@Body() dto: SendEmailDto, @CurrentUser() user: AuthenticatedUser) {
    return this.templates.send(dto, user);
  }

  @Get('messages')
  @ApiOperation({ summary: 'Messages sent to groups, newest first' })
  async messages(@Query() query: ListEmailMessagesQueryDto) {
    const result = await this.templates.listMessages(query);
    return paged(result.messages, result.pagination);
  }

  @Get(':id')
  @ApiOperation({ summary: 'One email template' })
  get(@Param('id', ParseId) id: string) {
    return this.templates.get(id);
  }

  @Put(':id')
  @ApiOperation({ summary: 'Change an email template' })
  update(@Param('id', ParseId) id: string, @Body() dto: UpdateEmailTemplateDto) {
    return this.templates.update(id, dto);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete an email template' })
  @ApiOkResponse({ description: 'Deleted; `data` is null' })
  async remove(@Param('id', ParseId) id: string): Promise<null> {
    await this.templates.remove(id);
    return null;
  }
}
