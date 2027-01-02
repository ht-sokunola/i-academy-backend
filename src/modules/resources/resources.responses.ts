import { ApiProperty } from '@nestjs/swagger';
import { NamedRefDto } from '../../common/dto/named-ref.dto';
import { ResourceType } from '../../generated/prisma/enums';

export class ResourceAuthorDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ type: String, nullable: true }) firstName!: string | null;
  @ApiProperty({ type: String, nullable: true }) lastName!: string | null;
}

export class ResourceDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() title!: string;
  @ApiProperty({ type: String, nullable: true }) description!: string | null;
  @ApiProperty({ enum: ResourceType, enumName: 'ResourceType' }) type!: ResourceType;
  @ApiProperty({ description: 'For an uploaded file, a link that works for a short time' })
  url!: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The uploaded file’s key; null for a link',
  })
  fileKey!: string | null;
  @ApiProperty({ type: Number, nullable: true, description: 'Bytes' }) size!: number | null;
  @ApiProperty({ type: Number, nullable: true, description: 'Seconds' }) duration!: number | null;
  @ApiProperty({ type: String, nullable: true }) mimeType!: string | null;
  @ApiProperty({ type: String, nullable: true }) thumbnail!: string | null;
  @ApiProperty({ type: 'object', additionalProperties: true, nullable: true }) metadata!: Record<
    string,
    unknown
  > | null;
  @ApiProperty({ type: NamedRefDto }) track!: NamedRefDto;
  @ApiProperty({ type: ResourceAuthorDto }) createdBy!: ResourceAuthorDto;
  @ApiProperty() isPublished!: boolean;
  @ApiProperty() position!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}
