import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { allConfigs } from './configuration';
import { envValidationSchema } from './env.validation';

@Global()
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      load: allConfigs,
      validationSchema: envValidationSchema,
      validationOptions: { abortEarly: false, allowUnknown: true },
      // Tests set every variable programmatically (test/setup-env.ts) and never read .env files.
      ignoreEnvFile: process.env.NODE_ENV === 'test',
      envFilePath: ['.env'],
    }),
  ],
})
export class AppConfigModule {}
