import { Injectable } from '@nestjs/common';
import { Transactional } from '@nestjs-cls/transactional';
import { pagination } from '../../common/dto/pagination.dto';
import { sortedBy, type SortOrder } from '../../common/dto/sorting.dto';
import { DomainError } from '../../common/errors/domain.error';
import { ErrorCode } from '../../common/errors/error-codes';
import { assertUnused, stillActive } from '../../common/errors/in-use';
import { PrismaRepository } from '../../core/prisma/prisma.repository';
import type { Prisma } from '../../generated/prisma/client';
import type {
  ApplicationFormDto,
  CreateApplicationFormDto,
  FormFieldDto,
  ListApplicationFormsQueryDto,
  UpdateApplicationFormDto,
} from './application-forms.dto';

const counts = { _count: { select: { cohorts: true, applications: true } } } as const;
const detail = {
  ...counts,
  cohorts: {
    select: { id: true, name: true, description: true, acceptingApplications: true },
    orderBy: { createdAt: 'desc' },
  },
} satisfies Prisma.ApplicationFormInclude;

type FormRow = Prisma.ApplicationFormGetPayload<{ include: typeof counts }> & {
  cohorts?: Prisma.ApplicationFormGetPayload<{ include: typeof detail }>['cohorts'];
};

const notFound = () => DomainError.notFound('Application form not found');

type Sort = NonNullable<ListApplicationFormsQueryDto['sort']>;
const SORT: Record<Sort, (order: SortOrder) => Prisma.ApplicationFormOrderByWithRelationInput> = {
  name: (name) => ({ name }),
  createdAt: (createdAt) => ({ createdAt }),
  status: (order) => ({ isActive: order }),
  applications: (_count) => ({ applications: { _count } }),
};

