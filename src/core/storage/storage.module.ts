import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { StorageConfig } from '../../config';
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
        return storage.driver === 'memory'
          ? new MemoryObjectStorage()
          : new S3ObjectStorage(storage);
      },
    },
  ],
  exports: [ObjectStorage],
})
export class StorageModule {}
