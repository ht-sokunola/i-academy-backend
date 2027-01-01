import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { RolesGuard } from './common/guards/roles.guard';
import { IdempotencyInterceptor } from './common/interceptors/idempotency.interceptor';
import { NoStoreInterceptor } from './common/interceptors/no-store.interceptor';
import { ResponseEnvelopeInterceptor } from './common/interceptors/response-envelope.interceptor';
import { TimeoutInterceptor } from './common/interceptors/timeout.interceptor';
import { createValidationPipe } from './common/pipes/validation.factory';
import { CoreModule } from './core/core.module';
import { HealthModule } from './core/health/health.module';
import { AppThrottlerGuard } from './core/throttling/app-throttler.guard';
import { ThrottlingModule } from './core/throttling/throttling.module';
import { AiProviderModule } from './modules/ai-provider/ai-provider.module';
import { ApplicationFormsModule } from './modules/application-forms/application-forms.module';
import { AssessmentsModule } from './modules/assessments/assessments.module';
import { AuditModule } from './modules/audit/audit.module';
import { AuthModule } from './modules/auth/auth.module';
import { ApplicationsModule } from './modules/applications/applications.module';
import { CertificatesModule } from './modules/certificates/certificates.module';
import { CohortsModule } from './modules/cohorts/cohorts.module';
import { JwtAuthGuard } from './modules/auth/jwt-auth.guard';
import { RolePermissionsModule } from './modules/role-permissions/role-permissions.module';
import { DashboardModule } from './modules/dashboard/dashboard.module';
import { DocumentsModule } from './modules/documents/documents.module';
import { EmailTemplatesModule } from './modules/email-templates/email-templates.module';
import { MeetingsModule } from './modules/meetings/meetings.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { ReportsModule } from './modules/reports/reports.module';
import { ResourcesModule } from './modules/resources/resources.module';
import { StudentsModule } from './modules/students/students.module';
import { SystemModule } from './modules/system/system.module';
import { TracksModule } from './modules/tracks/tracks.module';
import { TutorsModule } from './modules/tutors/tutors.module';
import { UsersModule } from './modules/users/users.module';

/**
 * API process root. Request pipeline: guards JWT → roles → throttle, then interceptors
 * (no-store, timeout, idempotency, response envelope), validation pipe, handler, and one
 * exception filter.
 */
@Module({
  imports: [
    CoreModule,
    ThrottlingModule,
    HealthModule,
    AuditModule,
    AiProviderModule,
    AuthModule,
    UsersModule,
    RolePermissionsModule,
    TracksModule,
    CohortsModule,
    CertificatesModule,
    ApplicationFormsModule,
    ApplicationsModule,
    DashboardModule,
    EmailTemplatesModule,
    MeetingsModule,
    NotificationsModule,
    ReportsModule,
    ResourcesModule,
    StudentsModule,
    TutorsModule,
    AssessmentsModule,
    DocumentsModule,
    SystemModule,
  ],
  providers: [
    { provide: APP_GUARD, useExisting: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
    { provide: APP_GUARD, useClass: AppThrottlerGuard },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
    { provide: APP_INTERCEPTOR, useClass: NoStoreInterceptor },
    { provide: APP_INTERCEPTOR, useClass: TimeoutInterceptor },
    { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
    { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor },
    { provide: APP_PIPE, useFactory: createValidationPipe },
  ],
})
export class AppModule {}
