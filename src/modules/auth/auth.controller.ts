import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Ip, Post } from '@nestjs/common';
import { VERSION_NEUTRAL } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { RawResponse } from '../../common/decorators/raw-response.decorator';
import { Authenticated } from '../../common/decorators/roles.decorator';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import type { AppConfig } from '../../config';
import type { AuthUser } from '../identity/account-state';
import { ApplicantRegistrationService } from './applicant-registration.service';
import { AuthService, LoginResult, TokenPair } from './auth.service';
import {
  ForgotPasswordDto,
  GoogleLoginDto,
  MicrosoftLoginDto,
  LoginDto,
  LogoutDto,
  NonceDto,
  RefreshDto,
  RegisterApplicantDto,
  ResetPasswordDto,
} from './dto/auth.dto';
import {
  AuthUserDto,
  LoginResponseDto,
  MessageDto,
  RegisterApplicantResponseDto,
  TokenPairDto,
  VerifyNonceResponseDto,
} from './dto/auth.responses';
import { JwtKeysService } from './jwt-keys.service';

/** Credential and email-sending endpoints are throttled tightly per client. */
const SENSITIVE = { default: { limit: 10, ttl: 60_000 } };

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  private readonly exposeDevTokens: boolean;

  constructor(
    private readonly auth: AuthService,
    private readonly applicants: ApplicantRegistrationService,
    config: ConfigService,
  ) {
    const env = config.getOrThrow<AppConfig>('app').env;
    this.exposeDevTokens = env === 'development' || env === 'test';
  }

  @Public()
  @Throttle(SENSITIVE)
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Sign in with email and password' })
  @ApiOkResponse({ type: LoginResponseDto })
  login(
    @Body() dto: LoginDto,
    @Ip() ip: string,
    @Headers('user-agent') ua?: string,
  ): Promise<LoginResult> {
    return this.auth.login(dto.email, dto.password, { ip, userAgent: ua });
  }

  @Public()
  @Throttle(SENSITIVE)
  @Post('google-login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Sign in with a Google ID token' })
  @ApiOkResponse({ type: LoginResponseDto })
  googleLogin(
    @Body() dto: GoogleLoginDto,
    @Ip() ip: string,
    @Headers('user-agent') ua?: string,
  ): Promise<LoginResult> {
    return this.auth.googleLogin(dto.idToken, { ip, userAgent: ua });
  }

  @Public()
  @Throttle(SENSITIVE)
  @Post('microsoft-login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Sign in with a Microsoft Entra ID token' })
  @ApiOkResponse({ type: LoginResponseDto })
  microsoftLogin(
    @Body() dto: MicrosoftLoginDto,
    @Ip() ip: string,
    @Headers('user-agent') ua?: string,
  ): Promise<LoginResult> {
    return this.auth.microsoftLogin(dto.idToken, { ip, userAgent: ua });
  }

  @Public()
  // Several tabs can refresh at once; keep this generous.
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Exchange a refresh token for a new token pair (the old one stops working)',
  })
  @ApiOkResponse({ type: TokenPairDto })
  refresh(
    @Body() dto: RefreshDto,
    @Ip() ip: string,
    @Headers('user-agent') ua?: string,
  ): Promise<TokenPair> {
    return this.auth.refresh(dto.refreshToken, { ip, userAgent: ua });
  }

  @ApiBearerAuth()
  @Authenticated()
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'End the current session' })
  @ApiOkResponse({ type: MessageDto })
  async logout(
    @CurrentUser() user: AuthenticatedUser,
    @Body() _dto: LogoutDto,
  ): Promise<MessageDto> {
    await this.auth.logout(user);
    return { message: 'Logged out successfully' };
  }

  @ApiBearerAuth()
  @Authenticated()
  @Get('me')
  @ApiOperation({ summary: 'The signed-in user' })
  @ApiOkResponse({ type: AuthUserDto })
  me(@CurrentUser() user: AuthenticatedUser): Promise<AuthUser> {
    return this.auth.me(user);
  }

  @Public()
  @Throttle(SENSITIVE)
  @Post('forgot-password')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Email a password reset link (always answers the same way)' })
  @ApiOkResponse({ type: MessageDto })
  async forgotPassword(@Body() dto: ForgotPasswordDto): Promise<MessageDto> {
    await this.auth.forgotPassword(dto.email);
    return { message: 'If the email exists, password reset instructions have been sent.' };
  }

  @Public()
  @Throttle(SENSITIVE)
  @Post('reset-password')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Set a new password with the token from a reset or set-up link' })
  @ApiOkResponse({ type: MessageDto })
  async resetPassword(@Body() dto: ResetPasswordDto): Promise<MessageDto> {
    await this.auth.resetPassword(dto.token, dto.password);
    return { message: 'Password updated successfully' };
  }

  @Public()
  @Throttle(SENSITIVE)
  @Post('register-applicant')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Start an application: emails a link to the application form' })
  @ApiOkResponse({ type: RegisterApplicantResponseDto })
  async registerApplicant(
    @Body() dto: RegisterApplicantDto,
  ): Promise<RegisterApplicantResponseDto> {
    const link = await this.applicants.register(dto.email, dto.password);
    const message = 'A verification link has been sent to your email address.';
    if (!this.exposeDevTokens) return { message };
    return {
      message,
      nonceToken: link.rawToken,
      formId: link.formId,
      cohortId: link.cohortId,
      expiresAt: link.expiresAt.toISOString(),
    };
  }

  @Public()
  @Throttle(SENSITIVE)
  @Post('verify-nonce')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Check an application link and return who and what it is for' })
  @ApiOkResponse({ type: VerifyNonceResponseDto })
  verifyNonce(@Body() dto: NonceDto): Promise<VerifyNonceResponseDto> {
    return this.applicants.verify(dto.nonceToken);
  }

  @Public()
  @Throttle(SENSITIVE)
  @Post('consume-nonce')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark an application link as used' })
  @ApiOkResponse({ type: MessageDto })
  async consumeNonce(@Body() dto: NonceDto): Promise<MessageDto> {
    await this.applicants.consume(dto.nonceToken);
    return { message: 'Token consumed successfully' };
  }
}

@ApiTags('auth')
@Public()
@RawResponse()
@Controller({ path: '.well-known', version: VERSION_NEUTRAL })
export class JwksController {
  constructor(private readonly keys: JwtKeysService) {}

  /** Public keys so the Next.js server can verify access tokens without a shared secret. */
  @Get('jwks.json')
  jwks() {
    return this.keys.getJwks();
  }
}
