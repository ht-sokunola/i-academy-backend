import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { OptionalUser } from '../../common/decorators/optional-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { ADMIN_ROLES, Roles } from '../../common/decorators/roles.decorator';
import { paged } from '../../common/interceptors/response-envelope.interceptor';
import { ParseId } from '../../common/pipes/parse-id.pipe';
import { ApiNullResponse, ApiPagedResponse } from '../../common/openapi/responses';
import type { AuthenticatedUser } from '../../common/types/authenticated-user';
import {
  AddTutorsDto,
  ReplaceTutorsDto,
  CreateTrackDto,
  ListTracksQueryDto,
  TrackDto,
  UpdateTrackDto,
} from './tracks.dto';
import { TracksService } from './tracks.service';

@ApiTags('tracks')
@ApiBearerAuth()
@Roles(...ADMIN_ROLES)
@Controller('tracks')
export class TracksController {
  constructor(private readonly tracks: TracksService) {}

  @Public()
  @Get()
  @ApiOperation({
    summary: 'List tracks. Without a sign-in: active tracks only, and no tutor names.',
  })
  @ApiPagedResponse(TrackDto)
  async list(@Query() query: ListTracksQueryDto, @OptionalUser() user: AuthenticatedUser | null) {
    const result = await this.tracks.list(query, user !== null);
    return paged(result.tracks, result.pagination);
  }

  @Post()
  @ApiOperation({ summary: 'Create a track' })
  @ApiCreatedResponse({ type: TrackDto })
  create(@Body() dto: CreateTrackDto): Promise<TrackDto> {
    return this.tracks.create(dto);
  }

  @Public()
  @Get(':id')
  @ApiOperation({ summary: 'One track' })
  @ApiOkResponse({ type: TrackDto })
  get(
    @Param('id', ParseId) id: string,
    @OptionalUser() user: AuthenticatedUser | null,
  ): Promise<TrackDto> {
    return this.tracks.get(id, user !== null);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Change a track' })
  @ApiOkResponse({ type: TrackDto })
  update(@Param('id', ParseId) id: string, @Body() dto: UpdateTrackDto): Promise<TrackDto> {
    return this.tracks.update(id, dto);
  }

  @Post(':id/tutors')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Add tutors to a track' })
  @ApiOkResponse({ type: TrackDto })
  addTutors(@Param('id', ParseId) id: string, @Body() dto: AddTutorsDto): Promise<TrackDto> {
    return this.tracks.addTutors(id, dto);
  }

  @Put(':id/tutors')
  @ApiOperation({ summary: 'Set who teaches a track: anyone left out is taken off it' })
  @ApiOkResponse({ type: TrackDto })
  replaceTutors(
    @Param('id', ParseId) id: string,
    @Body() dto: ReplaceTutorsDto,
  ): Promise<TrackDto> {
    return this.tracks.replaceTutors(id, dto);
  }

  @Delete(':id/permanent')
  @ApiOperation({
    summary: 'Delete a track for good. Refused (409) while it is active or anything uses it.',
  })
  @ApiNullResponse('Deleted')
  async remove(@Param('id', ParseId) id: string): Promise<null> {
    await this.tracks.remove(id);
    return null;
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Archive a track that no active cohort or enrolled student uses' })
  @ApiOkResponse({ type: TrackDto })
  archive(@Param('id', ParseId) id: string): Promise<TrackDto> {
    return this.tracks.archive(id);
  }
}
