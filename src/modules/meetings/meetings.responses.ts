import { ApiProperty } from '@nestjs/swagger';
import { NamedRefDto } from '../../common/dto/named-ref.dto';
import { ATTENDANCE_MARKS, MEETING_STATUSES, type MeetingStatus } from './meetings.dto';
import { MEETING_PROVIDERS, type MeetingProviderName } from './providers/meeting-provider';

export class MyAttendanceDto {
  @ApiProperty({ enum: ATTENDANCE_MARKS }) status!: (typeof ATTENDANCE_MARKS)[number];
  @ApiProperty({ type: Boolean, nullable: true, description: 'Null until marked' }) attended!:
    boolean | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) join_time!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) leave_time!: string | null;
}

export class ParticipantAttendanceDto {
  @ApiProperty({ description: 'Their email' }) id!: string;
  @ApiProperty() email!: string;
  @ApiProperty({ type: String, nullable: true }) name!: string | null;
  @ApiProperty() role!: string;
  @ApiProperty() response_status!: string;
  @ApiProperty() attended!: boolean;
  @ApiProperty({ enum: ATTENDANCE_MARKS }) attendance_status!: (typeof ATTENDANCE_MARKS)[number];
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) join_time!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) leave_time!: string | null;
  @ApiProperty({ type: Number, nullable: true }) duration_minutes!: number | null;
}

export class MeetingDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() title!: string;
  @ApiProperty() description!: string;
  @ApiProperty({ description: 'scheduled or adhoc' }) meeting_type!: string;
  @ApiProperty({ enum: MEETING_STATUSES }) status!: (typeof MEETING_STATUSES)[number];
  @ApiProperty({ format: 'date-time' }) start_time!: string;
  @ApiProperty({ format: 'date-time' }) end_time!: string;
  @ApiProperty() timezone!: string;
  @ApiProperty() duration_minutes!: number;
  @ApiProperty({ description: 'Where the call is held, or none' }) provider!: string;
  @ApiProperty() join_url!: string;
  @ApiProperty() join_web_url!: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Null unless the caller runs the meeting',
  })
  host_url!: string | null;
  @ApiProperty({ type: String, nullable: true }) passcode!: string | null;
  @ApiProperty() dial_in_url!: string;
  @ApiProperty() conference_id!: string;
  @ApiProperty({ format: 'uuid' }) organizer_id!: string;
  @ApiProperty() organizer_email!: string;
  @ApiProperty() organizer_name!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) cohort_id!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) track_id!: string | null;
  @ApiProperty() is_recording_enabled!: boolean;
  @ApiProperty({
    type: [ParticipantAttendanceDto],
    description: 'Empty unless the caller runs the meeting',
  })
  participants!: ParticipantAttendanceDto[];
  @ApiProperty({
    type: MyAttendanceDto,
    nullable: true,
    description: 'The caller’s own; null for staff and for someone not invited',
  })
  my_attendance!: MyAttendanceDto | null;
  @ApiProperty() participant_count!: number;
  @ApiProperty({ format: 'date-time' }) created_at!: string;
  @ApiProperty({ format: 'date-time' }) updated_at!: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) cancelled_at!: string | null;
  @ApiProperty({ type: String, nullable: true }) cancellation_reason!: string | null;
}

export class MeetingListDto {
  @ApiProperty({ type: [MeetingDto] }) meetings!: MeetingDto[];
  @ApiProperty() total!: number;
  @ApiProperty() skip!: number;
  @ApiProperty() limit!: number;
  @ApiProperty() has_more!: boolean;
}

export class MeetingParticipantDto {
  @ApiProperty() email!: string;
  @ApiProperty() name!: string;
  @ApiProperty() role!: string;
}

export class MeetingAttendanceDto {
  @ApiProperty({ format: 'uuid' }) meeting_id!: string;
  @ApiProperty() meeting_title!: string;
  @ApiProperty({ format: 'date-time' }) meeting_start_time!: string;
  @ApiProperty({ format: 'date-time' }) meeting_end_time!: string;
  @ApiProperty() meeting_duration_minutes!: number;
  @ApiProperty() total_participant_count!: number;
  @ApiProperty() attended_count!: number;
  @ApiProperty() attendance_rate!: number;
  @ApiProperty({ type: String, enum: [null], nullable: true }) synced_at!: null;
  @ApiProperty() sync_status!: string;
  @ApiProperty({ type: [ParticipantAttendanceDto] }) records!: ParticipantAttendanceDto[];
}

export class MeetingAttendanceSummaryDto {
  @ApiProperty({ format: 'uuid' }) meeting_id!: string;
  @ApiProperty() total_invited!: number;
  @ApiProperty() total_attended!: number;
  @ApiProperty() attendance_rate!: number;
  @ApiProperty() average_attendance_minutes!: number;
  @ApiProperty() average_attendance_percentage!: number;
  @ApiProperty() fully_attended_count!: number;
  @ApiProperty() partially_attended_count!: number;
  @ApiProperty() absent_count!: number;
}

export class AttendanceRecomputedDto {
  @ApiProperty({ format: 'uuid' }) meeting_id!: string;
  @ApiProperty() recomputed_count!: number;
  @ApiProperty() updated_participants!: number;
  @ApiProperty() message!: string;
}

export class AttendanceSyncedDto extends AttendanceRecomputedDto {
  @ApiProperty() provider!: string;
  @ApiProperty({ description: 'Invited people the provider reported times for' })
  synced_count!: number;
  @ApiProperty({ description: 'Joins that match no invited email' }) unmatched_count!: number;
}

