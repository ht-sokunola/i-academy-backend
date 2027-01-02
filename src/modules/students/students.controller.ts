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
  Res,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import {
  ADMIN_ROLES,
  Authenticated,
  Roles,
  STAFF_ROLES,
} from '../../common/decorators/roles.decorator';
import { paged } from '../../common/interceptors/response-envelope.interceptor';
import { ParseId } from '../../common/pipes/parse-id.pipe';
import { ApiPagedResponse } from '../../common/openapi/responses';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { auditRead } from '../audit/audit.middleware';
import { StudentRecordsService } from './student-records.service';
import {
  CreateProgressDto,
  CreateStudentDto,
  ExportStudentsQueryDto,
  GenerateIdCardDto,
  IdCardDto,
  ImportResultDto,
  ImportStudentsDto,
  ListAtRiskStudentsQueryDto,
  ListAttendanceQueryDto,
  ListProgressQueryDto,
  ListStudentsQueryDto,
  RecheckResultDto,
  StudentExportDto,
  UpdateProgressDto,
  UpdateStudentDto,
  UploadStudentDocumentDto,
} from './students.dto';
import { StudentsService } from './students.service';
import {
  AtRiskListExtrasDto,
  AtRiskStudentDto,
  AttendanceRecordDto,
  DocumentVerificationDto,
  ProgressRecordDto,
  StudentDto,
  StudentEnrollmentDto,
  StudentListExtrasDto,
  StudentSummaryDto,
} from './students.responses';

/**
 * `:id` is a student id or the student's user id. Beyond the role on each route, the service
 * checks the caller against the student: an admin, someone teaching their track, or themselves.
 */
@ApiTags('students')
@ApiBearerAuth()
@Roles(...ADMIN_ROLES)
@Controller('students')
export class StudentsController {
  constructor(
    private readonly students: StudentsService,
    private readonly records: StudentRecordsService,
  ) {}

  @Roles(...STAFF_ROLES)
  @Get()
  @ApiOperation({
    summary: 'List students, with a count per status. Trainers and tutors see their tracks only.',
  })
  @ApiPagedResponse(StudentSummaryDto, StudentListExtrasDto)
  async list(@Query() query: ListStudentsQueryDto, @CurrentUser() user: AuthenticatedUser) {
    const result = await this.students.list(query, user);
    return paged(result.students, result.pagination, {
      stats: result.stats,
      averages: result.averages,
      atRisk: result.atRisk,
    });
  }

  // Declared before `:id`, so "at-risk" is never read as a student id.
  @Roles(...STAFF_ROLES)
  @Get('at-risk')
  @ApiOperation({
    summary:
      'Enrolled students below the attendance minimum or failing or missing their assessments, each with the reasons and figures. Trainers and tutors see their tracks only. Nothing is stored.',
  })
  @ApiPagedResponse(AtRiskStudentDto, AtRiskListExtrasDto)
  async atRisk(@Query() query: ListAtRiskStudentsQueryDto, @CurrentUser() user: AuthenticatedUser) {
    const result = await this.students.atRisk(query, user);
    return paged(result.students, result.pagination, {
      counts: result.counts,
      thresholds: result.thresholds,
    });
  }

