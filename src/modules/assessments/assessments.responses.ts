import { ApiExtraModels, ApiProperty, getSchemaPath } from '@nestjs/swagger';
import { NamedRefDto } from '../../common/dto/named-ref.dto';
import {
  AssessmentAssignmentStatus,
  AssessmentDistributionStatus,
  AssessmentSessionStatus,
  AssessmentStatus,
  AssessmentTargetType,
  AssessmentTaskKind,
  AssessmentTaskStatus,
} from '../../generated/prisma/enums';

/** What `listOf` puts beside the rows. */
export class ListPageDto {
  @ApiProperty() total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() page_size!: number;
  @ApiProperty() total_pages!: number;
  @ApiProperty() has_next!: boolean;
  @ApiProperty() has_previous!: boolean;
}

/** A question as the person taking the test gets it: no answer, no explanation. */
export class AskedQuestionDto {
  @ApiProperty() id!: string;
  @ApiProperty() type!: string;
  @ApiProperty() question!: string;
  @ApiProperty({ type: [String] }) options!: string[];
  @ApiProperty() difficulty!: string;
  @ApiProperty() topic!: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The part of an entry test it belongs to',
  })
  section!: string | null;
}

/** For staff. */
export class QuestionDto extends AskedQuestionDto {
  @ApiProperty() correct_answer!: string;
  @ApiProperty({ type: [String] }) correct_answers!: string[];
  @ApiProperty() explanation!: string;
}

export class MarkedQuestionDto extends QuestionDto {
  @ApiProperty({
    oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }],
    nullable: true,
  })
  user_answer!: string | string[] | null;
  @ApiProperty() is_correct!: boolean;
}

export class AssessmentAttemptDto {
  @ApiProperty() id!: number;
  @ApiProperty({ format: 'uuid' }) assessment_id!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) session_id!: string | null;
  @ApiProperty({ type: String, nullable: true }) user_email!: string | null;
  @ApiProperty() total_questions!: number;
  @ApiProperty() correct_answers!: number;
  @ApiProperty() incorrect_answers!: number;
  @ApiProperty() score_percentage!: number;
  @ApiProperty() passed!: boolean;
  @ApiProperty({ format: 'date-time' }) scored_at!: string;
}

@ApiExtraModels(MarkedQuestionDto)
export class AssessmentAttemptDetailDto extends AssessmentAttemptDto {
  @ApiProperty({
    type: 'object',
    additionalProperties: { $ref: getSchemaPath(MarkedQuestionDto) },
    description: 'By question id',
  })
  detailed_results!: Record<string, MarkedQuestionDto>;
}

export class AssessmentScoreDto extends AssessmentAttemptDto {
  @ApiProperty({ description: 'True when time ran out and the saved answers were marked' })
  auto_submitted!: boolean;
  @ApiProperty() course_type!: string;
  @ApiProperty() difficulty!: string;
}

export class AssessmentScoreListDto extends ListPageDto {
  @ApiProperty({ type: [AssessmentScoreDto] }) scores!: AssessmentScoreDto[];
  @ApiProperty() average_score!: number;
  @ApiProperty() pass_rate!: number;
}

export class AssessmentOutlineDto {
  @ApiProperty({ format: 'uuid' }) assessment_id!: string;
  @ApiProperty() course_type!: string;
  @ApiProperty() difficulty!: string;
  @ApiProperty() question_type!: string;
  @ApiProperty({ type: String, nullable: true }) candidate_level!: string | null;
  @ApiProperty({ type: [String] }) focus_areas!: string[];
  @ApiProperty() variant!: string;
  @ApiProperty({ enum: AssessmentStatus, enumName: 'AssessmentStatus' }) status!: AssessmentStatus;
  @ApiProperty({ type: String, nullable: true }) failure_reason!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) cohort_id!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) track_id!: string | null;
  @ApiProperty({ description: 'Written so far' }) total_questions!: number;
  @ApiProperty({ description: 'Asked for' }) num_questions!: number;
  @ApiProperty({ type: Number, nullable: true, description: 'Of an entry test; null on any other' })
  knowledge_questions!: number | null;
  @ApiProperty({ type: Number, nullable: true, description: 'Of an entry test; null on any other' })
  aptitude_questions!: number | null;
  @ApiProperty({ description: 'Minutes' }) estimated_duration!: number;
  @ApiProperty({ format: 'date-time' }) created_at!: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) generated_at!: string | null;
  @ApiProperty() has_score!: boolean;
  @ApiProperty({ type: Number, nullable: true }) latest_score_percentage!: number | null;
  @ApiProperty({ type: Boolean, nullable: true }) latest_score_passed!: boolean | null;
  @ApiProperty() attempt_count!: number;
  @ApiProperty({ type: Number, nullable: true }) best_score_percentage!: number | null;
}