export class AttendanceSessionDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() title!: string;
  @ApiProperty({ format: 'date-time' }) start_time!: string;
  @ApiProperty({ format: 'date-time' }) end_time!: string;
  @ApiProperty() timezone!: string;
  @ApiProperty({ enum: MEETING_STATUSES }) status!: (typeof MEETING_STATUSES)[number];
  @ApiProperty({
    enum: [...MEETING_STATUSES, 'needs_entry', 'recorded'],
    description:
      'What the register needs next. A meeting that is over is needs_entry or recorded, never completed',
  })
  state!: MeetingStatus | 'needs_entry' | 'recorded';
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) cohort_id!: string | null;
  @ApiProperty({ type: String, nullable: true }) cohort_name!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) track_id!: string | null;
  @ApiProperty({ type: String, nullable: true }) track_name!: string | null;
  @ApiProperty() organizer_name!: string;
  @ApiProperty() expected_count!: number;
  @ApiProperty() attended_count!: number;
  @ApiProperty() unmarked_count!: number;
  @ApiProperty({ type: Number, nullable: true, description: 'Null before it starts' })
  attendance_rate!: number | null;
  @ApiProperty() can_manage!: boolean;
}

export class AttendanceStatsDto {
  @ApiProperty({ type: Number, nullable: true }) overall_attendance_rate!: number | null;
  @ApiProperty() attended_count!: number;
  @ApiProperty() marked_count!: number;
  @ApiProperty() below_threshold_count!: number;
  @ApiProperty() sessions_today!: number;
  @ApiProperty() sessions_needing_entry!: number;
}

export class LowAttendanceStudentDto {
  @ApiProperty({ format: 'uuid' }) student_id!: string;
  @ApiProperty({ format: 'uuid' }) user_id!: string;
  @ApiProperty({ type: String, nullable: true }) first_name!: string | null;
  @ApiProperty({ type: String, nullable: true }) last_name!: string | null;
  @ApiProperty() email!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) cohort_id!: string | null;
  @ApiProperty({ type: String, nullable: true }) cohort_name!: string | null;
  @ApiProperty() sessions_counted!: number;
  @ApiProperty() sessions_attended!: number;
  @ApiProperty() attendance_rate!: number;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) last_attended_at!:
    string | null;
}

export class LowAttendanceDto {
  @ApiProperty() threshold!: number;
  @ApiProperty() min_marked_sessions!: number;
  @ApiProperty({ description: 'All of them, whatever `students` holds' }) count!: number;
  @ApiProperty({ type: [LowAttendanceStudentDto], description: 'The lowest 100' })
  students!: LowAttendanceStudentDto[];
}

export class AttendanceOverviewExtrasDto {
  @ApiProperty({ type: AttendanceStatsDto }) stats!: AttendanceStatsDto;
  @ApiProperty({ type: LowAttendanceDto }) at_risk!: LowAttendanceDto;
  @ApiProperty({ type: [NamedRefDto] }) cohorts!: NamedRefDto[];
}

export class SavedAttendanceSettingsDto {
  @ApiProperty() id!: string;
  @ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    description: 'Null on the academy’s rules',
  })
  meeting_id!: string | null;
  @ApiProperty() scope_key!: string;
  @ApiProperty() is_override!: boolean;
  @ApiProperty() is_default!: boolean;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) created_at!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) updated_at!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) created_by!: string | null;
  @ApiProperty() min_attendance_duration_seconds!: number;
  @ApiProperty({
    description: 'The share of one session someone must stay for to count as present',
  })
  min_attendance_percentage!: number;
  @ApiProperty() course_min_attendance_percentage!: number;
  @ApiProperty() at_risk_min_marked_sessions!: number;
  @ApiProperty() at_risk_min_assessment_pass_percentage!: number;
  @ApiProperty() late_join_threshold_minutes!: number;
  @ApiProperty() early_leave_threshold_minutes!: number;
  @ApiProperty() grace_period_minutes!: number;
  @ApiProperty() count_multiple_intervals!: boolean;
  @ApiProperty() absent_minimum_seconds!: number;
  @ApiProperty() fully_attended_threshold_percentage!: number;
  @ApiProperty() auto_sync_attendance!: boolean;
  @ApiProperty() excused_absence_enabled!: boolean;
  @ApiProperty() attendance_weight!: number;
}

export class ZoomStateDto {
  @ApiProperty() label!: string;
  @ApiProperty() configured!: boolean;
  @ApiProperty() account_id!: string;
  @ApiProperty() client_id!: string;
}

export class GoogleMeetStateDto {
  @ApiProperty() label!: string;
  @ApiProperty() configured!: boolean;
  @ApiProperty() client_email!: string;
  @ApiProperty() organizer_email!: string;
}

export class MeetingProvidersDto {
  @ApiProperty({ type: ZoomStateDto }) zoom!: ZoomStateDto;
  @ApiProperty({ type: GoogleMeetStateDto }) google_meet!: GoogleMeetStateDto;
}

/** Secrets are never sent back, only whether they are saved. */
export class MeetingProviderSettingsDto {
  @ApiProperty({ enum: [...MEETING_PROVIDERS, 'none'] }) provider!: MeetingProviderName | 'none';
  @ApiProperty({ type: MeetingProvidersDto }) providers!: MeetingProvidersDto;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) updated_at!: string | null;
}

export class MeetingProviderTestDto {
  @ApiProperty({ enum: MEETING_PROVIDERS }) provider!: MeetingProviderName;
  @ApiProperty() ok!: boolean;
}
