import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { isEmail } from 'class-validator';
import type { Response } from 'express';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { OptionalUser } from '../../common/decorators/optional-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { ADMIN_ROLES, Roles } from '../../common/decorators/roles.decorator';
import { paged } from '../../common/interceptors/response-envelope.interceptor';
import { ParseId } from '../../common/pipes/parse-id.pipe';
import { ApiPagedResponse } from '../../common/openapi/responses';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { auditRead } from '../audit/audit.middleware';
import { ApplicantFlowService, type Proof } from './applicant-flow.service';
import {
  AcceptAdmissionDto,
  ApplicantProofDto,
  ApplicantUploadDto,
  ApplicationExportDto,
  ApplicationNoteDto,
  BulkReviewDocumentsDto,
  BulkStatusResultDto,
  BulkUpdateApplicationStatusDto,
  CreateApplicationDto,
  ExportApplicationsQueryDto,
  FormFileUploadDto,
  ListApplicationsQueryDto,
  ReviewDocumentDto,
  SubmitOnboardingDto,
  UpdateApplicationDto,
  UpdateApplicationStatusDto,
  UploadedFileDto,
  UploadFileDto,
} from './applications.dto';
import { ApplicationsService } from './applications.service';
import { ApplicationDto, ApplicationListExtrasDto } from './applications.responses';

/** Routes open to people without an account are throttled per client. */
const APPLYING = { default: { limit: 10, ttl: 60_000 } };
const APPLICANT = { default: { limit: 60, ttl: 60_000 } };
const UPLOADING = { default: { limit: 20, ttl: 60_000 } };

const EMAIL_HEADER = 'x-applicant-email';
const ApplicantEmailHeader = () =>
  ApiHeader({
    name: 'X-Applicant-Email',
    required: false,
    description: 'The email the application was made with, when it is not sent in the body',
  });

/** The email an applicant sent with the request: in the body or query, or in the header. */
function proofOf(
  user: AuthenticatedUser | null,
  sent: string | undefined,
  header: string | undefined,
): Proof {
  const fromHeader = header?.trim().toLowerCase();
  return { user, email: sent ?? (fromHeader && isEmail(fromHeader) ? fromHeader : undefined) };
}

@ApiTags('applications')
@ApiBearerAuth()
@Roles(...ADMIN_ROLES)
@Controller('applications')
export class ApplicationsController {
  constructor(
    private readonly applications: ApplicationsService,
    private readonly applicant: ApplicantFlowService,
  ) {}

  // ── Staff ──────────────────────────────────────────────────────────────────

  @Get()
  @ApiOperation({ summary: 'List applications' })
  @ApiPagedResponse(ApplicationDto, ApplicationListExtrasDto)
  async list(@Query() query: ListApplicationsQueryDto) {
    const result = await this.applications.list(query);
    return paged(result.applications, result.pagination, { stats: result.stats });
  }

  // Declared before `:id`, so "export" is never read as an application id.
  @Get('export')
  @ApiOperation({
    summary:
      'Every application matching the list’s filters (paging ignored), newest first, up to the export limit, as flat rows. Each export is recorded in the audit log.',
  })
  @ApiOkResponse({ type: ApplicationExportDto })
  async export(
    @Query() query: ExportApplicationsQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ApplicationExportDto> {
    const result = await this.applications.export(query);
    // Names, emails and phone numbers leave in bulk here, so each export is on the audit log:
    // who (the middleware adds the person and their role), what they filtered by and how many
    // rows went out. Never the rows.
    auditRead(res, {
      rows: result.applications.length,
      total: result.total,
      truncated: result.truncated,
      cohortId: query.cohortId,
      trackId: query.trackId,
      applicationFormId: query.applicationFormId,
      status: query.status,
      search: query.search,
    });
    return result;
  }

  @Patch('bulk-status')
  @ApiOperation({
    summary: 'Change the status of several applications. Each follows the same rules as one.',
  })
  @ApiOkResponse({ type: BulkStatusResultDto })
  bulkStatus(
    @Body() dto: BulkUpdateApplicationStatusDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<BulkStatusResultDto> {
    return this.applications.bulkUpdateStatus(dto, user.id);
  }

  @Public()
  @Throttle(UPLOADING)
  @Post('upload-file')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Upload a file for a field of the application form (needs the application link)',
  })
  @ApiOkResponse({ type: UploadedFileDto })
  uploadFormFile(
    @Body() dto: FormFileUploadDto,
    @OptionalUser() user: AuthenticatedUser | null,
  ): Promise<UploadedFileDto> {
    return this.applicant.uploadFormFile(dto, user);
  }

