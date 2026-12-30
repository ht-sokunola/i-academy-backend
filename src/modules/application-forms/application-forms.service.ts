import { Injectable } from '@nestjs/common';
import { pagination } from '../../common/dto/pagination.dto';
import { DomainError } from '../../common/errors/domain.error';
import { ErrorCode } from '../../common/errors/error-codes';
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
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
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
      select: { isActive: true },
    });
    if (!existing) throw notFound();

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
