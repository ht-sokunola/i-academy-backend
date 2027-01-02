import { ApiExtraModels, ApiProperty, getSchemaPath } from '@nestjs/swagger';
import { NamedRefDto } from '../../common/dto/named-ref.dto';
import { PersonDto } from '../users/dto/person.dto';
import {
  CohortStatus,
  EnrollmentStatus,
  ProgressStatus,
  StudentStatus,
  TrackStatus,
} from '../../generated/prisma/enums';

export class StudentCohortDto extends NamedRefDto {
  @ApiProperty({ enum: CohortStatus, enumName: 'CohortStatus' }) status!: CohortStatus;
  @ApiProperty({ format: 'date-time' }) startDate!: string;
  @ApiProperty({ format: 'date-time' }) endDate!: string;
}

export class StudentTrackDto extends NamedRefDto {
  @ApiProperty({ enum: TrackStatus, enumName: 'TrackStatus' }) status!: TrackStatus;
}

export class CourseRefDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
  @ApiProperty() title!: string;
}

export class LatestProgressDto {
  @ApiProperty() milestone!: string;
  @ApiProperty({ enum: ProgressStatus, enumName: 'ProgressStatus' }) status!: ProgressStatus;
  @ApiProperty({ type: Number, nullable: true }) score!: number | null;
  @ApiProperty({ format: 'date-time' }) recordedAt!: string;
}

export class EnrollmentSummaryDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ type: CourseRefDto }) course!: CourseRefDto;
  @ApiProperty({ enum: EnrollmentStatus, enumName: 'EnrollmentStatus' }) status!: EnrollmentStatus;
  @ApiProperty({ format: 'date-time' }) startDate!: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) completionDate!:
    string | null;
  @ApiProperty() progressCount!: number;
  @ApiProperty({ type: LatestProgressDto, nullable: true })
  latestProgress!: LatestProgressDto | null;
}

export class StudentProgressSummaryDto {
  @ApiProperty() enrollmentCount!: number;
  @ApiProperty() completedCount!: number;
  @ApiProperty({ type: String, nullable: true }) latestMilestone!: string | null;
  @ApiProperty({ enum: ProgressStatus, enumName: 'ProgressStatus', nullable: true })
  latestMilestoneStatus!: ProgressStatus | null;
  @ApiProperty({ type: Number, nullable: true }) averageScore!: number | null;
  @ApiProperty({ type: [EnrollmentSummaryDto] }) enrollments!: EnrollmentSummaryDto[];
}

/** The student as lists show them. */
export class StudentSummaryDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() studentNumber!: string;
  @ApiProperty({ type: PersonDto }) user!: PersonDto;
  @ApiProperty({ type: StudentCohortDto, nullable: true }) cohort!: StudentCohortDto | null;
  @ApiProperty({ type: StudentTrackDto, nullable: true }) track!: StudentTrackDto | null;
  @ApiProperty({ format: 'date-time' }) enrollmentDate!: string;
  @ApiProperty({ enum: StudentStatus, enumName: 'StudentStatus' }) status!: StudentStatus;
  @ApiProperty({ type: StudentProgressSummaryDto }) progress!: StudentProgressSummaryDto;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class StudentEmergencyContactDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() relationship!: string;
  @ApiProperty() phone!: string;
  @ApiProperty({ type: String, nullable: true }) email!: string | null;
  @ApiProperty({ type: String, nullable: true }) address!: string | null;
}

export class StudentDocumentDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() fileKey!: string;
  @ApiProperty() fileName!: string;
  @ApiProperty({ type: String, nullable: true }) fileType!: string | null;
  @ApiProperty({ format: 'date-time' }) uploadedAt!: string;
  @ApiProperty({ description: 'A link that works for a short time' }) url!: string;
}

