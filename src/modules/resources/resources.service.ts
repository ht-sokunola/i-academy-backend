import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { randomUUID } from 'node:crypto';
import type { StorageConfig } from '../../config';
import { ADMIN_ROLES } from '../../common/decorators/roles.decorator';
import { sortedBy, type SortOrder } from '../../common/dto/sorting.dto';
import { pagination } from '../../common/dto/pagination.dto';
import { DomainError } from '../../common/errors/domain.error';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import { decodeUpload, RESOURCE_TYPES } from '../../common/utils/upload.util';
import { CLOCK, Clock } from '../../core/clock/clock';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import { PrismaService } from '../../core/prisma/prisma.service';
import { ObjectStorage, RESOURCE_URL_TTL_SECONDS } from '../../core/storage/object-storage';
import { Prisma } from '../../generated/prisma/client';
import { Role } from '../../generated/prisma/enums';
import { documentFileName } from '../applications/document-names';
import {
  type CreateResourceDto,
  isResourceKey,
  type ListResourcesQueryDto,
  RESOURCE_KEY_PREFIX,
  type UpdateResourceDto,
  type UploadResourceFileDto,
} from './resources.dto';
import type { ResourceDto } from './resources.responses';

const resourceInclude = {
  track: { select: { id: true, name: true } },
  createdBy: { include: { profile: true } },
} satisfies Prisma.ResourceInclude;

type ResourceRow = Prisma.ResourceGetPayload<{ include: typeof resourceInclude }>;

/** `null` means every track; otherwise the tracks this person may see or change. */
type Reach = string[] | null;

const resourceNotFound = () => DomainError.notFound('Resource not found');
const json = (value: object | null | undefined) =>
  value === undefined ? undefined : (value ?? Prisma.JsonNull);

const SORT: Record<
  NonNullable<ListResourcesQueryDto['sort']>,
  (order: SortOrder) => Prisma.ResourceOrderByWithRelationInput
> = {
  title: (title) => ({ title }),
  type: (type) => ({ type }),
  track: (name) => ({ track: { name } }),
  isPublished: (isPublished) => ({ isPublished }),
  createdAt: (createdAt) => ({ createdAt }),
};

@Injectable()
export class ResourcesService extends PrismaRepository {
  private readonly bucket: string;

  constructor(
    txHost: TransactionHost<TransactionalAdapterPrisma<PrismaService>>,
    private readonly storage: ObjectStorage,
    @Inject(CLOCK) private readonly clock: Clock,
    config: ConfigService,
  ) {
    super(txHost);
    this.bucket = config.getOrThrow<StorageConfig>('storage').bucket;
  }

