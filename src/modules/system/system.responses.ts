import { ApiProperty } from '@nestjs/swagger';

export class RunningAppDto {
  @ApiProperty({ type: String, nullable: true }) version!: string | null;
  @ApiProperty() environment!: string;
  @ApiProperty() uptimeSeconds!: number;
  @ApiProperty({ format: 'date-time' }) startedAt!: string;
  @ApiProperty() nodeVersion!: string;
}

export class DependencyStateDto {
  @ApiProperty() reachable!: boolean;
  @ApiProperty({ type: Number, nullable: true }) latencyMs!: number | null;
}

/** Null where it could not be read. */
export class MigrationStateDto {
  @ApiProperty({ type: Number, nullable: true }) applied!: number | null;
  @ApiProperty() failed!: number;
  @ApiProperty({ type: Number, nullable: true }) pending!: number | null;
}

export class WorkerStateDto {
  @ApiProperty({ type: Boolean, nullable: true }) connected!: boolean | null;
}

/** The figures are null when it could not be reached. */
export class QueueStateDto {
  @ApiProperty() name!: string;
  @ApiProperty() reachable!: boolean;
  @ApiProperty({ type: Number, nullable: true }) waiting!: number | null;
  @ApiProperty({ type: Number, nullable: true }) active!: number | null;
  @ApiProperty({ type: Number, nullable: true }) failed!: number | null;
  @ApiProperty({ type: Number, nullable: true }) delayed!: number | null;
  @ApiProperty({ type: Number, nullable: true }) oldestWaitingAgeSeconds!: number | null;
  @ApiProperty({ type: Number, nullable: true }) workers!: number | null;
}

export class EmailTransportDto {
  @ApiProperty() transport!: string;
}

export class StorageDriverDto {
  @ApiProperty() driver!: string;
}

export class AiStateDto {
  @ApiProperty({ type: String, nullable: true }) provider!: string | null;
  @ApiProperty() configured!: boolean;
}

export class MeetingStateDto {
  @ApiProperty({ type: String, nullable: true }) provider!: string | null;
}

/** Names and counts only. */
export class SystemHealthDto {
  @ApiProperty({ enum: ['ok', 'degraded', 'down'] }) status!: 'ok' | 'degraded' | 'down';
  @ApiProperty({ format: 'date-time' }) checkedAt!: string;
  @ApiProperty({ type: RunningAppDto }) app!: RunningAppDto;
  @ApiProperty({ type: DependencyStateDto }) database!: DependencyStateDto;
  @ApiProperty({ type: DependencyStateDto }) redis!: DependencyStateDto;
  @ApiProperty({ type: MigrationStateDto }) migrations!: MigrationStateDto;
  @ApiProperty({ type: WorkerStateDto }) worker!: WorkerStateDto;
  @ApiProperty() failedJobs!: number;
  @ApiProperty({ type: [QueueStateDto] }) queues!: QueueStateDto[];
  @ApiProperty({ type: EmailTransportDto }) email!: EmailTransportDto;
  @ApiProperty({ type: StorageDriverDto }) storage!: StorageDriverDto;
  @ApiProperty({ type: AiStateDto }) ai!: AiStateDto;
  @ApiProperty({ type: MeetingStateDto }) meetings!: MeetingStateDto;
}
