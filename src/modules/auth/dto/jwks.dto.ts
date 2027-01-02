import { ApiProperty } from '@nestjs/swagger';

/** A public key. */
export class JwkDto {
  @ApiProperty() kty!: string;
  @ApiProperty() crv!: string;
  @ApiProperty() x!: string;
  @ApiProperty() y!: string;
  @ApiProperty() kid!: string;
  @ApiProperty() alg!: string;
  @ApiProperty() use!: string;
}

export class JwksDto {
  @ApiProperty({ type: [JwkDto] }) keys!: JwkDto[];
}
