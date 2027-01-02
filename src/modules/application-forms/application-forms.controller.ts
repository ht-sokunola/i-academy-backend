import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { OptionalUser } from '../../common/decorators/optional-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { ADMIN_ROLES, Roles } from '../../common/decorators/roles.decorator';
import { paged } from '../../common/interceptors/response-envelope.interceptor';
import { ParseId } from '../../common/pipes/parse-id.pipe';
import { ApiNullResponse, ApiPagedResponse } from '../../common/openapi/responses';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import {
  ApplicationFormDto,
  CreateApplicationFormDto,
  ListApplicationFormsQueryDto,
  UpdateApplicationFormDto,
} from './application-forms.dto';
import { ApplicationFormsService } from './application-forms.service';

@ApiTags('application-forms')
@ApiBearerAuth()
@Roles(...ADMIN_ROLES)
@Controller('application-forms')
export class ApplicationFormsController {
  constructor(private readonly forms: ApplicationFormsService) {}

  @Get()
  @ApiOperation({ summary: 'List application forms' })
  @ApiPagedResponse(ApplicationFormDto)
  async list(@Query() query: ListApplicationFormsQueryDto) {
    const result = await this.forms.list(query);
    return paged(result.forms, result.pagination);
  }

  @Post()
  @ApiOperation({ summary: 'Create an application form' })
  @ApiCreatedResponse({ type: ApplicationFormDto })
  create(@Body() dto: CreateApplicationFormDto): Promise<ApplicationFormDto> {
    return this.forms.create(dto);
  }

  @Public()
  @Get(':id')
  @ApiOperation({
    summary: 'One form. Without an admin sign-in: the fields only, as an applicant needs them.',
  })
  @ApiOkResponse({ type: ApplicationFormDto })
  get(
    @Param('id', ParseId) id: string,
    @OptionalUser() user: AuthenticatedUser | null,
  ): Promise<ApplicationFormDto> {
    return this.forms.get(id, user !== null && ADMIN_ROLES.includes(user.role));
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Change a form' })
  @ApiOkResponse({ type: ApplicationFormDto })
  update(
    @Param('id', ParseId) id: string,
    @Body() dto: UpdateApplicationFormDto,
  ): Promise<ApplicationFormDto> {
    return this.forms.update(id, dto);
  }

  @Delete(':id')
  @ApiOperation({
    summary: 'Delete a form for good. Refused (409) while it is active or anything uses it.',
  })
  @ApiNullResponse('Deleted')
  async remove(@Param('id', ParseId) id: string): Promise<null> {
    await this.forms.remove(id);
    return null;
  }

  @Post(':id/duplicate')
  @ApiOperation({ summary: 'Copy a form. The copy starts inactive.' })
  @ApiCreatedResponse({ type: ApplicationFormDto })
  duplicate(@Param('id', ParseId) id: string): Promise<ApplicationFormDto> {
    return this.forms.duplicate(id);
  }
}