@Injectable()
export class ApplicationFormsService extends PrismaRepository {
  async list(query: ListApplicationFormsQueryDto) {
    const where: Prisma.ApplicationFormWhereInput = {
      ...(query.active !== undefined ? { isActive: query.active } : {}),
      ...(query.search
        ? {
            OR: [
              { name: { contains: query.search, mode: 'insensitive' } },
              { description: { contains: query.search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const [rows, total] = await Promise.all([
      this.db.applicationForm.findMany({
        where,
        include: counts,
        orderBy: sortedBy<Sort, Prisma.ApplicationFormOrderByWithRelationInput>(query, SORT, [
          { createdAt: 'desc' },
          { id: 'desc' },
        ]),
        skip: query.skip,
        take: query.limit,
      }),
      this.db.applicationForm.count({ where }),
    ]);
    return { forms: rows.map((row) => present(row, true)), pagination: pagination(query, total) };
  }

  /**
   * Applicants load a form without signing in, so anyone may read one. Only admins get where
   * it is used and where its options come from (that can carry another service's credentials).
   */
  async get(id: string, admin: boolean): Promise<ApplicationFormDto> {
    const form = await this.db.applicationForm.findUnique({ where: { id }, include: detail });
    if (!form) throw notFound();
    return present(form, admin);
  }

  async create(input: CreateApplicationFormDto): Promise<ApplicationFormDto> {
    const form = await this.db.applicationForm.create({
      data: {
        name: input.name,
        description: input.description ?? null,
        isActive: input.isActive ?? true,
        fields: toJson(input.fields),
      },
      include: counts,
    });
    return present(form, true);
  }

  async update(id: string, input: UpdateApplicationFormDto): Promise<ApplicationFormDto> {
    const existing = await this.db.applicationForm.findUnique({
      where: { id },
      select: { isActive: true, fields: true, _count: { select: { applications: true } } },
    });
    if (!existing) throw notFound();
    if (input.fields && existing._count.applications) {
      assertAnsweredFieldsKept(existing.fields, input.fields);
    }

    if (input.isActive === false && existing.isActive) {
      const open = await this.db.cohort.count({
        where: { applicationFormId: id, acceptingApplications: true },
      });
      if (open > 0) {
        throw DomainError.conflict(
          ErrorCode.CONFLICT,
          `${open === 1 ? 'A cohort is' : `${open} cohorts are`} taking applications with this form. Close applications there first.`,
          'isActive',
        );
      }
    }

    const form = await this.db.applicationForm.update({
      where: { id },
      data: {
        name: input.name,
        description: input.description,
        isActive: input.isActive,
        ...(input.fields ? { fields: toJson(input.fields) } : {}),
      },
      include: counts,
    });
    return present(form, true);
  }

  /** Deletes a form that is switched off and that no cohort or application uses. */
  @Transactional()
  async remove(id: string): Promise<void> {
    await this.db.$queryRaw`SELECT 1 FROM "application_forms" WHERE "id" = ${id}::uuid FOR UPDATE`;
    const form = await this.db.applicationForm.findUnique({ where: { id }, include: counts });
    if (!form) throw notFound();
    if (form.isActive) {
      throw stillActive('An active form can’t be deleted. Switch it off first.');
    }
    assertUnused(`“${form.name}”`, [
      [form._count.cohorts, 'cohort', 'cohorts'],
      [form._count.applications, 'application', 'applications'],
    ]);
    // Links sent to people who never applied. With the form gone they lead nowhere.
    await this.db.applicationNonceToken.deleteMany({ where: { formId: id } });
    await this.db.applicationForm.delete({ where: { id } });
  }

  /** The copy starts switched off, so it cannot be attached to an open cohort by accident. */
  async duplicate(id: string): Promise<ApplicationFormDto> {
    const existing = await this.db.applicationForm.findUnique({ where: { id } });
    if (!existing) throw notFound();
    const form = await this.db.applicationForm.create({
      data: {
        name: `Copy of ${existing.name}`.slice(0, 255),
        description: existing.description,
        isActive: false,
        fields: existing.fields as Prisma.InputJsonValue,
      },
      include: counts,
    });
    return present(form, true);
  }
}

/** Stores the fields in the order given, each with its position, and rejects repeated ids. */
function toJson(fields: FormFieldDto[]): Prisma.InputJsonValue {
  const ids = fields.map((field) => field.id);
  if (new Set(ids).size !== ids.length) {
    throw DomainError.validation('fields', 'Two fields share the same id.');
  }
  return fields.map((field, index) => ({
    ...field,
    required: field.required ?? false,
    order: field.order ?? index,
    ...(field.validation ? { validation: { ...field.validation } } : {}),
    ...(field.options ? { options: field.options.map((option) => ({ ...option })) } : {}),
    ...(field.apiConfig ? { apiConfig: { ...field.apiConfig } } : {}),
  })) as unknown as Prisma.InputJsonValue;
}

function present(form: FormRow, admin: boolean): ApplicationFormDto {
  const fields = (Array.isArray(form.fields) ? form.fields : []) as unknown as FormFieldDto[];
  return {
    id: form.id,
    name: form.name,
    description: form.description,
    isActive: form.isActive,
    fields: admin ? fields : fields.map(({ apiConfig: _hidden, ...field }) => field),
    ...(admin
      ? {
          ...(form.cohorts ? { cohorts: form.cohorts } : {}),
          cohortsCount: form._count.cohorts,
          applicationsCount: form._count.applications,
        }
      : {}),
    createdAt: form.createdAt.toISOString(),
    updatedAt: form.updatedAt.toISOString(),
  };
}

/**
 * Answers are read against the form's fields, so once people have applied a field keeps its
 * label, type and options. Fields and options may still be added, and hints reworded.
 */
function assertAnsweredFieldsKept(before: Prisma.JsonValue, after: FormFieldDto[]): void {
  for (const field of before as unknown as FormFieldDto[]) {
    const now = after.find((other) => other.id === field.id);
    const kept =
      now?.label === field.label &&
      now.type === field.type &&
      // The form page fills a built-in field's options itself, from the cohort's tracks.
      (field.isSystem ||
        // A checkbox with options is answered with a list, one without with yes or no.
        (!field.options?.length === !now.options?.length &&
          (field.options ?? []).every((option) =>
            now.options?.some((o) => o.value === option.value && o.label === option.label),
          )));
    if (!kept) {
      throw DomainError.conflict(
        ErrorCode.CONFLICT,
        `People have already answered “${field.label}”, so it can’t be renamed, removed or given a different type or fewer options. Copy the form to change it.`,
        'fields',
      );
    }
  }
}
