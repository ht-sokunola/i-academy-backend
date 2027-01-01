import { Inject, Injectable } from '@nestjs/common';
import { Transactional, TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { randomUUID } from 'node:crypto';
import { pagination } from '../../common/dto/pagination.dto';
import { DomainError } from '../../common/errors/domain.error';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { escapeHtml } from '../../common/utils/html.util';
import { newId } from '../../common/utils/id.util';
import {
  decodeUpload,
  DOCUMENT_TYPES,
  MAX_FILE_BYTES,
  MAX_FILE_LABEL,
} from '../../common/utils/upload.util';
import { CLOCK, Clock } from '../../core/clock/clock';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import { PrismaService } from '../../core/prisma/prisma.service';
import { ObjectStorage } from '../../core/storage/object-storage';
import type { Prisma } from '../../generated/prisma/client';
import {
  EmailMessageStatus,
  EmailRecipientType,
  Role,
  StudentStatus,
  TutorStatus,
  UserStatus,
} from '../../generated/prisma/enums';
import { EmailOutbox } from '../email/email-outbox.service';
import type { StoredAttachment } from '../email/email.types';
import { fillPlaceholders, safeEmailHtml } from './email-body';
import type {
  CreateEmailTemplateDto,
  EmailAttachmentDto,
  ListEmailMessagesQueryDto,
  ListEmailTemplatesQueryDto,
  SendEmailDto,
  UpdateEmailTemplateDto,
} from './email-templates.dto';

const person = { select: { id: true, email: true, profile: true } } as const;
const templateInclude = {
  createdBy: person,
  _count: { select: { messages: true } },
} satisfies Prisma.EmailTemplateInclude;
const messageInclude = {
  template: { select: { id: true, name: true } },
  sentBy: person,
} satisfies Prisma.EmailMessageInclude;

type TemplateRow = Prisma.EmailTemplateGetPayload<{ include: typeof templateInclude }>;
type MessageRow = Prisma.EmailMessageGetPayload<{ include: typeof messageInclude }>;
type Person = TemplateRow['createdBy'];

interface Recipient {
  userId: string;
  email: string;
  name: string;
  cohortName: string;
  trackName: string;
}

/** One message goes to this many people at most; a larger audience is sent in parts. */
const MAX_RECIPIENTS = 5000;
const TEAM_NAME = 'Heirs Tech Academy Team';
const templateNotFound = () => DomainError.notFound('Email template not found');

const presentPerson = (user: Person) => ({
  id: user.id,
  email: user.email,
  firstName: user.profile?.firstName ?? null,
  lastName: user.profile?.lastName ?? null,
});

const presentTemplate = (template: TemplateRow) => ({
  id: template.id,
  name: template.name,
  subject: template.subject,
  body: template.body,
  placeholders: template.placeholders,
  createdBy: presentPerson(template.createdBy),
  messageCount: template._count.messages,
  createdAt: template.createdAt.toISOString(),
  updatedAt: template.updatedAt.toISOString(),
});

const presentMessage = (message: MessageRow) => ({
  id: message.id,
  subject: message.subject,
  body: message.body,
  recipientType: message.recipientType,
  recipientFilter: message.recipientFilter ?? null,
  totalRecipients: message.totalRecipients,
  successCount: message.successCount,
  failCount: message.failCount,
  status: message.status,
  template: message.template,
  sentBy: presentPerson(message.sentBy),
  sentAt: message.sentAt?.toISOString() ?? null,
  createdAt: message.createdAt.toISOString(),
});

const fullName = (profile: { firstName: string; lastName: string } | null | undefined) =>
  `${profile?.firstName ?? ''} ${profile?.lastName ?? ''}`.trim();

@Injectable()
export class EmailTemplatesService extends PrismaRepository {
  constructor(
    txHost: TransactionHost<TransactionalAdapterPrisma<PrismaService>>,
    private readonly outbox: EmailOutbox,
    private readonly storage: ObjectStorage,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {
    super(txHost);
  }

  // ── Templates ──────────────────────────────────────────────────────────────

  async list(query: ListEmailTemplatesQueryDto) {
    const where: Prisma.EmailTemplateWhereInput = query.search
      ? {
          OR: [
            { name: { contains: query.search, mode: 'insensitive' } },
            { subject: { contains: query.search, mode: 'insensitive' } },
          ],
        }
      : {};
    const [rows, total] = await Promise.all([
      this.db.emailTemplate.findMany({
        where,
        include: templateInclude,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: query.skip,
        take: query.limit,
      }),
      this.db.emailTemplate.count({ where }),
    ]);
    return { templates: rows.map(presentTemplate), pagination: pagination(query, total) };
  }

  async get(id: string) {
    return presentTemplate(await this.require(id));
  }

  async create(input: CreateEmailTemplateDto, user: AuthenticatedUser) {
    const template = await this.db.emailTemplate.create({
      data: {
        name: input.name,
        subject: input.subject,
        body: input.body,
        placeholders: input.placeholders ?? [],
        createdById: user.id,
      },
      include: templateInclude,
    });
    return presentTemplate(template);
  }

  async update(id: string, input: UpdateEmailTemplateDto) {
    await this.require(id);
    const template = await this.db.emailTemplate.update({
      where: { id },
      data: {
        name: input.name,
        subject: input.subject,
        body: input.body,
        placeholders: input.placeholders,
      },
      include: templateInclude,
    });
    return presentTemplate(template);
  }

  /** Messages already sent from the template stay in the history, without the link to it. */
  async remove(id: string): Promise<void> {
    await this.require(id);
    await this.db.emailTemplate.delete({ where: { id } });
  }

  private async require(id: string): Promise<TemplateRow> {
    const template = await this.db.emailTemplate.findUnique({
      where: { id },
      include: templateInclude,
    });
    if (!template) throw templateNotFound();
    return template;
  }

  // ── Sending ────────────────────────────────────────────────────────────────

  /**
   * Queues one email per recipient and answers straight away with the message marked
   * `SENDING`. The worker delivers them and keeps the message's counts; it becomes `SENT` (or
   * `FAILED`, if none got through) when the last one is in.
   */
  async send(input: SendEmailDto, user: AuthenticatedUser) {
    const { subject, body } = await this.content(input);
    const recipients = await this.recipients(input);
    if (!recipients.length) {
      throw DomainError.validation('recipientType', 'Nobody matches that choice of recipients.');
    }
    if (recipients.length > MAX_RECIPIENTS) {
      throw DomainError.validation(
        'recipientType',
        `That is ${recipients.length} people. One message goes to ${MAX_RECIPIENTS} at most; narrow it to a cohort or track.`,
      );
    }
    const sender = await this.db.profile.findUnique({ where: { userId: user.id } });
    const messageId = newId();
    const attachments = await this.storeAttachments(messageId, input.attachments ?? []);
    try {
      const outboxIds = await this.queue(messageId, input, user.id, subject, body, recipients, {
        attachments,
        senderName: fullName(sender) || TEAM_NAME,
      });
      await this.outbox.dispatch(outboxIds);
    } catch (error) {
      await Promise.all(attachments.map((file) => this.storage.delete(file.key)));
      throw error;
    }
    const message = await this.db.emailMessage.findUniqueOrThrow({
      where: { id: messageId },
      include: messageInclude,
    });
    return presentMessage(message);
  }

  @Transactional()
  private async queue(
    messageId: string,
    input: SendEmailDto,
    sentById: string,
    subject: string,
    body: string,
    recipients: Recipient[],
    extras: { attachments: StoredAttachment[]; senderName: string },
  ): Promise<string[]> {
    await this.db.emailMessage.create({
      data: {
        id: messageId,
        subject,
        body,
        recipientType: input.recipientType,
        recipientFilter: input.recipientFilter ? { ...input.recipientFilter } : undefined,
        totalRecipients: recipients.length,
        status: EmailMessageStatus.SENDING,
        sentById,
        templateId: input.templateId ?? null,
        createdAt: this.clock.now(),
      },
    });
    const safeBody = safeEmailHtml(body);
    const ids: string[] = [];
    for (const recipient of recipients) {
      const values = {
        Name: recipient.name,
        Email: recipient.email,
        CohortName: recipient.cohortName,
        TrackName: recipient.trackName,
      };
      // A subject is one line of plain text; the body's values are escaped as they go in.
      const ownSubject = fillPlaceholders(subject, values).replace(/\s+/g, ' ').trim();
      ids.push(
        await this.outbox.enqueue({
          template: 'email-layout',
          to: recipient.email,
          subject: ownSubject,
          userId: recipient.userId,
          messageId,
          data: { Subject: ownSubject, Email: recipient.email, SenderName: extras.senderName },
          html: { Content: fillPlaceholders(safeBody, values, escapeHtml) },
          attachments: extras.attachments.length ? extras.attachments : undefined,
        }),
      );
    }
    return ids;
  }

  private async content(input: SendEmailDto): Promise<{ subject: string; body: string }> {
    if (input.templateId) {
      const template = await this.db.emailTemplate.findUnique({ where: { id: input.templateId } });
      if (!template) throw DomainError.validation('templateId', 'That template no longer exists.');
      return { subject: template.subject, body: template.body };
    }
    if (!input.subject || !input.body) {
      throw DomainError.validation(
        'subject',
        'Choose a template, or write a subject and a message.',
      );
    }
    return { subject: input.subject, body: input.body };
  }

  /** Files are stored once and attached to every email of the message. */
  private async storeAttachments(
    messageId: string,
    files: EmailAttachmentDto[],
  ): Promise<StoredAttachment[]> {
    const decoded = files.map((file) => ({
      ...decodeUpload(file, DOCUMENT_TYPES, 'Attach a PDF, an image or an Office file.'),
      filename: file.fileName.replace(/[^A-Za-z0-9._ -]/g, '_').slice(0, 100),
    }));
    const total = decoded.reduce((sum, file) => sum + file.buffer.length, 0);
    if (total > MAX_FILE_BYTES) {
      throw DomainError.validation(
        'attachments',
        `The attachments come to more than ${MAX_FILE_LABEL} together.`,
      );
    }
    const stored: StoredAttachment[] = [];
    for (const file of decoded) {
      const key = `broadcasts/${messageId}/${randomUUID()}-${file.filename}`;
      await this.storage.put(key, file.buffer, file.contentType);
      stored.push({ key, filename: file.filename, contentType: file.contentType });
    }
    return stored;
  }

  private async recipients(input: SendEmailDto): Promise<Recipient[]> {
    const active = { status: UserStatus.ACTIVE } as const;
    const type = input.recipientType;
    let found: Recipient[];
    if (type === EmailRecipientType.ADMINS || type === EmailRecipientType.TUTORS) {
      const users = await this.db.user.findMany({
        where:
          type === EmailRecipientType.ADMINS
            ? { ...active, role: { in: [Role.ADMIN, Role.SUPER_ADMIN] } }
            : { ...active, tutor: { status: TutorStatus.ACTIVE } },
        select: { id: true, email: true, profile: true },
        orderBy: { id: 'asc' },
      });
      found = users.map((user) => ({
        userId: user.id,
        email: user.email,
        name: fullName(user.profile) || user.email,
        cohortName: '',
        trackName: '',
      }));
    } else {
      const students = await this.db.student.findMany({
        where: {
          user: active,
          // Nobody is picked by name here, so someone who withdrew is never a recipient.
          status: { not: StudentStatus.WITHDRAWN },
          ...(await this.studentScope(input)),
        },
        select: {
          user: { select: { id: true, email: true, profile: true } },
          cohort: { select: { name: true } },
          track: { select: { name: true } },
        },
        orderBy: { id: 'asc' },
      });
      found = students.map((student) => ({
        userId: student.user.id,
        email: student.user.email,
        name: fullName(student.user.profile) || student.user.email,
        cohortName: student.cohort?.name ?? '',
        trackName: student.track?.name ?? '',
      }));
    }
    // One email per address, however many records point at it.
    return [...new Map(found.map((r) => [r.email.toLowerCase(), r])).values()];
  }

  private async studentScope(input: SendEmailDto): Promise<Prisma.StudentWhereInput> {
    const { cohortId, trackId } = input.recipientFilter ?? {};
    if (input.recipientType === EmailRecipientType.COHORT) {
      if (!cohortId || !(await this.db.cohort.count({ where: { id: cohortId } }))) {
        throw DomainError.validation('recipientFilter', 'Choose a cohort to send to.');
      }
      return { cohortId };
    }
    if (input.recipientType === EmailRecipientType.TRACK) {
      if (!trackId || !(await this.db.track.count({ where: { id: trackId } }))) {
        throw DomainError.validation('recipientFilter', 'Choose a track to send to.');
      }
      return { trackId };
    }
    return {};
  }

  // ── History ────────────────────────────────────────────────────────────────

  async listMessages(query: ListEmailMessagesQueryDto) {
    const where: Prisma.EmailMessageWhereInput = query.status ? { status: query.status } : {};
    const [rows, total] = await Promise.all([
      this.db.emailMessage.findMany({
        where,
        include: messageInclude,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: query.skip,
        take: query.limit,
      }),
      this.db.emailMessage.count({ where }),
    ]);
    return { messages: rows.map(presentMessage), pagination: pagination(query, total) };
  }
}
