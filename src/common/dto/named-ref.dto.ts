import { ApiProperty } from '@nestjs/swagger';

/** A record another one points at, by name. */
export class NamedRefDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
}
