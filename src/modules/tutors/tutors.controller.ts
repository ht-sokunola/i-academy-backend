import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ADMIN_ROLES, Authenticated, Roles } from '../../common/decorators/roles.decorator';
import { paged } from '../../common/interceptors/response-envelope.interceptor';
import { ParseId } from '../../common/pipes/parse-id.pipe';
import { ApiNullResponse, ApiPagedResponse } from '../../common/openapi/responses';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import {
  CreateTutorDto,
  ListTutorsQueryDto,
  UpdateAvailabilityDto,
  UpdateTutorDto,
  UploadTutorDocumentDto,
} from './tutors.dto';
import { TutorsService } from './tutors.service';
import { TutorDto } from './tutors.responses';

@ApiTags('tutors')
@ApiBearerAuth()
@Roles(...ADMIN_ROLES)
@Controller('tutors')
export class TutorsController {
  constructor(private readonly tutors: TutorsService) {}

  @Get()
  @ApiOperation({ summary: 'List tutors' })
  @ApiPagedResponse(TutorDto)
  async list(@Query() query: ListTutorsQueryDto) {
    const result = await this.tutors.list(query);
    return paged(result.tutors, result.pagination);
  }

  @Post()
  @ApiOperation({ summary: 'Add a tutor. They are emailed a link to choose a password.' })
  @ApiCreatedResponse({ type: TutorDto })
  create(@Body() dto: CreateTutorDto): Promise<TutorDto> {
    return this.tutors.create(dto);
  }

  @Authenticated()
  @Get(':id')
  @ApiOperation({ summary: 'One tutor: for admins and the tutor (by tutor id or user id)' })
  @ApiOkResponse({ type: TutorDto })
  get(@Param('id', ParseId) id: string, @CurrentUser() user: AuthenticatedUser): Promise<TutorDto> {
    return this.tutors.get(id, user);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Change a tutor’s profile, contact details or status' })
  @ApiOkResponse({ type: TutorDto })
  update(
    @Param('id', ParseId) id: string,
    @Body() dto: UpdateTutorDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<TutorDto> {
    return this.tutors.update(id, dto, user);
  }

  @Authenticated()
  @Patch(':id/availability')
  @ApiOperation({ summary: 'Replace a tutor’s weekly availability (an admin or the tutor)' })
  @ApiOkResponse({ type: TutorDto })
  updateAvailability(
    @Param('id', ParseId) id: string,
    @Body() dto: UpdateAvailabilityDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<TutorDto> {
    return this.tutors.updateAvailability(id, dto.availability, user);
  }

  @Post(':id/documents')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Attach a document to a tutor’s file' })
  @ApiOkResponse({ type: TutorDto })
  uploadDocument(
    @Param('id', ParseId) id: string,
    @Body() dto: UploadTutorDocumentDto,
  ): Promise<TutorDto> {
    return this.tutors.uploadDocument(id, dto);
  }

  @Delete(':id/documents/:documentId')
  @ApiOperation({ summary: 'Remove a document from a tutor’s file' })
  @ApiOkResponse({ type: TutorDto })
  deleteDocument(
    @Param('id', ParseId) id: string,
    @Param('documentId', ParseId) documentId: string,
  ): Promise<TutorDto> {
    return this.tutors.deleteDocument(id, documentId);
  }

  @Delete(':id')
  @ApiOperation({
    summary:
      'Delete a tutor and their account for good. Refused (409) while active or once they have history.',
  })
  @ApiNullResponse('Deleted')
  async remove(
    @Param('id', ParseId) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<null> {
    await this.tutors.remove(id, user);
    return null;
  }
}
