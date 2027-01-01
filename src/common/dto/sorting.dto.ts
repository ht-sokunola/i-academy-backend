import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import { PageQueryDto } from './pagination.dto';

export type SortOrder = 'asc' | 'desc';

/** `?page=&limit=` plus `?sort=&order=` on the named fields. A list's query DTO extends this. */
export function SortedPageQuery<const T extends readonly string[]>(fields: T) {
  class SortedPageQueryDto extends PageQueryDto {
    @ApiPropertyOptional({ enum: fields, description: 'Newest first when left out' })
    @IsOptional()
    @IsIn(fields)
    sort?: T[number];

    @ApiPropertyOptional({ enum: ['asc', 'desc'], default: 'asc' })
    @IsOptional()
    @IsIn(['asc', 'desc'])
    order: SortOrder = 'asc';
  }
  return SortedPageQueryDto;
}

/**
 * The order the caller asked for, then the list's own. Its last entry must be unique, so that
 * pages never repeat or skip a row.
 */
export function sortedBy<K extends string, O>(
  query: { sort?: K; order: SortOrder },
  columns: Record<K, (order: SortOrder) => O>,
  then: O[],
): O[] {
  // The DTO already limits `sort` to the named fields; this holds even if one forgets to.
  if (!query.sort || !Object.hasOwn(columns, query.sort)) return then;
  const column = columns[query.sort];
  return typeof column === 'function' ? [column(query.order), ...then] : then;
}

/** For a column that can be empty: rows without a value come last in either direction. */
export const emptyLast = (sort: SortOrder) => ({ sort, nulls: 'last' as const });