@ApiExtraModels(QuestionDto)
export class AssessmentDto extends AssessmentOutlineDto {
  @ApiProperty({
    type: 'object',
    additionalProperties: { $ref: getSchemaPath(QuestionDto) },
    description: 'By question id. Empty unless staff ask',
  })
  questions!: Record<string, QuestionDto>;
  @ApiProperty({ type: [AssessmentAttemptDetailDto], description: 'Empty unless staff ask' })
  scores!: AssessmentAttemptDetailDto[];
}

/** `questions` and `scores` are always empty on a list. */
export class ListedAssessmentDto extends AssessmentDto {
  @ApiProperty({ type: String, nullable: true, description: 'Why the caller cannot delete it' })
  delete_blocked!: string | null;
}

export class AssessmentListDto extends ListPageDto {
  @ApiProperty({ type: [ListedAssessmentDto] }) assessments!: ListedAssessmentDto[];
}

export class GenerationQueuedDto {
  @ApiProperty({ format: 'uuid' }) task_id!: string;
  @ApiProperty({ enum: ['PENDING'] }) status!: 'PENDING';
  @ApiProperty() message!: string;
}

export class AssessmentTaskDto {
  @ApiProperty({ format: 'uuid' }) task_id!: string;
  @ApiProperty({ enum: AssessmentTaskKind, enumName: 'AssessmentTaskKind' })
  kind!: AssessmentTaskKind;
  @ApiProperty({ enum: AssessmentTaskStatus, enumName: 'AssessmentTaskStatus' })
  status!: AssessmentTaskStatus;
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    nullable: true,
    description: 'Depends on `kind`, and says more once finished',
  })
  result!: Record<string, unknown> | null;
  @ApiProperty({ type: String, nullable: true }) error!: string | null;
  @ApiProperty({ type: String, enum: [null], nullable: true }) error_details!: null;
}

export class AssessmentRefDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() courseType!: string;
  @ApiProperty() variant!: string;
  @ApiProperty() difficulty!: string;
}

export class DistributionResultDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() title!: string;
  @ApiProperty({ enum: AssessmentDistributionStatus, enumName: 'AssessmentDistributionStatus' })
  status!: AssessmentDistributionStatus;
  @ApiProperty() passingScore!: number;
  @ApiProperty({ type: AssessmentRefDto }) assessment!: AssessmentRefDto;
  @ApiProperty({ type: NamedRefDto, nullable: true }) cohort!: NamedRefDto | null;
  @ApiProperty({ type: NamedRefDto, nullable: true }) track!: NamedRefDto | null;
  @ApiProperty() assigned!: number;
  @ApiProperty() taken!: number;
  @ApiProperty() passed!: number;
  @ApiProperty() average!: number;
  @ApiProperty() passRate!: number;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) lastResultAt!: string | null;
}

export class ResultsSummaryDto {
  @ApiProperty() taken!: number;
  @ApiProperty() average!: number;
  @ApiProperty() passRate!: number;
}

export class DistributionResultsExtrasDto {
  @ApiProperty({ type: ResultsSummaryDto }) summary!: ResultsSummaryDto;
}

export class PersonResultDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() email!: string;
  @ApiProperty() attempts!: number;
  @ApiProperty({ type: Number, nullable: true, description: 'Their best' }) score!: number | null;
  @ApiProperty({ type: Number, nullable: true }) latestScore!: number | null;
  @ApiProperty() passed!: boolean;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) completedAt!: string | null;
}

