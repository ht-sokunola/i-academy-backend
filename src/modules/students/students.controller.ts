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
import {
  ADMIN_ROLES,
  Authenticated,
  Roles,
  STAFF_ROLES,
} from '../../common/decorators/roles.decorator';
import { paged } from '../../common/interceptors/response-envelope.interceptor';
import { ParseId } from '../../common/pipes/parse-id.pipe';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { StudentRecordsService } from './student-records.service';
import {
  CreateAttendanceDto,
  CreateProgressDto,
  CreateStudentDto,
  GenerateIdCardDto,
  IdCardDto,
  ImportResultDto,
  ImportStudentsDto,
  ListAttendanceQueryDto,
  ListProgressQueryDto,
  ListStudentsQueryDto,
  RecheckResultDto,
  UpdateAttendanceDto,
  UpdateProgressDto,
  UpdateStudentDto,
  UploadStudentDocumentDto,
} from './students.dto';
import { StudentsService } from './students.service';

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
  async list(@Query() query: ListStudentsQueryDto, @CurrentUser() user: AuthenticatedUser) {
    const result = await this.students.list(query, user);
    return paged(result.students, result.pagination, { stats: result.stats });
  }

  @Post()
  @ApiOperation({ summary: 'Make an existing user a student' })
  @ApiCreatedResponse({ description: 'The student' })
  create(@Body() dto: CreateStudentDto) {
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
  get(@Param('id', ParseId) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.students.get(id, user);
  }

  @Authenticated()
  @Patch(':id')
  @ApiOperation({
    summary: 'Change a student. A student may change their own emergency contacts only.',
  })
  update(
    @Param('id', ParseId) id: string,
    @Body() dto: UpdateStudentDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.students.update(id, dto, user);
  }

  @Authenticated()
  @Get(':id/enrollments')
  @ApiOperation({ summary: 'The courses a student is enrolled in, with their progress' })
  enrollments(@Param('id', ParseId) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.students.enrollments(id, user);
  }

  @Get(':id/documents/verification')
  @ApiOperation({ summary: 'How the checks on a student’s onboarding documents went' })
  verification(@Param('id', ParseId) id: string, @CurrentUser() user: AuthenticatedUser) {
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
  uploadDocument(
    @Param('id', ParseId) id: string,
    @Body() dto: UploadStudentDocumentDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.students.uploadDocument(id, dto, user);
  }

  @Authenticated()
  @Delete(':id/documents/:documentId')
  @ApiOperation({ summary: 'Remove a document from a student’s file (an admin or the student)' })
  deleteDocument(
    @Param('id', ParseId) id: string,
    @Param('documentId', ParseId) documentId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.students.deleteDocument(id, documentId, user);
  }

  @Authenticated()
  @Get(':id/attendance')
  @ApiOperation({ summary: 'A student’s attendance' })
  async attendance(
    @Param('id', ParseId) id: string,
    @Query() query: ListAttendanceQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const result = await this.records.listAttendance(id, query, user);
    return paged(result.attendance, result.pagination);
  }

  @Roles(...STAFF_ROLES)
  @Post(':id/attendance')
  @ApiOperation({ summary: 'Record attendance for a session' })
  createAttendance(
    @Param('id', ParseId) id: string,
    @Body() dto: CreateAttendanceDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.records.createAttendance(id, dto, user);
  }

  @Roles(...STAFF_ROLES)
  @Patch(':id/attendance/:attendanceId')
  @ApiOperation({ summary: 'Correct an attendance record' })
  updateAttendance(
    @Param('id', ParseId) id: string,
    @Param('attendanceId', ParseId) attendanceId: string,
    @Body() dto: UpdateAttendanceDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.records.updateAttendance(id, attendanceId, dto, user);
  }

  @Authenticated()
  @Get(':id/progress')
  @ApiOperation({ summary: 'A student’s progress milestones' })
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
  createProgress(
    @Param('id', ParseId) id: string,
    @Body() dto: CreateProgressDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.records.createProgress(id, dto, user);
  }

  @Roles(...STAFF_ROLES)
  @Patch(':id/progress/:progressId')
  @ApiOperation({ summary: 'Correct a progress milestone' })
  updateProgress(
    @Param('id', ParseId) id: string,
    @Param('progressId', ParseId) progressId: string,
    @Body() dto: UpdateProgressDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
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
