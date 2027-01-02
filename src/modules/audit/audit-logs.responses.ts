import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class AuditLogDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) userId!: string | null;
  @ApiProperty({ type: String, nullable: true }) userEmail!: string | null;
  @ApiProperty({ type: String, nullable: true }) userRole!: string | null;
  @ApiProperty() method!: string;
  @ApiProperty() path!: string;
  @ApiProperty({ type: Number, nullable: true }) statusCode!: number | null;
  @ApiProperty({ type: Number, nullable: true, description: 'Milliseconds' }) duration!:
    number | null;
  @ApiPropertyOptional({ type: String, nullable: true, description: 'For the super admin' })
  ipAddress?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, description: 'For the super admin' })
  userAgent?: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: Date;
}

export class AuditLogCountsDto {
  @ApiProperty() total!: number;
  @ApiProperty() success!: number;
  @ApiProperty() clientErrors!: number;
  @ApiProperty() serverErrors!: number;
}

export class AuditLogListExtrasDto {
  @ApiProperty({ type: AuditLogCountsDto }) counts!: AuditLogCountsDto;
}

export class AuditLogExportDto {
  @ApiProperty({ type: [AuditLogDto] }) logs!: AuditLogDto[];
  @ApiProperty({ description: 'How many entries match, whatever the limit' }) total!: number;
  @ApiProperty({ description: 'The most rows one export returns' }) limit!: number;
  @ApiProperty() truncated!: boolean;
}
