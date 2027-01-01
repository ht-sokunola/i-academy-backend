import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsInt,
  Max,
  Min,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
  Validate,
  ValidateIf,
  ValidatorConstraint,
  ValidatorConstraintInterface,
} from 'class-validator';
import { PlainText, Trim } from '../../common/transformers';
import { ListQueryDto } from '../assessments/assessments.dto';

export const NOTIFICATION_TYPES = [
  'info',
  'success',
  'warning',
  'error',
  'announcement',
  'system',
] as const;
export const NOTIFICATION_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;

/** A link a notification may carry: a path inside the portal, or an https address. */
export function isSafeLink(value: string): boolean {
  if (value.startsWith('/')) return !value.startsWith('//') && !value.includes('\\');
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

@ValidatorConstraint({ name: 'safeLink' })
class SafeLink implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return typeof value === 'string' && isSafeLink(value);
  }
  defaultMessage(): string {
    return 'Enter an https:// URL or a path starting with /';
  }
}

/** The portal's form sends "" for a field left empty. */
const blankToUndefined = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' && value.trim() === '' ? undefined : value,
  );
const link = () => [blankToUndefined(), Trim(), IsOptional(), MaxLength(500), Validate(SafeLink)];
const Link = (): PropertyDecorator => (target, key) => {
  for (const decorator of link().reverse()) decorator(target, key);
};

export class CreateNotificationDto {
  @ApiProperty({ maxLength: 200 })
  @PlainText()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title!: string;

  @ApiProperty({ maxLength: 2000 })
  @PlainText()
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  message!: string;

  @ApiProperty({ enum: NOTIFICATION_TYPES })
  @IsIn(NOTIFICATION_TYPES)
  notification_type!: (typeof NOTIFICATION_TYPES)[number];

  @ApiPropertyOptional({ enum: NOTIFICATION_PRIORITIES, default: 'normal' })
  @blankToUndefined()
  @IsOptional()
  @IsIn(NOTIFICATION_PRIORITIES)
  priority?: (typeof NOTIFICATION_PRIORITIES)[number];

  @ApiPropertyOptional({ description: 'A cohort id or its exact name: its students receive it.' })
  @blankToUndefined()
  @Trim()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  cohort?: string;

  @ApiPropertyOptional({
    description: 'Everyone the sender may reach. The default when no cohort or people are named.',
  })
  @IsOptional()
  @IsBoolean()
  target_all?: boolean;

  @ApiPropertyOptional({ type: [String], format: 'uuid', maxItems: 500 })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsUUID(undefined, { each: true })
  target_user_ids?: string[];

  @ApiPropertyOptional() @Link() action_url?: string;
  @ApiPropertyOptional() @Link() icon_url?: string;
  @ApiPropertyOptional() @Link() image_url?: string;

  @ApiPropertyOptional({ format: 'date-time', description: 'Hidden from inboxes after this.' })
  @blankToUndefined()
  @IsOptional()
  @IsDateString()
  expires_at?: string;

  @ApiPropertyOptional({ description: 'Send in the same request.' })
  @IsOptional()
  @IsBoolean()
  send_immediately?: boolean;
}

/**
 * The notification lists page with `page_size`, like the assessments they were modelled on;
 * every other list in the service takes `limit`. Both are accepted here. `page_size` wins when
 * both are sent, and the answer keeps its `page_size` shape either way.
 */
export class NotificationListQueryDto extends ListQueryDto {
  @ApiPropertyOptional({
    minimum: 1,
    maximum: 100,
    description: 'Another name for page_size, as the other lists call it.',
  })
  @IsOptional()
  @Transform(({ value, obj }: { value: unknown; obj: Record<string, unknown> }) =>
    obj.page_size !== undefined || value === undefined || value === '' ? undefined : Number(value),
  )
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

/** Folds `limit` into `page_size`, so everything after the controller reads one name. */
export function withPageSize<T extends NotificationListQueryDto>(query: T): T {
  if (query.limit !== undefined) query.page_size = query.limit;
  return query;
}

export class RecipientCountDto {
  @ApiProperty({ format: 'uuid' }) notification_id!: string;
  @ApiProperty({ enum: ['draft', 'sent'] }) status!: 'draft' | 'sent';
  @ApiProperty({
    description:
      'A draft: how many people sending it now, as the caller, would reach. Sent: how many it reached.',
  })
  recipients!: number;
}

export class InboxQueryDto extends NotificationListQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => value === true || value === 'true')
  @IsBoolean()
  unread_only?: boolean;
}

export class PreferencesQueryDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'Defaults to the caller.' })
  @IsOptional()
  @IsUUID()
  user_id?: string;
}

const DEPRECATED_SWITCHES = [
  'email_notifications',
  'push_notifications',
  'weekly_reports',
  'sms_notifications',
] as const;
type Sent = Partial<Record<string, unknown>>;
/** A switch is required under its current name unless its deprecated name was sent instead. */
const unlessSentAs = (deprecated: (typeof DEPRECATED_SWITCHES)[number], current: string) =>
  ValidateIf((dto: Sent) => dto[current] !== undefined || dto[deprecated] === undefined);
const deprecated = (current: string) =>
  ApiPropertyOptional({
    deprecated: true,
    description: `Former name of \`${current}\`. Accepted on input only; \`${current}\` wins if both are sent.`,
  });

/**
 * The switches for optional email. Transactional mail (account, application, certificate) has
 * no switch, and neither has the portal inbox.
 */
export class PreferencesDto {
  @ApiProperty({
    description: 'The master switch: off stops every optional email, whatever the others say.',
  })
  @unlessSentAs('email_notifications', 'email_enabled')
  @IsBoolean()
  email_enabled?: boolean;

  @ApiProperty({
    description:
      'Updates about sessions and assessments: a session scheduled, changed or cancelled; an assessment opened, or closed unattempted. A request that uses a deprecated name may leave it out, and the stored value is kept.',
  })
  @ValidateIf(
    (dto: Sent) =>
      dto.update_emails !== undefined ||
      DEPRECATED_SWITCHES.every((name) => dto[name] === undefined),
  )
  @IsBoolean()
  update_emails?: boolean;

  @ApiProperty({
    description: 'Reminders: a session about to start, an assessment about to close.',
  })
  @unlessSentAs('push_notifications', 'reminder_emails')
  @IsBoolean()
  reminder_emails?: boolean;

  @ApiProperty({ description: 'The score once an assessment is marked.' })
  @unlessSentAs('weekly_reports', 'result_emails')
  @IsBoolean()
  result_emails?: boolean;

  @ApiProperty({
    description: 'An email copy of each notification staff send to the portal inbox.',
  })
  @unlessSentAs('sms_notifications', 'inbox_copy_emails')
  @IsBoolean()
  inbox_copy_emails?: boolean;

  @deprecated('email_enabled') @IsOptional() @IsBoolean() email_notifications?: boolean;
  @deprecated('reminder_emails') @IsOptional() @IsBoolean() push_notifications?: boolean;
  @deprecated('result_emails') @IsOptional() @IsBoolean() weekly_reports?: boolean;
  @deprecated('inbox_copy_emails') @IsOptional() @IsBoolean() sms_notifications?: boolean;
}

/** What the preferences routes return: the current names only. */
export class SavedPreferencesDto {
  @ApiProperty() email_enabled!: boolean;
  @ApiProperty() update_emails!: boolean;
  @ApiProperty() reminder_emails!: boolean;
  @ApiProperty() result_emails!: boolean;
  @ApiProperty() inbox_copy_emails!: boolean;
}
