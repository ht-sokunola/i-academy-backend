import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Ip,
  Post,
  Res,
} from '@nestjs/common';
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
import type { Response } from 'express';
import { auditActor } from '../audit/audit.middleware';
import type { AuthUser } from '../identity/account-state';
import { ApplicantLinkService } from './applicant-link.service';
import { ApplicantRegistrationService } from './applicant-registration.service';
import { AuthService, ClientMeta, LoginResult, TokenPair } from './auth.service';
import {
  ApplicantLinkDto,
  ChangePasswordDto,
  ForgotPasswordDto,
  GoogleLoginDto,
  MicrosoftLoginDto,
  LoginDto,
  LogoutDto,
  NonceDto,
  OpenApplicantLinkDto,
  RefreshDto,
  RegisterApplicantDto,
  ResetPasswordDto,
} from './dto/auth.dto';
import {
  ApplicantAccessDto,
  AuthUserDto,
  LoginResponseDto,
  MessageDto,
  RegisterApplicantResponseDto,
  TokenPairDto,
  VerifyNonceResponseDto,
} from './dto/auth.responses';
import { JwksDto } from './dto/jwks.dto';
import { JwtKeysService } from './jwt-keys.service';

/** Credential and email-sending endpoints are throttled tightly per client. */
const SENSITIVE = { default: { limit: 10, ttl: 60_000 } };

/**
 * Where the request came from, plus the hook that puts the account on its audit row: a sign-in
 * carries no access token, so nothing else would say whose it was.
 */
const clientMeta = (res: Response, ip: string, userAgent?: string): ClientMeta => ({
  ip,
  userAgent,
  identify: (account) => auditActor(res, account),
});

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  private readonly exposeDevTokens: boolean;

  constructor(
    private readonly auth: AuthService,
    private readonly applicants: ApplicantRegistrationService,
    private readonly applicantLinks: ApplicantLinkService,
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
    @Res({ passthrough: true }) res: Response,
    @Headers('user-agent') ua?: string,
  ): Promise<LoginResult> {
    return this.auth.login(dto.email, dto.password, clientMeta(res, ip, ua));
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
    @Res({ passthrough: true }) res: Response,
    @Headers('user-agent') ua?: string,
  ): Promise<LoginResult> {
    return this.auth.googleLogin(dto.idToken, clientMeta(res, ip, ua));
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
    @Res({ passthrough: true }) res: Response,
    @Headers('user-agent') ua?: string,
  ): Promise<LoginResult> {
    return this.auth.microsoftLogin(dto.idToken, clientMeta(res, ip, ua));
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
    @Res({ passthrough: true }) res: Response,
    @Headers('user-agent') ua?: string,
  ): Promise<TokenPair> {
    return this.auth.refresh(dto.refreshToken, clientMeta(res, ip, ua));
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

  @ApiBearerAuth()
  @Authenticated()
  @Throttle(SENSITIVE)
  @Post('change-password')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Change your own password. Signs you out everywhere else and emails you a notice.',
  })
  @ApiOkResponse({ type: MessageDto })
  async changePassword(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ChangePasswordDto,
  ): Promise<MessageDto> {
    await this.auth.changePassword(user, dto.currentPassword, dto.password);
    return { message: 'Password changed' };
  }

  @Public()
  @Throttle(SENSITIVE)
  @Post('register-applicant')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Start an application: emails a link to the application form, or to the application when there is one already (always answers the same way)',
  })
  @ApiOkResponse({ type: RegisterApplicantResponseDto })
  async registerApplicant(
    @Body() dto: RegisterApplicantDto,
  ): Promise<RegisterApplicantResponseDto> {
    const link = await this.applicants.register(dto.email);
    const message = 'Check your email: we have sent you a link to continue.';
    if (!this.exposeDevTokens || !link) return { message };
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
  @Post('applicant-link')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Email an applicant a link to their application (always answers the same way)',
  })
  @ApiOkResponse({ type: MessageDto })
  async requestApplicantLink(@Body() dto: ApplicantLinkDto): Promise<MessageDto> {
    await this.applicantLinks.request(dto.email);
    return {
      message: 'If an application was made with that email address, we have sent it a link.',
    };
  }

  @Public()
  @Throttle(SENSITIVE)
  @Post('applicant-link/open')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Use an emailed applicant link: which application it opens. Works once.',
  })
  @ApiOkResponse({ type: ApplicantAccessDto })
  openApplicantLink(@Body() dto: OpenApplicantLinkDto): Promise<ApplicantAccessDto> {
    return this.applicantLinks.open(dto.token);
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
  @ApiOkResponse({ type: JwksDto })
  jwks(): JwksDto {
    return this.keys.getJwks();
  }
}
