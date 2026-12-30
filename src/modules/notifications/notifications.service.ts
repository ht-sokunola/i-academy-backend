import { Inject, Injectable } from '@nestjs/common';
import { Transactional, TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { ADMIN_ROLES } from '../../common/decorators/roles.decorator';
import { DomainError } from '../../common/errors/domain.error';
import { ErrorCode } from '../../common/errors/error-codes';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { newId } from '../../common/utils/id.util';
import { CLOCK, Clock } from '../../core/clock/clock';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import { PrismaService } from '../../core/prisma/prisma.service';
import { Prisma } from '../../generated/prisma/client';
import { listOf, ListQueryDto } from '../assessments/assessments.dto';
import type { CreateNotificationDto, InboxQueryDto, PreferencesDto } from './notifications.dto';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const withCohort = { cohort: { select: { name: true } } } satisfies Prisma.NotificationInclude;
type NotificationRow = Prisma.NotificationGetPayload<{ include: typeof withCohort }>;

const notFound = () => DomainError.notFound('Notification not found');
const isAdmin = (user: AuthenticatedUser) => ADMIN_ROLES.includes(user.role);

const DEFAULT_PREFERENCES = {
  email_notifications: true,
  sms_notifications: false,
  push_notifications: true,
  weekly_reports: true,
};

/** A notification as its author sees it. Delivery is into inboxes, so it cannot fail. */
function present(row: NotificationRow, read = 0) {
  return {
    notification_id: row.id,
    title: row.title,
    message: row.message,
    notification_type: row.type,
    priority: row.priority,
    cohort: row.cohort?.name ?? '',
    target_all: row.targetAll,
    status: row.sentAt ? 'sent' : 'draft',
    total_recipients: row.totalRecipients,
    successful_deliveries: row.sentAt ? row.totalRecipients : 0,
    failed_deliveries: 0,
    read_count: read,
    action_url: row.actionUrl,
    icon_url: row.iconUrl,
    image_url: row.imageUrl,
    expires_at: row.expiresAt?.toISOString() ?? null,
    created_at: row.createdAt.toISOString(),
    sent_at: row.sentAt?.toISOString() ?? null,
  };
}

@Injectable()
export class NotificationsService extends PrismaRepository {
  constructor(
    txHost: TransactionHost<TransactionalAdapterPrisma<PrismaService>>,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {
    super(txHost);
  }

  // ── Written by staff ───────────────────────────────────────────────────────

  /** Admins see every notification; trainers and tutors the ones they wrote. */
  private mine(user: AuthenticatedUser): Prisma.NotificationWhereInput {
    return isAdmin(user) ? {} : { createdById: user.id };
  }

  async list(query: ListQueryDto, user: AuthenticatedUser) {
    const where = this.mine(user);
    const [rows, total] = await Promise.all([
      this.db.notification.findMany({
        where,
        include: withCohort,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: query.skip,
        take: query.page_size,
      }),
      this.db.notification.count({ where }),
    ]);
    const read = await this.readCounts(rows.map((row) => row.id));
    return listOf(
      'notifications',
      rows.map((row) => present(row, read.get(row.id))),
      total,
      query,
      { message: 'Notifications retrieved' },
    );
  }

  private async readCounts(ids: string[]): Promise<Map<string, number>> {
    if (!ids.length) return new Map();
    const rows = await this.db.notificationRecipient.groupBy({
      by: ['notificationId'],
      where: { notificationId: { in: ids }, readAt: { not: null } },
      _count: { _all: true },
    });
    return new Map(rows.map((row) => [row.notificationId, row._count._all]));
  }

  async get(id: string, user: AuthenticatedUser) {
    const row = await this.find(id, user);
    return present(row, (await this.readCounts([id])).get(id));
  }

  private async find(id: string, user: AuthenticatedUser): Promise<NotificationRow> {
    const row = await this.db.notification.findFirst({
      where: { id, ...this.mine(user) },
      include: withCohort,
    });
    if (!row) throw notFound();
    return row;
  }

  async create(dto: CreateNotificationDto, user: AuthenticatedUser) {
    const cohortId = dto.cohort ? await this.cohortId(dto.cohort) : null;
    const people = [...new Set(dto.target_user_ids ?? [])];
    const id = newId();
    const sent = await this.store(id, dto, cohortId, people, user);
    return sent ?? this.get(id, user);
  }

  @Transactional()
  private async store(
    id: string,
    dto: CreateNotificationDto,
    cohortId: string | null,
    people: string[],
    user: AuthenticatedUser,
  ) {
    await this.db.notification.create({
      data: {
        id,
        title: dto.title,
        message: dto.message,
        type: dto.notification_type,
        priority: dto.priority ?? 'normal',
        targetAll: dto.target_all ?? (!cohortId && !people.length),
        cohortId,
        targetUserIds: people,
        actionUrl: dto.action_url ?? null,
        iconUrl: dto.icon_url ?? null,
        imageUrl: dto.image_url ?? null,
        expiresAt: dto.expires_at ? new Date(dto.expires_at) : null,
        createdById: user.id,
        createdAt: this.clock.now(),
      },
    });
    if (!dto.send_immediately) return null;
    await this.deliver(id, user);
    return this.get(id, user);
  }

  private async cohortId(value: string): Promise<string> {
    const cohort = await this.db.cohort.findFirst({
      where: UUID.test(value) ? { id: value } : { name: { equals: value, mode: 'insensitive' } },
      select: { id: true },
    });
    if (!cohort) throw DomainError.validation('cohort', 'Cohort not found');
    return cohort.id;
  }

  async send(id: string, user: AuthenticatedUser) {
    await this.find(id, user);
    const row = await this.deliver(id, user);
    return {
      notification_id: id,
      total_recipients: row.totalRecipients,
      successful: row.totalRecipients,
      failed: 0,
      sent_at: row.sentAt!.toISOString(),
      message: `Sent to ${row.totalRecipients} ${row.totalRecipients === 1 ? 'person' : 'people'}`,
    };
  }

  /**
   * Copies the notification into each recipient's inbox, once. The row lock makes two
   * "send" clicks one delivery; a notification that reaches nobody is not marked sent.
   */
  @Transactional()
  private async deliver(id: string, user: AuthenticatedUser) {
    await this.db.$queryRaw`SELECT "id" FROM "notifications" WHERE "id" = ${id}::uuid FOR UPDATE`;
    const row = await this.db.notification.findUniqueOrThrow({ where: { id } });
    if (row.sentAt) {
      throw DomainError.conflict(
        ErrorCode.NOTIFICATION_ALREADY_SENT,
        'This notification has already been sent.',
      );
    }
    const now = this.clock.now();
    const delivered = await this.db.$executeRaw`
      INSERT INTO "notification_recipients" ("notification_id", "user_id", "delivered_at")
      SELECT ${id}::uuid, u."id", ${now}
      FROM "users" u
      WHERE ${await this.audience(row, user)}
      ON CONFLICT DO NOTHING`;
    if (!delivered) {
      throw DomainError.badRequest(
        ErrorCode.NO_RECIPIENTS,
        'Nobody matches this notification, so it was not sent.',
      );
    }
    return this.db.notification.update({
      where: { id },
      data: { sentAt: now, totalRecipients: delivered },
    });
  }

  /**
   * Who receives it, as a condition on `users u`. Named people win over a cohort, a cohort
   * over "everyone". A trainer or tutor only ever reaches students on tracks they teach,
   * whatever was asked for. Nobody is sent their own notification.
   */
  private async audience(
    row: { targetUserIds: string[]; cohortId: string | null },
    sender: AuthenticatedUser,
  ): Promise<Prisma.Sql> {
    const conditions = [
      Prisma.sql`u."status" = 'ACTIVE'`,
      Prisma.sql`u."id" <> ${sender.id}::uuid`,
    ];
    if (row.targetUserIds.length) {
      conditions.push(Prisma.sql`u."id" = ANY(${row.targetUserIds}::uuid[])`);
    } else if (row.cohortId) {
      conditions.push(Prisma.sql`EXISTS (
        SELECT 1 FROM "students" s
        WHERE s."user_id" = u."id" AND s."cohort_id" = ${row.cohortId}::uuid)`);
    }
    if (!isAdmin(sender)) {
      const taught = await this.db.trackTutor.findMany({
        where: { tutor: { userId: sender.id } },
        select: { trackId: true },
      });
      conditions.push(Prisma.sql`EXISTS (
        SELECT 1 FROM "students" s
        WHERE s."user_id" = u."id"
          AND s."track_id" = ANY(${taught.map((track) => track.trackId)}::uuid[]))`);
    }
    return Prisma.join(conditions, ' AND ');
  }

  /** Removes it from every inbox as well. */
  async remove(id: string, user: AuthenticatedUser) {
    const row = await this.find(id, user);
    await this.db.notification.delete({ where: { id } });
    return present(row);
  }

  // ── Read by recipients ─────────────────────────────────────────────────────

  private inbox(userId: string): Prisma.NotificationRecipientWhereInput {
    const now = this.clock.now();
    return {
      userId,
      notification: { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
    };
  }

  async received(query: InboxQueryDto, user: AuthenticatedUser) {
    const all = this.inbox(user.id);
    const where = query.unread_only ? { ...all, readAt: null } : all;
    const [rows, total, unread] = await Promise.all([
      this.db.notificationRecipient.findMany({
        where,
        include: { notification: true },
        orderBy: [{ deliveredAt: 'desc' }, { notificationId: 'desc' }],
        skip: query.skip,
        take: query.page_size,
      }),
      this.db.notificationRecipient.count({ where }),
      this.db.notificationRecipient.count({ where: { ...all, readAt: null } }),
    ]);
    return listOf(
      'notifications',
      rows.map(({ notification, deliveredAt, readAt }) => ({
        notification_id: notification.id,
        title: notification.title,
        message: notification.message,
        notification_type: notification.type,
        priority: notification.priority,
        action_url: notification.actionUrl,
        icon_url: notification.iconUrl,
        image_url: notification.imageUrl,
        is_read: readAt !== null,
        read_at: readAt?.toISOString() ?? null,
        created_at: deliveredAt.toISOString(),
      })),
      total,
      query,
      { unread },
    );
  }

  async unreadCount(user: AuthenticatedUser) {
    const unread = await this.db.notificationRecipient.count({
      where: { ...this.inbox(user.id), readAt: null },
    });
    return { unread };
  }

  async markRead(id: string, user: AuthenticatedUser) {
    const key = { notificationId_userId: { notificationId: id, userId: user.id } };
    const row = await this.db.notificationRecipient.findUnique({ where: key });
    if (!row) throw notFound();
    const readAt = row.readAt ?? this.clock.now();
    if (!row.readAt) {
      await this.db.notificationRecipient.updateMany({
        where: { notificationId: id, userId: user.id, readAt: null },
        data: { readAt },
      });
    }
    return { notification_id: id, is_read: true, read_at: readAt.toISOString() };
  }

  async markAllRead(user: AuthenticatedUser) {
    const { count } = await this.db.notificationRecipient.updateMany({
      where: { userId: user.id, readAt: null },
      data: { readAt: this.clock.now() },
    });
    return { marked: count };
  }

  // ── Preferences ────────────────────────────────────────────────────────────

  /** Your own, or anyone's if you are an admin. */
  private async subject(userId: string | undefined, user: AuthenticatedUser): Promise<string> {
    if (!userId || userId === user.id) return user.id;
    if (!isAdmin(user)) throw DomainError.forbidden('You can only manage your own preferences.');
    const exists = await this.db.user.count({ where: { id: userId } });
    if (!exists) throw DomainError.notFound('User not found');
    return userId;
  }

  async preferences(userId: string | undefined, user: AuthenticatedUser) {
    const id = await this.subject(userId, user);
    const row = await this.db.notificationPreference.findUnique({ where: { userId: id } });
    if (!row) return DEFAULT_PREFERENCES;
    return {
      email_notifications: row.emailNotifications,
      sms_notifications: row.smsNotifications,
      push_notifications: row.pushNotifications,
      weekly_reports: row.weeklyReports,
    };
  }

  async setPreferences(userId: string | undefined, dto: PreferencesDto, user: AuthenticatedUser) {
    const id = await this.subject(userId, user);
    const data = {
      emailNotifications: dto.email_notifications,
      smsNotifications: dto.sms_notifications,
      pushNotifications: dto.push_notifications,
      weeklyReports: dto.weekly_reports,
    };
    await this.db.notificationPreference.upsert({
      where: { userId: id },
      create: { userId: id, ...data },
      update: data,
    });
    return { ...dto };
  }
}
