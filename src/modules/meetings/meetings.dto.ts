import type { SortOrder } from '../../common/dto/sorting.dto';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsDateString,
  IsEmail,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { PageQueryDto } from '../../common/dto/pagination.dto';
import { NormalizeEmail, PlainText, Trim } from '../../common/transformers';
import { MEETING_PROVIDERS, MeetingProviderName } from './providers/meeting-provider';

/** The portal's forms send "" for a field left empty. */
const BlankToUndefined = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' && value.trim() === '' ? undefined : value,
  );

// ── Provider setup ───────────────────────────────────────────────────────────

class ZoomCredentialsDto {
  @ApiProperty() @Trim() @IsString() @MinLength(1) @MaxLength(200) account_id!: string;
  @ApiProperty() @Trim() @IsString() @MinLength(1) @MaxLength(200) client_id!: string;
  @ApiProperty() @Trim() @IsString() @MinLength(1) @MaxLength(500) client_secret!: string;
}

class GoogleMeetCredentialsDto {
  @ApiProperty() @NormalizeEmail() @IsEmail() @MaxLength(320) client_email!: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(8000) private_key!: string;
  @ApiProperty() @NormalizeEmail() @IsEmail() @MaxLength(320) organizer_email!: string;
}

class TeamsCredentialsDto {
  @ApiProperty() @Trim() @IsString() @MinLength(1) @MaxLength(200) tenant_id!: string;
  @ApiProperty() @Trim() @IsString() @MinLength(1) @MaxLength(200) client_id!: string;
  @ApiProperty() @Trim() @IsString() @MinLength(1) @MaxLength(500) client_secret!: string;
  @ApiProperty() @Trim() @IsString() @MinLength(1) @MaxLength(200) organizer_user_id!: string;
}

export class ProviderSettingsDto {
  @ApiProperty({ enum: MEETING_PROVIDERS })
  @IsIn(MEETING_PROVIDERS)
  provider!: MeetingProviderName;

  @ApiPropertyOptional({ description: 'Omit to keep the Zoom credentials already saved' })
  @IsOptional()
  @ValidateNested()
  @Type(() => ZoomCredentialsDto)
  zoom?: ZoomCredentialsDto;

  @ApiPropertyOptional()
  @IsOptional()
  @ValidateNested()
  @Type(() => GoogleMeetCredentialsDto)
  google_meet?: GoogleMeetCredentialsDto;

  @ApiPropertyOptional()
  @IsOptional()
  @ValidateNested()
  @Type(() => TeamsCredentialsDto)
  teams?: TeamsCredentialsDto;
}

// ── Meetings ─────────────────────────────────────────────────────────────────

export class CreateMeetingDto {
  @ApiProperty() @PlainText() @IsString() @MinLength(1) @MaxLength(200) title!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @PlainText()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(20) meeting_type?: string;

  @ApiPropertyOptional({ description: 'Required unless the meeting is ad hoc' })
  @BlankToUndefined()
  @IsOptional()
  @IsDateString()
  start_time?: string;

  @ApiPropertyOptional()
  @BlankToUndefined()
  @IsOptional()
  @IsDateString()
  end_time?: string;

