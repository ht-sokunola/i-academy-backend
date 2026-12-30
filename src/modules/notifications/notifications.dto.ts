import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
  Validate,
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

export class InboxQueryDto extends ListQueryDto {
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

export class PreferencesDto {
  @ApiProperty() @IsBoolean() email_notifications!: boolean;
  @ApiProperty() @IsBoolean() sms_notifications!: boolean;
  @ApiProperty() @IsBoolean() push_notifications!: boolean;
  @ApiProperty() @IsBoolean() weekly_reports!: boolean;
}
