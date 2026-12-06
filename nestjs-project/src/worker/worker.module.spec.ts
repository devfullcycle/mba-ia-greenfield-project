import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Channel } from '../channels/entities/channel.entity';
import { StorageService } from '../storage/storage.service';
import { Video } from '../videos/entities/video.entity';
import { WorkerModule } from './worker.module';

describe('WorkerModule', () => {
  it('should compile with config, TypeORM, Video repository and storage', async () => {
    const module = await Test.createTestingModule({
      imports: [WorkerModule],
    })
      .overrideProvider(StorageService)
      .useValue({})
      .compile();

    expect(module.get(getRepositoryToken(Video))).toBeDefined();
    expect(module.get(getRepositoryToken(Channel))).toBeDefined();
    expect(module.get(StorageService)).toBeDefined();
    await module.close();
  }, 30000);
});