  @ApiPropertyOptional({ description: 'Length of an ad hoc meeting; default 60' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(5)
  @Max(720)
  duration_minutes?: number;

  @ApiPropertyOptional() @IsOptional() @IsBoolean() join_before_host?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsNumber() jbh_time?: number;

  @ApiPropertyOptional()
  @BlankToUndefined()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  timezone?: string;

  @ApiPropertyOptional() @BlankToUndefined() @IsOptional() @IsUUID() cohort_id?: string;
  @ApiPropertyOptional() @BlankToUndefined() @IsOptional() @IsUUID() track_id?: string;

  @ApiPropertyOptional({ description: 'Ignored: the organiser is the signed-in user' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  organizer_name?: string;

  @ApiPropertyOptional({ description: 'Extra people: email strings or { email, name }' })
  @IsOptional()
  @IsArray()
  attendees?: unknown[];

  @ApiPropertyOptional() @IsOptional() @IsBoolean() is_recording_enabled?: boolean;
}

export class UpdateMeetingDto {
  @ApiPropertyOptional()
  @IsOptional()
  @PlainText()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @PlainText()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @ApiPropertyOptional({ description: 'A new start reschedules the call on its provider' })
  @BlankToUndefined()
  @IsOptional()
  @IsDateString()
  start_time?: string;

  @ApiPropertyOptional({ description: 'Omit to keep the meeting the same length' })
  @BlankToUndefined()
  @IsOptional()
  @IsDateString()
  end_time?: string;

  @ApiPropertyOptional()
  @BlankToUndefined()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  timezone?: string;
}

export class CancelMeetingQueryDto {
  @ApiPropertyOptional({ description: 'Shown to participants in the cancellation email' })
  @BlankToUndefined()
  @IsOptional()
  @PlainText()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

const MEETING_SORTS = ['title', 'start_time', 'organizer_name', 'participants'] as const;

export class ListMeetingsQueryDto {
  @ApiPropertyOptional({ enum: MEETING_SORTS, description: 'Newest first when left out' })
  @IsOptional()
  @IsIn(MEETING_SORTS)
  sort?: (typeof MEETING_SORTS)[number];

  @ApiPropertyOptional({ enum: ['asc', 'desc'], default: 'asc' })
  @IsOptional()
  @IsIn(['asc', 'desc'])
  order: SortOrder = 'asc';

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  skip = 0;

  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 20;

  @ApiPropertyOptional()
  @BlankToUndefined()
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(200)
  search?: string;

  @ApiPropertyOptional() @BlankToUndefined() @IsOptional() @IsUUID() cohort_id?: string;

  @ApiPropertyOptional({ enum: ['scheduled', 'in_progress', 'completed', 'cancelled'] })
  @BlankToUndefined()
  @IsOptional()
  @IsIn(['scheduled', 'in_progress', 'completed', 'cancelled'])
  status?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() include_participant?: string;
}

export class AddParticipantDto {
  @ApiProperty() @NormalizeEmail() @IsEmail() @MaxLength(320) email!: string;
  @ApiPropertyOptional() @IsOptional() @PlainText() @IsString() @MaxLength(200) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(20) role?: string;
}

export class MarkAttendanceQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    value === 'true' ? true : value === 'false' ? false : value,
  )
  @IsBoolean()
  attended?: boolean;

  @ApiPropertyOptional() @BlankToUndefined() @IsOptional() @IsDateString() joined_at?: string;
  @ApiPropertyOptional() @BlankToUndefined() @IsOptional() @IsDateString() left_at?: string;
}

export const ATTENDANCE_STATES = ['upcoming', 'in_progress', 'needs_entry', 'recorded'] as const;
export const ATTENDANCE_PERIODS = ['today', 'week'] as const;

export class AttendanceOverviewQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ description: 'Matches the meeting title' })
  @BlankToUndefined()
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(200)
  search?: string;

  @ApiPropertyOptional({ description: 'Narrows the figures as well as the list' })
  @BlankToUndefined()
  @IsOptional()
  @IsUUID()
  cohort_id?: string;

  @ApiPropertyOptional({
    enum: ATTENDANCE_STATES,
    description: 'needs_entry: over, with someone unmarked. recorded: over, everyone marked',
  })
  @BlankToUndefined()
  @IsOptional()
  @IsIn(ATTENDANCE_STATES)
  state?: (typeof ATTENDANCE_STATES)[number];

  @ApiPropertyOptional({
    enum: ATTENDANCE_PERIODS,
    description: 'today: on the meeting’s own clock. week: started in the last seven days',
  })
  @BlankToUndefined()
  @IsOptional()
  @IsIn(ATTENDANCE_PERIODS)
  period?: (typeof ATTENDANCE_PERIODS)[number];
}

// ── Attendance rules ─────────────────────────────────────────────────────────

const whole = (max: number) => [IsOptional(), Type(() => Number), IsInt(), Min(0), Max(max)];
const Whole =
  (max: number): PropertyDecorator =>
  (target, key) => {
    for (const decorator of whole(max).reverse()) decorator(target, key);
  };

export class AttendanceSettingsDto {
  @ApiPropertyOptional() @Whole(86_400) min_attendance_duration_seconds?: number;
  @ApiPropertyOptional({
    description: 'The share of one session someone must stay for to count as present at it',
  })
  @Whole(100)
  min_attendance_percentage?: number;

  @ApiPropertyOptional({
    description:
      'The share of their marked sessions a student must attend across the course; below it they are listed as at risk. Global rules only (default 75).',
  })
  @Whole(100)
  course_min_attendance_percentage?: number;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 100,
    description:
      'How many marked sessions a student needs before attendance can list them as below the minimum or at risk. Global rules only (default 3).',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  at_risk_min_marked_sessions?: number;

  @ApiPropertyOptional({
    description:
      'The share of their concluded assessments a student must have passed; below it they are at risk. Global rules only (default 50).',
  })
  @Whole(100)
  at_risk_min_assessment_pass_percentage?: number;

  @ApiPropertyOptional() @Whole(720) late_join_threshold_minutes?: number;
  @ApiPropertyOptional() @Whole(720) early_leave_threshold_minutes?: number;
  @ApiPropertyOptional() @Whole(720) grace_period_minutes?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() count_multiple_intervals?: boolean;
  @ApiPropertyOptional() @Whole(86_400) absent_minimum_seconds?: number;
  @ApiPropertyOptional() @Whole(100) fully_attended_threshold_percentage?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() auto_sync_attendance?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() excused_absence_enabled?: boolean;
  @ApiPropertyOptional() @Whole(100) attendance_weight?: number;
}
