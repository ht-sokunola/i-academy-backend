import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsUUID, ValidateIf } from 'class-validator';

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
 * none.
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

  @deprecated('email_enabled') @IsOptional() @IsBoolean() email_notifications?: boolean;
  @deprecated('reminder_emails') @IsOptional() @IsBoolean() push_notifications?: boolean;
  @deprecated('result_emails') @IsOptional() @IsBoolean() weekly_reports?: boolean;
}

/** What the preferences routes return: the current names only. */
export class SavedPreferencesDto {
  @ApiProperty() email_enabled!: boolean;
  @ApiProperty() update_emails!: boolean;
  @ApiProperty() reminder_emails!: boolean;
  @ApiProperty() result_emails!: boolean;
}