export class OnboardingDocumentDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() fileName!: string;
  @ApiProperty({ type: String, nullable: true }) fileType!: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'What the student was asked for' })
  documentType!: string | null;
  @ApiProperty({ format: 'date-time' }) uploadedAt!: string;
  @ApiProperty({ description: 'A link that works for a short time' }) url!: string;
  @ApiProperty({ enum: ['pending', 'approved', 'rejected'], nullable: true }) reviewStatus!:
    'pending' | 'approved' | 'rejected' | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) reviewedAt!: string | null;
  @ApiProperty({ type: String, nullable: true }) rejectionReason!: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'pending, completed, failed or skipped; null when never checked',
  })
  automaticCheckStatus!: string | null;
}

/** One student in full. */
export class StudentDto extends StudentSummaryDto {
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) graduationDate!:
    string | null;
  @ApiProperty({ type: 'object', additionalProperties: true, nullable: true }) extras!: Record<
    string,
    unknown
  > | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true, description: 'Null for a teacher' })
  applicationId!: string | null;
  @ApiProperty({ type: [StudentEmergencyContactDto] })
  emergencyContacts!: StudentEmergencyContactDto[];
  @ApiProperty({ type: [StudentDocumentDto], description: 'Empty for a teacher' })
  documents!: StudentDocumentDto[];
  @ApiProperty({
    type: [OnboardingDocumentDto],
    description: 'Kept on the application. Empty for a teacher',
  })
  onboardingDocuments!: OnboardingDocumentDto[];
}

/** A figure is null when nothing has been recorded. */
export class StudentAveragesDto {
  @ApiProperty({ type: Number, nullable: true }) attendanceRate!: number | null;
  @ApiProperty() attendanceRecords!: number;
  @ApiProperty({ type: Number, nullable: true }) averageScore!: number | null;
  @ApiProperty() scoreRecords!: number;
}

export class StudentListExtrasDto {
  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'number' },
    description:
      'Students at each status that has any, by StudentStatus, whatever status is asked for',
  })
  stats!: Record<string, number>;
  @ApiProperty({ type: StudentAveragesDto }) averages!: StudentAveragesDto;
  @ApiProperty() atRisk!: number;
}

export class AtRiskPersonDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() email!: string;
  @ApiProperty({ type: String, nullable: true }) firstName!: string | null;
  @ApiProperty({ type: String, nullable: true }) lastName!: string | null;
}

export class AtRiskAttendanceDto {
  @ApiProperty() attended!: number;
  @ApiProperty() marked!: number;
  @ApiProperty({ description: 'Whole percent' }) rate!: number;
}

export class AtRiskAssessmentsDto {
  @ApiProperty() passed!: number;
  @ApiProperty() failed!: number;
  @ApiProperty() missed!: number;
  @ApiProperty() concluded!: number;
  @ApiProperty({ description: 'Whole percent' }) passRate!: number;
}

export class LowAttendanceReasonDto {
  @ApiProperty({ enum: ['attendance_below_minimum'] }) code!: 'attendance_below_minimum';
  @ApiProperty() attended!: number;
  @ApiProperty() marked!: number;
  @ApiProperty() rate!: number;
  @ApiProperty() minimum!: number;
  @ApiProperty() minimumMarked!: number;
}

export class AssessmentReasonDto {
  @ApiProperty({ enum: ['assessments_failed', 'assessments_missed'] }) code!:
    'assessments_failed' | 'assessments_missed';
  @ApiProperty() count!: number;
  @ApiProperty() concluded!: number;
  @ApiProperty() passRate!: number;
  @ApiProperty() minimum!: number;
}

