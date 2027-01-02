import { Injectable } from '@nestjs/common';
import { ADMIN_ROLES } from '../../common/decorators/roles.decorator';
import { DomainError } from '../../common/errors/domain.error';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import {
  DEFAULT_PREFERENCES,
  fromRow,
  type NotificationPreferences,
} from './notification-policy.service';
import type { PreferencesDto } from './notifications.dto';

const isAdmin = (user: AuthenticatedUser) => ADMIN_ROLES.includes(user.role);

/** Which optional emails a person gets. */
@Injectable()
export class NotificationsService extends PrismaRepository {
  /** Your own, or anyone's if you are an admin. */
  private async subject(userId: string | undefined, user: AuthenticatedUser): Promise<string> {
    if (!userId || userId === user.id) return user.id;
    if (!isAdmin(user)) throw DomainError.forbidden('You can only manage your own preferences.');
    const exists = await this.db.user.count({ where: { id: userId } });
    if (!exists) throw DomainError.notFound('User not found');
    return userId;
  }

  async preferences(
    userId: string | undefined,
    user: AuthenticatedUser,
  ): Promise<NotificationPreferences> {
    const id = await this.subject(userId, user);
    const row = await this.db.notificationPreference.findUnique({ where: { userId: id } });
    return row ? fromRow(row) : { ...DEFAULT_PREFERENCES };
  }

  /**
   * Replaces the switches. Each may arrive under its current name or its deprecated one (the
   * current name wins); the DTO has already refused a request that names neither. Only an old
   * client can leave `update_emails` out, and then what is stored for it stays.
   */
  async setPreferences(
    userId: string | undefined,
    dto: PreferencesDto,
    user: AuthenticatedUser,
  ): Promise<NotificationPreferences> {
    const id = await this.subject(userId, user);
    const data = {
      emailEnabled: (dto.email_enabled ?? dto.email_notifications) as boolean,
      reminderEmails: (dto.reminder_emails ?? dto.push_notifications) as boolean,
      resultEmails: (dto.result_emails ?? dto.weekly_reports) as boolean,
      ...(dto.update_emails === undefined ? {} : { updateEmails: dto.update_emails }),
    };
    const row = await this.db.notificationPreference.upsert({
      where: { userId: id },
      create: { userId: id, ...data },
      update: data,
    });
    return fromRow(row);
  }
}
