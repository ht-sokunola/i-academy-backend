import { ApiProperty } from '@nestjs/swagger';
import {
  ApplicationStatus,
  CohortStatus,
  EnrollmentStatus,
  ProgressStatus,
  Role,
  UserStatus,
} from '../../generated/prisma/enums';

export class StudentMetricsDto {
  @ApiProperty() attendanceRate!: number;
  @ApiProperty({ description: 'Marked sessions behind the rate: 0 means none, not 0%' })
  attendanceRecords!: number;
  @ApiProperty() coursesEnrolled!: number;
  @ApiProperty() assignmentsPending!: number;
  @ApiProperty() overallProgress!: number;
}

export class DashboardCohortDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: CohortStatus, enumName: 'CohortStatus' }) status!: CohortStatus;
  @ApiProperty({ format: 'date-time' }) startDate!: string;
  @ApiProperty({ format: 'date-time' }) endDate!: string;
  @ApiProperty({ description: 'Percent of its dates gone by' }) progress!: number;
}

export class StudentDashboardCohortDto extends DashboardCohortDto {
  @ApiProperty({ type: String, nullable: true }) trackName!: string | null;
}

export class UpcomingSessionDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() title!: string;
  @ApiProperty({ format: 'date-time' }) sessionDate!: string;
  @ApiProperty({ format: 'date-time' }) endTime!: string;
  @ApiProperty() timezone!: string;
}

export class RecentProgressDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() milestone!: string;
  @ApiProperty() courseName!: string;
  @ApiProperty({ enum: ProgressStatus, enumName: 'ProgressStatus' }) status!: ProgressStatus;
  @ApiProperty({ type: Number, nullable: true }) score!: number | null;
  @ApiProperty({ format: 'date-time' }) recordedAt!: string;
}

export class StudentDashboardDto {
  @ApiProperty({ type: StudentMetricsDto }) metrics!: StudentMetricsDto;
  @ApiProperty({ type: StudentDashboardCohortDto, nullable: true })
  cohort!: StudentDashboardCohortDto | null;
  @ApiProperty({ type: [UpcomingSessionDto] }) upcomingSessions!: UpcomingSessionDto[];
  @ApiProperty({ type: [RecentProgressDto] }) recentProgress!: RecentProgressDto[];
}

export class TrainerMetricsDto {
  @ApiProperty() totalStudents!: number;
  @ApiProperty() cohortsAssigned!: number;
  @ApiProperty() atRiskStudents!: number;
  @ApiProperty() sessionsThisWeek!: number;
  @ApiProperty() averageAttendanceRate!: number;
  @ApiProperty({ description: 'Marked places behind the rate: 0 means none, not 0%' })
  attendanceRecords!: number;
}

export class CohortFiguresDto extends DashboardCohortDto {
  @ApiProperty() studentCount!: number;
  @ApiProperty() maxStudents!: number;
}

export class AssignedCohortDto extends CohortFiguresDto {
  @ApiProperty({ description: 'Every track they teach there, separated by commas' })
  trackName!: string;
}

export class StudentActivityDto {
  @ApiProperty() id!: string;
  @ApiProperty() studentName!: string;
  @ApiProperty({ enum: ['attendance', 'progress'] }) type!: 'attendance' | 'progress';
  @ApiProperty() detail!: string;
  @ApiProperty({ format: 'date-time' }) recordedAt!: string;
}

export class TrainerDashboardDto {
  @ApiProperty({ type: TrainerMetricsDto }) metrics!: TrainerMetricsDto;
  @ApiProperty({ type: [AssignedCohortDto] }) assignedCohorts!: AssignedCohortDto[];
  @ApiProperty({ type: [StudentActivityDto] }) recentStudentActivity!: StudentActivityDto[];
}

/** Changes made in the last day; reads are not counted. */
export class ApiHealthDto {
  @ApiProperty() totalRequests!: number;
  @ApiProperty() successCount!: number;
  @ApiProperty() clientErrors!: number;
  @ApiProperty() serverErrors!: number;
  @ApiProperty() avgResponseTime!: number;
}

export class RequestsPerHourDto {
  @ApiProperty() hour!: string;
  @ApiProperty() count!: number;
}

export class RecentErrorDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() method!: string;
  @ApiProperty() path!: string;
  @ApiProperty() statusCode!: number;
  @ApiProperty({ type: String, nullable: true }) userEmail!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class UsersPerRoleDto {
  @ApiProperty({ enum: Role, enumName: 'Role' }) role!: Role;
  @ApiProperty() count!: number;
}

