import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEmail, IsOptional, IsString, Length, MaxLength } from 'class-validator';
import { NormalizeEmail } from '../../../common/transformers';
import { IsStrongPassword } from '../../../common/validators';

export class LoginDto {
  @ApiProperty({ example: 'kemi.adebayo@example.com' })
  @NormalizeEmail()
  @IsEmail({}, { message: 'Enter a valid email address.' })
  @MaxLength(254)
  email!: string;

  @ApiProperty()
  @IsString()
  @Length(1, 128, { message: 'Enter your password.' })
  password!: string;
}

export class RefreshDto {
  @ApiProperty()
  @IsString()
  @Length(10, 2000)
  refreshToken!: string;
}

export class LogoutDto {
  @ApiPropertyOptional({
    description: 'Accepted for older clients and ignored: the access token names the session.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  refreshToken?: string;
}

export class ForgotPasswordDto {
  @ApiProperty()
  @NormalizeEmail()
  @IsEmail({}, { message: 'Enter a valid email address.' })
  @MaxLength(254)
  email!: string;
}

export class ResetPasswordDto {
  @ApiProperty({ description: 'Token from the emailed link' })
  @IsString()
  @Length(10, 200)
  token!: string;

  @ApiProperty({
    description: '8 or more characters with upper case, lower case, a number and a symbol',
  })
  @IsStrongPassword()
  password!: string;
}

export class ChangePasswordDto {
  @ApiProperty()
  @IsString()
  @Length(1, 200, { message: 'Enter your current password.' })
  currentPassword!: string;

  @ApiProperty({
    description: '8 or more characters with upper case, lower case, a number and a symbol',
  })
  @IsStrongPassword()
  password!: string;
}

export class GoogleLoginDto {
  @ApiProperty({ description: 'Google OpenID Connect ID token' })
  @IsString()
  @Length(1, 4096)
  idToken!: string;
}

export class MicrosoftLoginDto {
  @ApiProperty({ description: 'Microsoft Entra ID token (OpenID Connect)' })
  @IsString()
  @Length(1, 8192)
  idToken!: string;
}

export class RegisterApplicantDto {
  @ApiProperty()
  @NormalizeEmail()
  @IsEmail({}, { message: 'Enter a valid email address.' })
  @MaxLength(254)
  email!: string;
}

export class NonceDto {
  @ApiProperty({ description: 'Token from the "complete your application" link' })
  @IsString()
  @Length(10, 200)
  nonceToken!: string;
}

export class ApplicantLinkDto {
  @ApiProperty({ description: 'The email the application was made with' })
  @NormalizeEmail()
  @IsEmail({}, { message: 'Enter a valid email address.' })
  @MaxLength(254)
  email!: string;
}

export class OpenApplicantLinkDto {
  @ApiProperty({ description: 'Token from the emailed link to an application' })
  @IsString()
  @Length(10, 200)
  token!: string;
}