  async list(query: ListResourcesQueryDto, user: AuthenticatedUser) {
    const reach = await this.reach(user);
    const search = query.search;
    const where: Prisma.ResourceWhereInput = {
      deletedAt: null,
      AND: [
        reach ? { trackId: { in: reach } } : {},
        query.trackId ? { trackId: query.trackId } : {},
      ],
      ...(query.type ? { type: query.type } : {}),
      // Students see what has been published, whatever they ask for.
      ...(user.role === Role.STUDENT
        ? { isPublished: true }
        : query.isPublished !== undefined
          ? { isPublished: query.isPublished }
          : {}),
      ...(search
        ? {
            OR: [
              { title: { contains: search, mode: 'insensitive' } },
              { description: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const [rows, total] = await Promise.all([
      this.db.resource.findMany({
        where,
        include: resourceInclude,
        orderBy: sortedBy(query, SORT, [
          { position: 'asc' },
          { createdAt: 'desc' },
          { id: 'desc' },
        ]),
        skip: query.skip,
        take: query.limit,
      }),
      this.db.resource.count({ where }),
    ]);
    return {
      resources: await Promise.all(rows.map((row) => this.present(row))),
      pagination: pagination(query, total),
    };
  }

  async get(id: string, user: AuthenticatedUser) {
    const resource = await this.open(id, user);
    if (user.role === Role.STUDENT && !resource.isPublished) throw resourceNotFound();
    return this.present(resource);
  }

  async create(input: CreateResourceDto, user: AuthenticatedUser) {
    await this.assertMayUseTrack(input.trackId, user);
    this.assertFileBelongsToTrack(input.url, input.trackId);
    this.assertFileBelongsToTrack(input.thumbnail, input.trackId, undefined, 'thumbnail');
    const resource = await this.db.resource.create({
      data: {
        title: input.title,
        description: input.description || null,
        type: input.type,
        url: input.url,
        size: input.size ?? null,
        duration: input.duration ?? null,
        mimeType: input.mimeType ?? null,
        thumbnail: input.thumbnail ?? null,
        metadata: json(input.metadata),
        isPublished: input.isPublished ?? false,
        position: input.position ?? 0,
        trackId: input.trackId,
        createdById: user.id,
      },
      include: resourceInclude,
    });
    return this.present(resource);
  }

  async update(id: string, input: UpdateResourceDto, user: AuthenticatedUser) {
    const current = await this.open(id, user);
    if (input.trackId && input.trackId !== current.trackId) {
      await this.assertMayUseTrack(input.trackId, user);
    }
    const trackId = input.trackId ?? current.trackId;
    const url = input.url ?? current.url;
    if (input.url || input.trackId) this.assertFileBelongsToTrack(url, trackId, current.url);
    this.assertFileBelongsToTrack(input.thumbnail, trackId, current.thumbnail, 'thumbnail');
    const updated = await this.db.resource.update({
      where: { id },
      data: {
        title: input.title,
        description: input.description,
        type: input.type,
        url: input.url,
        size: input.size,
        duration: input.duration,
        mimeType: input.mimeType,
        thumbnail: input.thumbnail,
        metadata: json(input.metadata),
        isPublished: input.isPublished,
        position: input.position,
        trackId: input.trackId,
      },
      include: resourceInclude,
    });
    // A file that has been replaced is no longer reachable from anywhere.
    const replaced = this.fileKey(current.url);
    if (replaced && input.url && input.url !== current.url) await this.storage.delete(replaced);
    return this.present(updated);
  }

  /** Hides the resource and removes its file. */
  async remove(id: string, user: AuthenticatedUser): Promise<void> {
    const resource = await this.open(id, user);
    await this.db.resource.update({ where: { id }, data: { deletedAt: this.clock.now() } });
    const key = this.fileKey(resource.url);
    if (key) await this.storage.delete(key);
  }

  /** Stores a file for a track and returns its key, to send as `url` when creating the resource. */
  async upload(input: UploadResourceFileDto, user: AuthenticatedUser) {
    await this.assertMayUseTrack(input.trackId, user);
    const file = decodeUpload(
      input,
      RESOURCE_TYPES,
      'Upload a PDF, an image, an Office file or audio (MP3, WAV, OGG).',
    );
    const profile = await this.db.profile.findUnique({ where: { userId: user.id } });
    const fileName = documentFileName(
      { firstName: profile?.firstName ?? '', lastName: profile?.lastName ?? '' },
      undefined,
      input.fileName,
      this.clock.now(),
    );
    const key = `${RESOURCE_KEY_PREFIX}${input.trackId}/${randomUUID()}-${fileName}`;
    await this.storage.put(key, file.buffer, file.contentType);
    return { key, size: file.buffer.length, mimeType: file.contentType, fileName };
  }

  // ── Who may reach what ─────────────────────────────────────────────────────

  private async reach(user: AuthenticatedUser): Promise<Reach> {
    if (ADMIN_ROLES.includes(user.role)) return null;
    if (user.role === Role.STUDENT) {
      const student = await this.db.student.findUnique({
        where: { userId: user.id },
        select: { trackId: true },
      });
      return student?.trackId ? [student.trackId] : [];
    }
    const taught = await this.db.trackTutor.findMany({
      where: { tutor: { userId: user.id } },
      select: { trackId: true },
    });
    return taught.map((row) => row.trackId);
  }

  /** The resource, if it is on a track this person can reach. Otherwise there is no such resource. */
  private async open(id: string, user: AuthenticatedUser): Promise<ResourceRow> {
    const resource = await this.db.resource.findFirst({
      where: { id, deletedAt: null },
      include: resourceInclude,
    });
    if (!resource) throw resourceNotFound();
    const reach = await this.reach(user);
    if (reach && !reach.includes(resource.trackId)) throw resourceNotFound();
    return resource;
  }

  private async assertMayUseTrack(trackId: string, user: AuthenticatedUser): Promise<void> {
    const exists = await this.db.track.count({ where: { id: trackId } });
    if (!exists) throw DomainError.validation('trackId', 'That track does not exist.');
    const reach = await this.reach(user);
    if (reach && !reach.includes(trackId)) {
      throw DomainError.forbidden('You can only add material to tracks you teach.');
    }
  }

  /**
   * A stored file must have been uploaded for the resource's own track, so a resource cannot be
   * pointed at another track's file, whether it is named by its key or by the bucket's full
   * address. A file the resource already had is left alone.
   */
  private assertFileBelongsToTrack(
    value: string | null | undefined,
    trackId: string,
    existing?: string | null,
    field: 'url' | 'thumbnail' = 'url',
  ): void {
    if (!value || value === existing) return;
    const key = this.fileKey(value);
    if (key && !key.startsWith(`${RESOURCE_KEY_PREFIX}${trackId}/`)) {
      throw DomainError.validation(field, 'Upload the file for this track first.');
    }
  }

  // ── Files and links ────────────────────────────────────────────────────────

  /**
   * The storage key behind a stored value, or null for a link to somewhere else. Older rows hold
   * the bucket's full address; those count only when they point under `resources/`.
   */
  private fileKey(value: string): string | null {
    if (isResourceKey(value)) return value;
    if (!this.bucket) return null;
    try {
      const url = new URL(value);
      if (!url.hostname.startsWith(`${this.bucket}.s3.`)) return null;
      const key = decodeURIComponent(url.pathname.slice(1));
      return isResourceKey(key) ? key : null;
    } catch {
      return null;
    }
  }

  private async present(resource: ResourceRow): Promise<ResourceDto> {
    const key = this.fileKey(resource.url);
    const thumbnailKey = resource.thumbnail ? this.fileKey(resource.thumbnail) : null;
    const profile = resource.createdBy.profile;
    return {
      id: resource.id,
      title: resource.title,
      description: resource.description,
      type: resource.type,
      // A fresh link for a stored file; a link to somewhere else as it was entered.
      url: key ? await this.storage.signedUrl(key, RESOURCE_URL_TTL_SECONDS) : resource.url,
      fileKey: key,
      size: resource.size,
      duration: resource.duration,
      mimeType: resource.mimeType,
      thumbnail: thumbnailKey
        ? await this.storage.signedUrl(thumbnailKey, RESOURCE_URL_TTL_SECONDS)
        : resource.thumbnail,
      metadata: resource.metadata as Record<string, unknown> | null,
      track: resource.track,
      createdBy: {
        id: resource.createdBy.id,
        firstName: profile?.firstName ?? null,
        lastName: profile?.lastName ?? null,
      },
      isPublished: resource.isPublished,
      position: resource.position,
      createdAt: resource.createdAt.toISOString(),
      updatedAt: resource.updatedAt.toISOString(),
    };
  }
}
