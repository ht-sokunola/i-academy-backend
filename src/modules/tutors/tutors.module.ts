import { Module } from '@nestjs/common';
import { UsersModule } from '../users/users.module';
import { TutorsController } from './tutors.controller';
import { TutorsService } from './tutors.service';

@Module({
  imports: [UsersModule],
  controllers: [TutorsController],
  providers: [TutorsService],
})
export class TutorsModule {}