export class UsersPerStatusDto {
  @ApiProperty({ enum: UserStatus, enumName: 'UserStatus' }) status!: UserStatus;
  @ApiProperty() count!: number;
}

export class AccountFiguresDto {
  @ApiProperty() total!: number;
  @ApiProperty({ type: [UsersPerRoleDto] }) byRole!: UsersPerRoleDto[];
  @ApiProperty({ type: [UsersPerStatusDto] }) byStatus!: UsersPerStatusDto[];
  @ApiProperty() recentSignups!: number;
  @ApiProperty() lockedAccounts!: number;
}

export class EmailHealthDto {
  @ApiProperty() totalSent!: number;
  @ApiProperty() successCount!: number;
  @ApiProperty() failCount!: number;
  @ApiProperty() pendingCount!: number;
}

export class SuperAdminDashboardDto {
  @ApiProperty({ type: ApiHealthDto }) apiHealth!: ApiHealthDto;
  @ApiProperty({ type: [RequestsPerHourDto] }) requestTrend!: RequestsPerHourDto[];
  @ApiProperty({ type: [RecentErrorDto] }) recentErrors!: RecentErrorDto[];
  @ApiProperty({ type: AccountFiguresDto }) users!: AccountFiguresDto;
  @ApiProperty({ type: EmailHealthDto }) emailHealth!: EmailHealthDto;
}

export class CohortMetricsDto {
  @ApiProperty() totalStudents!: number;
  @ApiProperty() activeStudents!: number;
  @ApiProperty() atRiskStudents!: number;
  @ApiProperty() attendanceRate!: number;
  @ApiProperty() attendanceRecords!: number;
  @ApiProperty() completionRate!: number;
  @ApiProperty() overallProgress!: number;
}

export class AttendanceCountsDto {
  @ApiProperty() present!: number;
  @ApiProperty() absent!: number;
}

export class TopPerformerDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() email!: string;
  @ApiProperty() avgScore!: number;
  @ApiProperty() completedMilestones!: number;
  @ApiProperty() totalMilestones!: number;
}

export class EnrollmentStatusCountDto {
  @ApiProperty({ enum: EnrollmentStatus, enumName: 'EnrollmentStatus' }) status!: EnrollmentStatus;
  @ApiProperty() count!: number;
  @ApiProperty() color!: string;
}

/** Once the current cohort has started: its students. */
export class CohortDashboardDto {
  @ApiProperty({ enum: ['cohort'] }) phase!: 'cohort';
  @ApiProperty({ type: CohortFiguresDto }) currentCohort!: CohortFiguresDto;
  @ApiProperty({ type: CohortMetricsDto }) metrics!: CohortMetricsDto;
  @ApiProperty({ type: AttendanceCountsDto }) attendanceSummary!: AttendanceCountsDto;
  @ApiProperty({ type: [TopPerformerDto] }) topPerformers!: TopPerformerDto[];
  @ApiProperty({ type: [EnrollmentStatusCountDto] })
  enrollmentStatusDistribution!: EnrollmentStatusCountDto[];
  @ApiProperty({ type: [StudentActivityDto] }) recentActivity!: StudentActivityDto[];
}

export class ApplicationMetricsDto {
  @ApiProperty() totalApplications!: number;
  @ApiProperty() pendingReviews!: number;
  @ApiProperty() assessmentsScheduled!: number;
}

export class ApplicationStatusCountDto {
  @ApiProperty({ enum: ApplicationStatus, enumName: 'ApplicationStatus' })
  status!: ApplicationStatus;
  @ApiProperty() count!: number;
  @ApiProperty() color!: string;
}

export class ApplicationsPerMonthDto {
  @ApiProperty() month!: string;
  @ApiProperty() count!: number;
}

export class RecentApplicationDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() cohortName!: string;
  @ApiProperty({ enum: ApplicationStatus, enumName: 'ApplicationStatus' })
  status!: ApplicationStatus;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

/** Before the current cohort starts, or with none: its applications. */
export class ApplicationsDashboardDto {
  @ApiProperty({ enum: ['applications'] }) phase!: 'applications';
  @ApiProperty({ type: CohortFiguresDto, nullable: true }) currentCohort!: CohortFiguresDto | null;
  @ApiProperty({ type: ApplicationMetricsDto }) metrics!: ApplicationMetricsDto;
  @ApiProperty({ type: [ApplicationStatusCountDto] })
  applicationStatusDistribution!: ApplicationStatusCountDto[];
  @ApiProperty({ type: [ApplicationsPerMonthDto] }) applicationsTrend!: ApplicationsPerMonthDto[];
  @ApiProperty({ type: [RecentApplicationDto] }) recentApplications!: RecentApplicationDto[];
}