export class DistributionDto {
  @ApiProperty({ format: 'uuid' }) distribution_id!: string;
  @ApiProperty({ format: 'uuid' }) assessment_id!: string;
  @ApiProperty() title!: string;
  @ApiProperty() description!: string;
  @ApiProperty({ enum: AssessmentTargetType, enumName: 'AssessmentTargetType' })
  target_type!: AssessmentTargetType;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) cohort_id!: string | null;
  @ApiProperty({ type: String, nullable: true }) cohort_name!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) track_id!: string | null;
  @ApiProperty({ type: String, nullable: true }) track_name!: string | null;
  @ApiProperty({ enum: AssessmentDistributionStatus, enumName: 'AssessmentDistributionStatus' })
  status!: AssessmentDistributionStatus;
  @ApiProperty() total_assignments!: number;
  @ApiProperty() completed_assignments!: number;
  @ApiProperty({ type: Number, nullable: true }) average_score!: number | null;
  @ApiProperty() max_attempts!: number;
  @ApiProperty() is_proctored!: boolean;
  @ApiProperty({ type: Number, nullable: true }) time_limit_minutes!: number | null;
  @ApiProperty() passing_score!: number;
  @ApiProperty() shuffle_questions!: boolean;
  @ApiProperty() shuffle_options!: boolean;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) available_from!:
    string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) available_until!:
    string | null;
  @ApiProperty({ format: 'date-time' }) created_at!: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) published_at!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) closed_at!: string | null;
}

export class DistributionListDto extends ListPageDto {
  @ApiProperty({ type: [DistributionDto] }) distributions!: DistributionDto[];
}

export class DistributionPublishedDto {
  @ApiProperty({ format: 'uuid' }) distribution_id!: string;
  @ApiProperty({ enum: ['ACTIVE'] }) status!: 'ACTIVE';
  @ApiProperty({ format: 'uuid' }) task_id!: string;
  @ApiProperty() message!: string;
}

export class AssignmentDto {
  @ApiProperty({ format: 'uuid' }) assignment_id!: string;
  @ApiProperty({ format: 'uuid' }) distribution_id!: string;
  @ApiProperty({ format: 'uuid' }) assessment_id!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) user_id!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) application_id!: string | null;
  @ApiProperty() user_email!: string;
  @ApiProperty() user_name!: string;
  @ApiProperty({ enum: AssessmentAssignmentStatus, enumName: 'AssessmentAssignmentStatus' })
  status!: AssessmentAssignmentStatus;
  @ApiProperty() attempts_used!: number;
  @ApiProperty() max_attempts!: number;
  @ApiProperty({ type: Number, nullable: true }) best_score!: number | null;
  @ApiProperty({ type: Number, nullable: true }) latest_score!: number | null;
  @ApiProperty() passed!: boolean;
  @ApiProperty({ format: 'date-time' }) assigned_at!: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) started_at!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) completed_at!: string | null;
  @ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    description: 'For the proctoring events of the latest attempt',
  })
  latest_session_id!: string | null;
}

export class AssignmentListDto extends ListPageDto {
  @ApiProperty({ type: [AssignmentDto] }) assignments!: AssignmentDto[];
}

export class MyAssignmentDto {
  @ApiProperty({ format: 'uuid' }) assignment_id!: string;
  @ApiProperty({ format: 'uuid' }) distribution_id!: string;
  @ApiProperty() distribution_title!: string;
  @ApiProperty() distribution_description!: string;
  @ApiProperty({ enum: AssessmentDistributionStatus, enumName: 'AssessmentDistributionStatus' })
  distribution_status!: AssessmentDistributionStatus;
  @ApiProperty({ format: 'uuid' }) assessment_id!: string;
  @ApiProperty() course_type!: string;
  @ApiProperty() difficulty!: string;
  @ApiProperty() total_questions!: number;
  @ApiProperty({ description: 'Minutes' }) estimated_duration!: number;
  @ApiProperty({ enum: AssessmentAssignmentStatus, enumName: 'AssessmentAssignmentStatus' })
  status!: AssessmentAssignmentStatus;
  @ApiProperty() attempts_used!: number;
  @ApiProperty() max_attempts!: number;
  @ApiProperty({ type: Number, nullable: true }) best_score!: number | null;
  @ApiProperty({ type: Number, nullable: true }) latest_score!: number | null;
  @ApiProperty({ type: Boolean, nullable: true, description: 'Null until marked' }) passed!:
    boolean | null;
  @ApiProperty() time_limit_minutes!: number;
  @ApiProperty() is_proctored!: boolean;
  @ApiProperty() passing_score!: number;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) available_from!:
    string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) available_until!:
    string | null;
  @ApiProperty({ format: 'date-time' }) assigned_at!: string;
}

export class MyAssignmentListDto extends ListPageDto {
  @ApiProperty({ type: [MyAssignmentDto] }) assignments!: MyAssignmentDto[];
}

