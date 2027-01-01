import { Module } from '@nestjs/common';
import { CoreModule } from '../../core/core.module';
import { EmailModule } from '../email/email.module';
import { IdentityModule } from '../identity/identity.module';
import { FirstSuperAdminService } from './first-super-admin.service';
import { UsersRepository } from './users.repository';

/** Root of the one-off command `dist/first-super-admin.js`. The API and worker never import it. */
@Module({
  imports: [CoreModule, IdentityModule, EmailModule],
  providers: [FirstSuperAdminService, UsersRepository],
})
export class FirstSuperAdminModule {}