  @Public()
  @Throttle(APPLYING)
  @Post()
  @ApiOperation({
    summary: 'Apply to a cohort, with the token from the emailed link (or as an admin)',
  })
  @ApiCreatedResponse({ type: ApplicationDto })
  create(
    @Body() dto: CreateApplicationDto,
    @OptionalUser() user: AuthenticatedUser | null,
  ): Promise<ApplicationDto> {
    return this.applications.create(dto, user);
  }

  @Public()
  @Throttle(APPLICANT)
  @Get(':id')
  @ApiHeader({
    name: 'X-Applicant-Email',
    required: false,
    description: 'The email the application was made with, to see more than its status',
  })
  @ApiOperation({
    summary:
      'One application: all of it for an admin, their own for the applicant, the status otherwise',
  })
  @ApiOkResponse({ type: ApplicationDto })
  get(
    @Param('id', ParseId) id: string,
    @OptionalUser() user: AuthenticatedUser | null,
    @Headers(EMAIL_HEADER) email?: string,
  ): Promise<ApplicationDto> {
    return this.applications.get(id, user, proofOf(user, undefined, email).email);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Correct an applicant’s details or answers' })
  @ApiOkResponse({ type: ApplicationDto })
  update(
    @Param('id', ParseId) id: string,
    @Body() dto: UpdateApplicationDto,
  ): Promise<ApplicationDto> {
    return this.applications.update(id, dto);
  }

  @Patch(':id/status')
  @ApiOperation({ summary: 'Move an application to its next status' })
  @ApiOkResponse({ type: ApplicationDto })
  updateStatus(
    @Param('id', ParseId) id: string,
    @Body() dto: UpdateApplicationStatusDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApplicationDto> {
    return this.applications.updateStatus(id, dto.status, user.id);
  }

  @Post(':id/notes')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Add a review note' })
  @ApiOkResponse({ type: ApplicationDto })
  addNote(
    @Param('id', ParseId) id: string,
    @Body() dto: ApplicationNoteDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApplicationDto> {
    return this.applications.addNote(id, dto.note, user.id);
  }

  @Post(':id/documents')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Attach a file to an application' })
  @ApiOkResponse({ type: ApplicationDto })
  addDocument(
    @Param('id', ParseId) id: string,
    @Body() dto: UploadFileDto,
  ): Promise<ApplicationDto> {
    return this.applications.addDocument(id, dto);
  }

  @Patch(':id/documents/bulk-review')
  @ApiOperation({ summary: 'Approve or reject several onboarding documents' })
  @ApiOkResponse({ type: ApplicationDto })
  bulkReview(
    @Param('id', ParseId) id: string,
    @Body() dto: BulkReviewDocumentsDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApplicationDto> {
    return this.applications.bulkReviewDocuments(id, dto, user.id);
  }

  @Patch(':id/documents/:documentId/review')
  @ApiOperation({ summary: 'Approve or reject one onboarding document' })
  @ApiOkResponse({ type: ApplicationDto })
  review(
    @Param('id', ParseId) id: string,
    @Param('documentId', ParseId) documentId: string,
    @Body() dto: ReviewDocumentDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApplicationDto> {
    return this.applications.reviewDocument(id, documentId, dto, user.id);
  }

  // ── The applicant, proved by the application's email ───────────────────────

  @Public()
  @Throttle(APPLICANT)
  @Post(':id/submit-assessment')
  @HttpCode(HttpStatus.OK)
  @ApplicantEmailHeader()
  @ApiOperation({ summary: 'Move on after the entry test. Safe to repeat.' })
  @ApiOkResponse({ type: ApplicationDto })
  submitAssessment(
    @Param('id', ParseId) id: string,
    @Body() dto: ApplicantProofDto,
    @OptionalUser() user: AuthenticatedUser | null,
    @Headers(EMAIL_HEADER) email?: string,
  ): Promise<ApplicationDto> {
    return this.applicant.submitAssessment(id, proofOf(user, dto.applicantEmail, email));
  }

  @Public()
  @Throttle(APPLICANT)
  @Post(':id/accept-admission')
  @HttpCode(HttpStatus.OK)
  @ApplicantEmailHeader()
  @ApiOperation({ summary: 'Accept an admission offer. Creates the student record.' })
  @ApiOkResponse({ type: ApplicationDto })
  accept(
    @Param('id', ParseId) id: string,
    @Body() dto: AcceptAdmissionDto,
    @OptionalUser() user: AuthenticatedUser | null,
    @Headers(EMAIL_HEADER) email?: string,
  ): Promise<ApplicationDto> {
    return this.applicant.acceptAdmission(
      id,
      proofOf(user, dto.applicantEmail, email),
      dto.termsAcceptedAt,
    );
  }

  @Public()
  @Throttle(APPLICANT)
  @Post(':id/decline-admission')
  @HttpCode(HttpStatus.OK)
  @ApplicantEmailHeader()
  @ApiOperation({ summary: 'Decline an admission offer' })
  @ApiOkResponse({ type: ApplicationDto })
  decline(
    @Param('id', ParseId) id: string,
    @Body() dto: ApplicantProofDto,
    @OptionalUser() user: AuthenticatedUser | null,
    @Headers(EMAIL_HEADER) email?: string,
  ): Promise<ApplicationDto> {
    return this.applicant.declineAdmission(id, proofOf(user, dto.applicantEmail, email));
  }

  @Public()
  @Throttle(APPLICANT)
  @Post(':id/onboarding')
  @HttpCode(HttpStatus.OK)
  @ApplicantEmailHeader()
  @ApiOperation({ summary: 'Submit onboarding: two or three emergency contacts' })
  @ApiOkResponse({ type: ApplicationDto })
  onboarding(
    @Param('id', ParseId) id: string,
    @Body() dto: SubmitOnboardingDto,
    @OptionalUser() user: AuthenticatedUser | null,
    @Headers(EMAIL_HEADER) email?: string,
  ): Promise<ApplicationDto> {
    return this.applicant.submitOnboarding(
      id,
      proofOf(user, dto.applicantEmail, email),
      dto.emergencyContacts,
    );
  }

  @Public()
  @Throttle(UPLOADING)
  @Post(':id/onboarding/documents')
  @HttpCode(HttpStatus.OK)
  @ApplicantEmailHeader()
  @ApiOperation({
    summary: 'Upload an onboarding document (PDF): the applicant, or an admin for them',
  })
  @ApiOkResponse({ type: ApplicationDto })
  uploadOnboardingDocument(
    @Param('id', ParseId) id: string,
    @Body() dto: ApplicantUploadDto,
    @OptionalUser() user: AuthenticatedUser | null,
    @Headers(EMAIL_HEADER) email?: string,
  ): Promise<ApplicationDto> {
    return this.applicant.uploadOnboardingDocument(
      id,
      proofOf(user, dto.applicantEmail, email),
      dto,
    );
  }

  @Public()
  @Throttle(APPLICANT)
  @Post(':id/onboarding/resubmit')
  @HttpCode(HttpStatus.OK)
  @ApplicantEmailHeader()
  @ApiOperation({ summary: 'Resubmit onboarding once rejected documents are replaced' })
  @ApiOkResponse({ type: ApplicationDto })
  resubmit(
    @Param('id', ParseId) id: string,
    @Body() dto: ApplicantProofDto,
    @OptionalUser() user: AuthenticatedUser | null,
    @Headers(EMAIL_HEADER) email?: string,
  ): Promise<ApplicationDto> {
    return this.applicant.resubmitOnboarding(id, proofOf(user, dto.applicantEmail, email));
  }

  @Public()
  @Throttle(APPLICANT)
  @Delete(':id/documents/:documentId')
  @ApplicantEmailHeader()
  @ApiOperation({ summary: 'Remove a rejected document so it can be replaced' })
  @ApiOkResponse({ type: ApplicationDto })
  deleteDocument(
    @Param('id', ParseId) id: string,
    @Param('documentId', ParseId) documentId: string,
    @Query() query: ApplicantProofDto,
    @OptionalUser() user: AuthenticatedUser | null,
    @Headers(EMAIL_HEADER) email?: string,
  ): Promise<ApplicationDto> {
    return this.applicant.deleteRejectedDocument(
      id,
      documentId,
      proofOf(user, query.applicantEmail, email),
    );
  }
}