@ApiExtraModels(LowAttendanceReasonDto, AssessmentReasonDto)
export class AtRiskStudentDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() studentNumber!: string;
  @ApiProperty({ enum: StudentStatus, enumName: 'StudentStatus' }) status!: StudentStatus;
  @ApiProperty({ type: AtRiskPersonDto }) user!: AtRiskPersonDto;
  @ApiProperty({ type: NamedRefDto, nullable: true }) cohort!: NamedRefDto | null;
  @ApiProperty({ type: NamedRefDto, nullable: true }) track!: NamedRefDto | null;
  @ApiProperty({ type: AtRiskAttendanceDto, nullable: true })
  attendance!: AtRiskAttendanceDto | null;
  @ApiProperty({ type: AtRiskAssessmentsDto, nullable: true })
  assessments!: AtRiskAssessmentsDto | null;
  @ApiProperty({
    type: 'array',
    items: {
      oneOf: [
        { $ref: getSchemaPath(LowAttendanceReasonDto) },
        { $ref: getSchemaPath(AssessmentReasonDto) },
      ],
    },
  })
  reasons!: (LowAttendanceReasonDto | AssessmentReasonDto)[];
}

export class AtRiskCountsDto {
  @ApiProperty() students!: number;
  @ApiProperty() atRisk!: number;
  @ApiProperty({ description: 'With a marked session or a concluded assessment' })
  measured!: number;
  @ApiProperty() notMeasured!: number;
}

export class AtRiskThresholdsDto {
  @ApiProperty() attendancePercentage!: number;
  @ApiProperty() minMarkedSessions!: number;
  @ApiProperty() assessmentPassPercentage!: number;
}

export class AtRiskListExtrasDto {
  @ApiProperty({ type: AtRiskCountsDto }) counts!: AtRiskCountsDto;
  @ApiProperty({ type: AtRiskThresholdsDto }) thresholds!: AtRiskThresholdsDto;
}

export class EnrollmentMilestoneDto extends LatestProgressDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
}

export class StudentEnrollmentDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ type: CourseRefDto }) course!: CourseRefDto;
  @ApiProperty({ enum: EnrollmentStatus, enumName: 'EnrollmentStatus' }) status!: EnrollmentStatus;
  @ApiProperty({ format: 'date-time' }) startDate!: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) completionDate!:
    string | null;
  @ApiProperty({ type: [EnrollmentMilestoneDto] }) progress!: EnrollmentMilestoneDto[];
}

export class AttendanceRecordDto {
  @ApiProperty({ format: 'uuid', description: 'The meeting’s id' }) id!: string;
  @ApiProperty({ format: 'uuid' }) meetingId!: string;
  @ApiProperty() title!: string;
  @ApiProperty({ format: 'date-time' }) sessionDate!: string;
  @ApiProperty({ format: 'date-time' }) endTime!: string;
  @ApiProperty() timezone!: string;
  @ApiProperty({ enum: ['PRESENT', 'ABSENT'] }) status!: 'PRESENT' | 'ABSENT';
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) joinTime!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) leaveTime!: string | null;
}

export class ProgressEnrollmentDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ type: CourseRefDto }) course!: CourseRefDto;
}

export class ProgressRecordDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ type: ProgressEnrollmentDto }) enrollment!: ProgressEnrollmentDto;
  @ApiProperty() milestone!: string;
  @ApiProperty({ enum: ProgressStatus, enumName: 'ProgressStatus' }) status!: ProgressStatus;
  @ApiProperty({ type: Number, nullable: true }) score!: number | null;
  @ApiProperty({ type: 'object', additionalProperties: true, nullable: true }) metadata!: Record<
    string,
    unknown
  > | null;
  @ApiProperty({ format: 'date-time' }) recordedAt!: string;
}

export class RequiredDocumentDto {
  @ApiProperty() type!: string;
  @ApiProperty() label!: string;
}

export class EnrolmentCheckDto {
  @ApiProperty() ready!: boolean;
  @ApiProperty({ type: [RequiredDocumentDto] }) required!: RequiredDocumentDto[];
  @ApiProperty({ type: [RequiredDocumentDto] }) missing!: RequiredDocumentDto[];
  @ApiProperty() pendingReview!: number;
  @ApiProperty() rejected!: number;
}

