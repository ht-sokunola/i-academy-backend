import { ApiProperty } from '@nestjs/swagger';
import { NamedRefDto } from '../../common/dto/named-ref.dto';
import { ApplicationStatus } from '../../generated/prisma/enums';

/** A rate of 0 over 0 records means nothing has been recorded. */
export class ReportMetricsDto {
  @ApiProperty() enrolledStudents!: number;
  @ApiProperty() avgCompletionRate!: number;
  @ApiProperty() enrollments!: number;
  @ApiProperty() avgGrade!: number;
  @ApiProperty() gradedRecords!: number;
  @ApiProperty() overallAttendanceRate!: number;
  @ApiProperty() attendanceRecords!: number;
}

export class FunnelStageDto {
  @ApiProperty() stage!: string;
  @ApiProperty() value!: number;
}

export class ReportStatusCountDto {
  @ApiProperty({ enum: ApplicationStatus, enumName: 'ApplicationStatus' })
  status!: ApplicationStatus;
  @ApiProperty() count!: number;
}

export class MonthlyApplicationsDto {
  @ApiProperty() month!: string;
  @ApiProperty() applications!: number;
  @ApiProperty() accepted!: number;
}

export class CohortProgressDto {
  @ApiProperty({ description: 'Its name' }) cohort!: string;
  @ApiProperty() progress!: number;
  @ApiProperty() progressRecords!: number;
  @ApiProperty() completion!: number;
  @ApiProperty() enrollments!: number;
  @ApiProperty() avgGrade!: number;
  @ApiProperty() gradedRecords!: number;
}

export class ProgressRangeDto {
  @ApiProperty() range!: string;
  @ApiProperty() count!: number;
}

export class WeeklyAttendanceDto {
  @ApiProperty() period!: string;
  @ApiProperty() weekStart!: string;
  @ApiProperty() rate!: number;
  @ApiProperty() records!: number;
}

export class CohortAttendanceDto {
  @ApiProperty({ description: 'Its name' }) cohort!: string;
  @ApiProperty() rate!: number;
  @ApiProperty() records!: number;
  @ApiProperty() target!: number;
}

export class GradeCountDto {
  @ApiProperty() grade!: string;
  @ApiProperty() count!: number;
}

export class AssessmentPerformanceDto {
  @ApiProperty() module!: string;
  @ApiProperty() avgScore!: number;
  @ApiProperty() passRate!: number;
}

export class ReportDto {
  @ApiProperty({ type: ReportMetricsDto }) metrics!: ReportMetricsDto;
  @ApiProperty({ type: [FunnelStageDto] }) applicationFunnel!: FunnelStageDto[];
  @ApiProperty({ type: [ReportStatusCountDto], description: 'Statuses nobody is at are left out' })
  applicationStatus!: ReportStatusCountDto[];
  @ApiProperty({ type: [MonthlyApplicationsDto] }) applicationTrend!: MonthlyApplicationsDto[];
  @ApiProperty({ type: [CohortProgressDto] }) cohortProgress!: CohortProgressDto[];
  @ApiProperty({ type: [ProgressRangeDto] }) studentDistribution!: ProgressRangeDto[];
  @ApiProperty({ type: [WeeklyAttendanceDto] }) attendanceTrend!: WeeklyAttendanceDto[];
  @ApiProperty({ type: [CohortAttendanceDto] }) cohortAttendance!: CohortAttendanceDto[];
  @ApiProperty({ type: [GradeCountDto] }) gradeDistribution!: GradeCountDto[];
  @ApiProperty({ type: [AssessmentPerformanceDto] })
  assessmentPerformance!: AssessmentPerformanceDto[];
  @ApiProperty({ type: [NamedRefDto], description: 'For the cohort filter' })
  cohorts!: NamedRefDto[];
}
