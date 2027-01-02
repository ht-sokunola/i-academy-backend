import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Res,
  StreamableFile,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { RawResponse } from '../../common/decorators/raw-response.decorator';
import {
  ADMIN_ROLES,
  Authenticated,
  Roles,
  STAFF_ROLES,
} from '../../common/decorators/roles.decorator';
import { paged } from '../../common/interceptors/response-envelope.interceptor';
import { ParseId } from '../../common/pipes/parse-id.pipe';
import { ApiPagedResponse } from '../../common/openapi/responses';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import {
  BulkIssueCertificatesDto,
  BulkIssueResultDto,
  CertificateCandidatesDto,
  CertificateDto,
  CohortTrackQueryDto,
  IssueCertificateDto,
  ListCertificatesQueryDto,
  RevokeCertificateDto,
  VerifiedCertificateDto,
} from './certificates.dto';
import { CertificatesService } from './certificates.service';
import { CertificateListExtrasDto } from './certificates.dto';

/** Anyone may check a certificate without an account, so checking is rate limited per address. */
const VERIFYING = { default: { limit: 30, ttl: 60_000 } };

/**
 * Certificates: a graduate's proof of completing a track in a cohort. Admins issue and revoke
 * (both are changes, so the audit log records each one); trainers and tutors read the ones on
 * their tracks; a student reads their own; anyone can verify one by its code.
 */
@ApiTags('certificates')
@ApiBearerAuth()
@Roles(...ADMIN_ROLES)
@Controller('certificates')
export class CertificatesController {
  constructor(private readonly certificates: CertificatesService) {}

  @Roles(...STAFF_ROLES)
  @Get()
  @ApiOperation({
    summary:
      'List certificates, with a count per status. Trainers and tutors see their tracks only.',
  })
  @ApiPagedResponse(CertificateDto, CertificateListExtrasDto)
  async list(@Query() query: ListCertificatesQueryDto, @CurrentUser() user: AuthenticatedUser) {
    const result = await this.certificates.list(query, user);
    return paged(result.certificates, result.pagination, { stats: result.stats });
  }

  // The fixed paths are declared before `:id`, so none of them is read as a certificate id.
  @Authenticated()
  @Get('mine')
  @ApiOperation({ summary: 'The signed-in student’s own certificates, newest first' })
  @ApiOkResponse({ type: [CertificateDto] })
  mine(@CurrentUser() user: AuthenticatedUser): Promise<CertificateDto[]> {
    return this.certificates.mine(user);
  }

  @Get('candidates')
  @ApiOperation({
    summary:
      'Who a bulk issue for this cohort and track would reach, and who it would skip and why',
  })
  @ApiOkResponse({ type: CertificateCandidatesDto })
  candidates(@Query() query: CohortTrackQueryDto): Promise<CertificateCandidatesDto> {
    return this.certificates.candidates(query.cohortId, query.trackId);
  }

  @Public()
  @Throttle(VERIFYING)
  @Get('verify/:code')
  @ApiOperation({
    summary:
      'Check a certificate by its code. Public: returns the printed facts and the status only.',
  })
  @ApiOkResponse({ type: VerifiedCertificateDto })
  verify(@Param('code') code: string): Promise<VerifiedCertificateDto> {
    return this.certificates.verify(code);
  }

  @Post()
  @ApiOperation({ summary: 'Issue a certificate to one graduate, and email them' })
  @ApiCreatedResponse({ type: CertificateDto })
  issue(
    @Body() dto: IssueCertificateDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<CertificateDto> {
    return this.certificates.issue(dto, user);
  }

  @Post('bulk')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Issue to every graduate of a cohort and track who has none, and report who was skipped',
  })
  @ApiOkResponse({ type: BulkIssueResultDto })
  issueBulk(
    @Body() dto: BulkIssueCertificatesDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<BulkIssueResultDto> {
    return this.certificates.issueBulk(dto, user);
  }

  @Authenticated()
  @Get(':id')
  @ApiOperation({ summary: 'One certificate: for admins, the track’s teachers and its holder' })
  @ApiOkResponse({ type: CertificateDto })
  get(
    @Param('id', ParseId) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<CertificateDto> {
    return this.certificates.get(id, user);
  }

  @Authenticated()
  @RawResponse()
  @Get(':id/pdf')
  @ApiProduces('application/pdf')
  @ApiOkResponse({
    description: 'The file, as an attachment named after the certificate number',
    content: { 'application/pdf': { schema: { type: 'string', format: 'binary' } } },
  })
  @ApiOperation({
    summary:
      'The certificate as a PDF, made on request (same people as reading it). Not for a revoked one.',
  })
  async pdf(
    @Param('id', ParseId) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const file = await this.certificates.pdf(id, user);
    // The type is set on the file, not with @Header: a refusal must still go out as JSON.
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    return new StreamableFile(file.content, {
      type: 'application/pdf',
      length: file.content.length,
    });
  }

  @Post(':id/revoke')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Revoke a certificate, with the reason. It then verifies as revoked.' })
  @ApiOkResponse({ type: CertificateDto })
  revoke(
    @Param('id', ParseId) id: string,
    @Body() dto: RevokeCertificateDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<CertificateDto> {
    return this.certificates.revoke(id, dto.reason, user);
  }
}