@ApiExtraModels(AskedQuestionDto)
export class StartedSessionDto {
  @ApiProperty({ format: 'uuid' }) session_id!: string;
  @ApiProperty({ format: 'uuid' }) assignment_id!: string;
  @ApiProperty({ format: 'uuid' }) assessment_id!: string;
  @ApiProperty({ enum: AssessmentSessionStatus, enumName: 'AssessmentSessionStatus' })
  status!: AssessmentSessionStatus;
  @ApiProperty() time_limit_minutes!: number;
  @ApiProperty({ format: 'date-time' }) expires_at!: string;
  @ApiProperty({ format: 'date-time' }) started_at!: string;
  @ApiProperty() total_questions!: number;
  @ApiProperty({ type: [String] }) question_order!: string[];
  @ApiProperty({
    type: 'object',
    additionalProperties: { $ref: getSchemaPath(AskedQuestionDto) },
    description: 'By question id',
  })
  questions!: Record<string, AskedQuestionDto>;
  @ApiProperty() is_proctored!: boolean;
  @ApiProperty({
    type: 'object',
    additionalProperties: {
      oneOf: [
        { type: 'string' },
        { type: 'array', items: { type: 'string' } },
        { type: 'boolean' },
      ],
    },
    description: 'Saved so far, by question id',
  })
  answers!: Record<string, string | string[] | boolean>;
}

export class AnswersSavedDto {
  @ApiProperty({ format: 'uuid' }) session_id!: string;
  @ApiProperty({ enum: ['IN_PROGRESS'] }) status!: 'IN_PROGRESS';
  @ApiProperty({ format: 'date-time' }) saved_at!: string;
}

export class SubmittedDto {
  @ApiProperty({ format: 'uuid' }) assessment_id!: string;
  @ApiProperty({ format: 'uuid' }) session_id!: string;
  @ApiProperty({ enum: AssessmentSessionStatus, enumName: 'AssessmentSessionStatus' })
  status!: AssessmentSessionStatus;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) task_id!: string | null;
  @ApiProperty() message!: string;
}

export class SubmittedSessionDto extends SubmittedDto {
  @ApiProperty({ format: 'uuid' }) assignment_id!: string;
  @ApiProperty({ description: 'True when time ran out and the saved answers were marked' })
  auto_submitted!: boolean;
}

export class SessionStatusDto {
  @ApiProperty({ format: 'uuid' }) session_id!: string;
  @ApiProperty({ format: 'uuid' }) assignment_id!: string;
  @ApiProperty({ format: 'uuid' }) assessment_id!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) user_id!: string | null;
  @ApiProperty({ enum: AssessmentSessionStatus, enumName: 'AssessmentSessionStatus' })
  status!: AssessmentSessionStatus;
  @ApiProperty() auto_submitted!: boolean;
  @ApiProperty({ type: Number, nullable: true }) score_percentage!: number | null;
  @ApiProperty({ type: Boolean, nullable: true }) passed!: boolean | null;
  @ApiProperty({ type: String, nullable: true }) score_id!: string | null;
  @ApiProperty({ format: 'date-time' }) started_at!: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) completed_at!: string | null;
  @ApiProperty({ format: 'date-time' }) expires_at!: string;
}

export class ProctoringEventDto {
  @ApiProperty({ format: 'uuid' }) event_id!: string;
  @ApiProperty({ format: 'uuid' }) session_id!: string;
  @ApiProperty() event_type!: string;
  @ApiProperty({ type: 'object', additionalProperties: true, nullable: true }) event_data!: Record<
    string,
    unknown
  > | null;
  @ApiProperty() is_violation!: boolean;
  @ApiProperty({ format: 'date-time' }) timestamp!: string;
}

export class ProctoringEventListDto {
  @ApiProperty({ type: [ProctoringEventDto] }) events!: ProctoringEventDto[];
  @ApiProperty() total!: number;
}

export class ProctoringSummaryDto {
  @ApiProperty({ format: 'uuid' }) session_id!: string;
  @ApiProperty() total_events!: number;
  @ApiProperty() violation_count!: number;
  @ApiProperty({ type: 'object', additionalProperties: { type: 'number' } })
  violations_by_type!: Record<string, number>;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) first_violation_at!:
    string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) last_violation_at!:
    string | null;
  @ApiProperty({ type: Number, nullable: true }) session_duration_minutes!: number | null;
  @ApiProperty() integrity_score!: number;
}
