import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig, StorageConfig } from '../../config';
import { DiskObjectStorage } from './disk-object-storage';
import { MemoryObjectStorage } from './memory-object-storage';
import { ObjectStorage } from './object-storage';
import { S3ObjectStorage } from './s3-object-storage';

@Global()
@Module({
  providers: [
    {
      provide: ObjectStorage,
      inject: [ConfigService],
      useFactory: (config: ConfigService): ObjectStorage => {
        const storage = config.getOrThrow<StorageConfig>('storage');
        if (storage.driver === 'memory') return new MemoryObjectStorage();
        if (storage.driver === 'disk') {
          const { port } = config.getOrThrow<AppConfig>('app');
          return new DiskObjectStorage(storage.directory, `http://localhost:${port}`);
        }
        return new S3ObjectStorage(storage);
      },
    },
  ],
  exports: [ObjectStorage],
})
export class StorageModule {}
