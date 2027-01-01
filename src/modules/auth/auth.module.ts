import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import type { AuthConfig } from '../../config';
import { IdentityModule } from '../identity/identity.module';
import { ApplicantLinkService } from './applicant-link.service';
import { ApplicantRegistrationService } from './applicant-registration.service';
import { AuthController, JwksController } from './auth.controller';
import { AuthService } from './auth.service';
import { GoogleIdTokenVerifier, GoogleJwksIdTokenVerifier } from './google-id-token.verifier';
import { JwtAuthGuard } from './jwt-auth.guard';
import {
  MicrosoftIdTokenVerifier,
  MicrosoftJwksIdTokenVerifier,
} from './microsoft-id-token.verifier';
import { JwtKeysService } from './jwt-keys.service';
import { JwtStrategy } from './jwt.strategy';

@Module({
  imports: [
    IdentityModule,
    PassportModule.register({ defaultStrategy: 'jwt' }),
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const auth = config.getOrThrow<AuthConfig>('auth');
        return {
          privateKey: auth.privateKey,
          publicKey: auth.publicKey,
          signOptions: {
            algorithm: 'ES256',
            keyid: auth.keyId,
            issuer: auth.issuer,
            audience: auth.audience,
            expiresIn: auth.accessTokenTtlSeconds,
          },
          verifyOptions: { algorithms: ['ES256'], issuer: auth.issuer, audience: auth.audience },
        };
      },
    }),
  ],
  controllers: [AuthController, JwksController],
  providers: [
    AuthService,
    ApplicantRegistrationService,
    ApplicantLinkService,
    JwtKeysService,
    JwtStrategy,
    JwtAuthGuard,
    { provide: GoogleIdTokenVerifier, useClass: GoogleJwksIdTokenVerifier },
    { provide: MicrosoftIdTokenVerifier, useClass: MicrosoftJwksIdTokenVerifier },
  ],
  exports: [JwtAuthGuard],
})
export class AuthModule {}