  // Declared before `:id`, so "export" is never read as a student id.
  @Roles(...STAFF_ROLES)
  @Get('export')
  @ApiOperation({
    summary:
      'Every student matching the list’s filters, as flat rows. Trainers and tutors get their tracks only. Each export is recorded in the audit log.',
  })
  @ApiOkResponse({ type: StudentExportDto })
  async export(
    @Query() query: ExportStudentsQueryDto,
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StudentExportDto> {
    const result = await this.students.export(query, user);
    // Names, emails and phone numbers leave in bulk here, so each export is on the audit log:
    // who (the middleware adds the person and their role), what they filtered by and how many
    // rows went out. Never the rows.
    auditRead(res, {
      rows: result.students.length,
      total: result.total,
      truncated: result.truncated,
      cohortId: query.cohortId,
      trackId: query.trackId,
      status: query.status,
      search: query.search,
    });
    return result;
  }

  @Post()
  @ApiOperation({ summary: 'Make an existing user a student' })
  @ApiCreatedResponse({ type: StudentDto })
  create(@Body() dto: CreateStudentDto): Promise<StudentDto> {
    return this.students.create(dto);
  }

  @Post('import')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Add past graduates of a cohort in bulk' })
  @ApiOkResponse({ type: ImportResultDto })
  import(@Body() dto: ImportStudentsDto): Promise<ImportResultDto> {
    return this.students.importAlumni(dto);
  }

  @Authenticated()
  @Get(':id')
  @ApiOperation({ summary: 'One student: for admins, their teachers and the student' })
  @ApiOkResponse({ type: StudentDto })
  get(
    @Param('id', ParseId) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<StudentDto> {
    return this.students.get(id, user);
  }

  @Authenticated()
  @Patch(':id')
  @ApiOperation({
    summary: 'Change a student. A student may change their own emergency contacts only.',
  })
  @ApiOkResponse({ type: StudentDto })
  update(
    @Param('id', ParseId) id: string,
    @Body() dto: UpdateStudentDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<StudentDto> {
    return this.students.update(id, dto, user);
  }

  @Authenticated()
  @Get(':id/enrollments')
  @ApiOperation({ summary: 'The courses a student is enrolled in, with their progress' })
  @ApiOkResponse({ type: [StudentEnrollmentDto] })
  enrollments(
    @Param('id', ParseId) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<StudentEnrollmentDto[]> {
    return this.students.enrollments(id, user);
  }

  @Get(':id/documents/verification')
  @ApiOperation({ summary: 'How the checks on a student’s onboarding documents went' })
  @ApiOkResponse({ type: DocumentVerificationDto })
  verification(
    @Param('id', ParseId) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<DocumentVerificationDto> {
    return this.students.documentVerification(id, user);
  }

  @Post(':id/documents/verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Run the document checks again' })
  @ApiOkResponse({ type: RecheckResultDto })
  recheck(
    @Param('id', ParseId) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<RecheckResultDto> {
    return this.students.recheckDocuments(id, user);
  }

  @Authenticated()
  @Post(':id/documents')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Add a document to a student’s file (an admin or the student)' })
  @ApiOkResponse({ type: StudentDto })
  uploadDocument(
    @Param('id', ParseId) id: string,
    @Body() dto: UploadStudentDocumentDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<StudentDto> {
    return this.students.uploadDocument(id, dto, user);
  }

  @Authenticated()
  @Delete(':id/documents/:documentId')
  @ApiOperation({ summary: 'Remove a document from a student’s file (an admin or the student)' })
  @ApiOkResponse({ type: StudentDto })
  deleteDocument(
    @Param('id', ParseId) id: string,
    @Param('documentId', ParseId) documentId: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<StudentDto> {
    return this.students.deleteDocument(id, documentId, user);
  }

  @Authenticated()
  @Get(':id/attendance')
  @ApiOperation({
    summary:
      'A student’s attendance: the ended meetings they were invited to and have been marked for',
  })
  @ApiPagedResponse(AttendanceRecordDto)
  async attendance(
    @Param('id', ParseId) id: string,
    @Query() query: ListAttendanceQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const result = await this.records.listAttendance(id, query, user);
    return paged(result.attendance, result.pagination);
  }

  @Authenticated()
  @Get(':id/progress')
  @ApiOperation({ summary: 'A student’s progress milestones' })
  @ApiPagedResponse(ProgressRecordDto)
  async progress(
    @Param('id', ParseId) id: string,
    @Query() query: ListProgressQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const result = await this.records.listProgress(id, query, user);
    return paged(result.progress, result.pagination);
  }

  @Roles(...STAFF_ROLES)
  @Post(':id/progress')
  @ApiOperation({ summary: 'Record a progress milestone' })
  @ApiCreatedResponse({ type: ProgressRecordDto })
  createProgress(
    @Param('id', ParseId) id: string,
    @Body() dto: CreateProgressDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ProgressRecordDto> {
    return this.records.createProgress(id, dto, user);
  }

  @Roles(...STAFF_ROLES)
  @Patch(':id/progress/:progressId')
  @ApiOperation({ summary: 'Correct a progress milestone' })
  @ApiOkResponse({ type: ProgressRecordDto })
  updateProgress(
    @Param('id', ParseId) id: string,
    @Param('progressId', ParseId) progressId: string,
    @Body() dto: UpdateProgressDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ProgressRecordDto> {
    return this.records.updateProgress(id, progressId, dto, user);
  }

  @Authenticated()
  @Post(':id/id-card')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'A student’s ID card as printable HTML (an admin or the student)' })
  @ApiOkResponse({ type: IdCardDto })
  idCard(
    @Param('id', ParseId) id: string,
    @Body() dto: GenerateIdCardDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<IdCardDto> {
    return this.students.idCard(id, dto.imageBase64, user);
  }
}
