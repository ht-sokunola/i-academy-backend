import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ADMIN_ROLES, Roles } from '../../common/decorators/roles.decorator';
import { ParseId } from '../../common/pipes/parse-id.pipe';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { Role } from '../../generated/prisma/enums';
import {
  DecideVerificationDto,
  ListVerificationsQueryDto,
  SubmitVerificationDto,
} from './documents.dto';
import { DocumentsService } from './documents.service';
import {
  VerificationListDto,
  VerificationQueuedDto,
  VerificationResultDto,
  VerificationStatusDto,
  VerificationTaskDto,
} from './documents.responses';

/**
 * Identity documents are for admins and the person they belong to, as on the student record
 * (`GET /students/:id/documents/verification` is admin-only). Trainers and tutors have no
 * access. The service narrows a student to their own documents.
 */
const READERS = [...ADMIN_ROLES, Role.STUDENT];

/** Document checks. Nothing here is public. The fixed paths come before `:fileId`. */
@ApiTags('verification')
@ApiBearerAuth()
@Controller('verification')
export class DocumentsController {
  constructor(private readonly documents: DocumentsService) {}

  @Roles(...READERS)
  @Get()
  @ApiOperation({ summary: 'Document checks: all of them for an admin, their own for a student' })
  @ApiOkResponse({ type: VerificationListDto })
  list(
    @Query() query: ListVerificationsQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<VerificationListDto> {
    return this.documents.list(query, user);
  }

  @Roles(...ADMIN_ROLES)
  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Queue a document to be read and checked; answers with a task id' })
  @ApiAcceptedResponse({ type: VerificationQueuedDto })
  submit(
    @Body() dto: SubmitVerificationDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<VerificationQueuedDto> {
    return this.documents.submit(dto, user);
  }

  @Roles(...READERS)
  @Get('status/:fileId')
  @ApiOperation({ summary: 'How far the check on a document has got' })
  @ApiOkResponse({ type: VerificationStatusDto })
  status(
    @Param('fileId', ParseId) fileId: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<VerificationStatusDto> {
    return this.documents.status(fileId, user);
  }

  @Roles(...READERS)
  @Get('task/:taskId')
  @ApiOperation({ summary: 'Progress of one queued check' })
  @ApiOkResponse({ type: VerificationTaskDto })
  task(
    @Param('taskId', ParseId) taskId: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<VerificationTaskDto> {
    return this.documents.task(taskId, user);
  }

  @Roles(...ADMIN_ROLES)
  @Put(':fileId/decision')
  @ApiOperation({ summary: 'An admin’s final decision on a document; it overrides the check' })
  @ApiOkResponse({ type: VerificationResultDto })
  decide(
    @Param('fileId', ParseId) fileId: string,
    @Body() dto: DecideVerificationDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<VerificationResultDto> {
    return this.documents.decide(fileId, dto, user);
  }

  @Roles(...READERS)
  @Get(':fileId')
  @ApiOperation({ summary: 'The result of the check on a document, with what was read from it' })
  @ApiOkResponse({ type: VerificationResultDto })
  result(
    @Param('fileId', ParseId) fileId: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<VerificationResultDto> {
    return this.documents.result(fileId, user);
  }
}
