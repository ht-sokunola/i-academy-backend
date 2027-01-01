import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Role, UserStatus } from '../../../generated/prisma/enums';

export class AuthUserDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() email!: string;
  @ApiProperty({ enum: Role, enumName: 'Role' }) role!: Role;
  @ApiProperty({ enum: UserStatus, enumName: 'UserStatus' }) status!: UserStatus;
  @ApiProperty({ type: String, nullable: true }) firstName!: string | null;
  @ApiProperty({ type: String, nullable: true }) lastName!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) lastLogin!: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Student or tutor status, e.g. ONBOARDING, ENROLLED, INVITED, ACTIVE',
  })
  roleStatus!: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'Student id or tutor id' })
  roleProfileId!: string | null;
}

export class TokenPairDto {
  @ApiProperty({ description: 'Access token (ES256 JWT)' }) token!: string;
  @ApiProperty() refreshToken!: string;
  @ApiProperty({ description: 'Seconds until the access token expires' }) tokenExpiresIn!: number;
  @ApiProperty({ description: 'Seconds until the refresh token expires if unused' })
  refreshTokenExpiresIn!: number;
}

export class LoginResponseDto extends TokenPairDto {
  @ApiProperty({ type: AuthUserDto }) user!: AuthUserDto;
}

export class MessageDto {
  @ApiProperty() message!: string;
}

export class RegisterApplicantResponseDto extends MessageDto {
  @ApiPropertyOptional({ description: 'Development and test only' }) nonceToken?: string;
  @ApiPropertyOptional({ description: 'Development and test only' }) formId?: string;
  @ApiPropertyOptional({ description: 'Development and test only' }) cohortId?: string;
  @ApiPropertyOptional({ description: 'Development and test only' }) expiresAt?: string;
}

export class VerifyNonceResponseDto {
  @ApiProperty() email!: string;
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty({ format: 'uuid' }) cohortId!: string;
  @ApiProperty({ format: 'uuid' }) formId!: string;
}

export class ApplicantAccessDto {
  @ApiProperty({ format: 'uuid' }) applicationId!: string;
  @ApiProperty({ description: 'To send as `X-Applicant-Email` with requests about it' })
  applicantEmail!: string;
}