export class DocumentReviewDto {
  @ApiProperty({ enum: ['pending', 'approved', 'rejected'] }) status!:
    'pending' | 'approved' | 'rejected';
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) reviewedAt!: string | null;
  @ApiProperty({ type: String, nullable: true }) rejectionReason!: string | null;
}

export class AutomaticCheckDto {
  @ApiProperty({ description: 'pending, completed, failed or skipped' }) status!: string;
  @ApiProperty({ type: String, nullable: true }) error!: string | null;
  @ApiProperty({ type: String, nullable: true }) detectedType!: string | null;
  @ApiProperty({ type: Number, nullable: true }) confidence!: number | null;
  @ApiProperty({ type: Boolean, nullable: true }) signatureDetected!: boolean | null;
  @ApiProperty({ type: Number, nullable: true }) signatureConfidence!: number | null;
  @ApiProperty() typeMismatch!: boolean;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) processedAt!: string | null;
}

/** The flat fields repeat `review` and `automaticCheck` under their older names. */
export class CheckedDocumentDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() fileKey!: string;
  @ApiProperty() fileName!: string;
  @ApiProperty({ type: String, nullable: true }) fileType!: string | null;
  @ApiProperty({ type: String, nullable: true }) documentType!: string | null;
  @ApiProperty() url!: string;
  @ApiProperty({ format: 'date-time' }) uploadedAt!: string;
  @ApiProperty({
    type: DocumentReviewDto,
    nullable: true,
    description: 'Null for a file an admin attached',
  })
  review!: DocumentReviewDto | null;
  @ApiProperty({
    type: AutomaticCheckDto,
    nullable: true,
    description: 'Null when never put forward',
  })
  automaticCheck!: AutomaticCheckDto | null;
  @ApiProperty({ type: String, nullable: true }) ocrStatus!: string | null;
  @ApiProperty({ type: String, nullable: true }) ocrError!: string | null;
  @ApiProperty({ type: String, nullable: true }) classifiedType!: string | null;
  @ApiProperty({ type: Number, nullable: true }) classificationConf!: number | null;
  @ApiProperty({ type: Boolean, nullable: true }) signatureDetected!: boolean | null;
  @ApiProperty({ type: Number, nullable: true }) signatureConf!: number | null;
  @ApiProperty() typeMismatch!: boolean;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) ocrProcessedAt!:
    string | null;
  @ApiProperty({ type: String, nullable: true }) reviewStatus!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) reviewedAt!: string | null;
  @ApiProperty({ type: String, nullable: true }) rejectionReason!: string | null;
}

export class ReviewSummaryDto {
  @ApiProperty() total!: number;
  @ApiProperty() pendingReview!: number;
  @ApiProperty() approved!: number;
  @ApiProperty() rejected!: number;
}

export class AutomaticCheckSummaryDto {
  @ApiProperty() total!: number;
  @ApiProperty() completed!: number;
  @ApiProperty() failed!: number;
  @ApiProperty() pending!: number;
  @ApiProperty() skipped!: number;
  @ApiProperty() allSigned!: boolean;
  @ApiProperty() hasTypeMismatch!: boolean;
}

export class DocumentVerificationDto {
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) applicationId!: string | null;
  @ApiProperty({ type: EnrolmentCheckDto, nullable: true, description: 'Null with no application' })
  enrolment!: EnrolmentCheckDto | null;
  @ApiProperty({ type: [CheckedDocumentDto] }) documents!: CheckedDocumentDto[];
  @ApiProperty({ type: ReviewSummaryDto }) reviewSummary!: ReviewSummaryDto;
  @ApiProperty({ type: AutomaticCheckSummaryDto }) automaticCheckSummary!: AutomaticCheckSummaryDto;
  @ApiProperty({
    type: AutomaticCheckSummaryDto,
    description: 'The automatic check’s counts under their older name',
  })
  summary!: AutomaticCheckSummaryDto;
}
