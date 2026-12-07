import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { ChannelsService } from '../channels/channels.service';
import { Channel } from '../channels/entities/channel.entity';
import { VideoNotFoundException } from '../common/exceptions/domain.exception';
import storageConfig from '../config/storage.config';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { Video } from './entities/video.entity';
import { VideosService } from './videos.service';
import { fake } from '../test/fake';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('VideosService (integration)', () => {
  let dataSource: DataSource;
  let moduleRef: TestingModule;
  let service: VideosService;
  let channelsService: ChannelsService;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        StorageModule,
      ],
    }).compile();
    await moduleRef.init();
    service = new VideosService(
      dataSource.getRepository(Video),
      dataSource.getRepository(Channel),
      moduleRef.get(StorageService),
      storageConfig(),
      fake(),
      dataSource,
    );
    channelsService = new ChannelsService(dataSource);
  });

  afterAll(async () => {
    await moduleRef.close();
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  let counter = 0;
  async function createUserWithChannel(): Promise<User> {
    const user = await dataSource.getRepository(User).save(
      dataSource.getRepository(User).create({
        email: `videos_svc_${++counter}@example.com`,
        password: 'hashed',
      }),
    );
    await channelsService.createChannel(user.id, user.email);
    return user;
  }

  const dto = {
    filename: 'aula.mp4',
    content_type: 'video/mp4',
    size_bytes: 1073741824,
  };

  it('persists the draft with initial statuses and the multipart upload id', async () => {
    const user = await createUserWithChannel();

    const result = await service.createDraft(user.id, dto);

    const video = await dataSource
      .getRepository(Video)
      .findOneByOrFail({ public_id: result.public_id });
    expect(video.processing_status).toBe('pending_upload');
    expect(video.publication_status).toBe('draft');
    expect(video.upload_id).toEqual(expect.any(String));
    expect(video.title).toBe('aula');
    expect(video.size_bytes).toBe('1073741824');
    expect(result.total_parts).toBe(16);
  });

  it('findOwnedByPublicId returns the video only to its owner', async () => {
    const owner = await createUserWithChannel();
    const other = await createUserWithChannel();
    const { public_id } = await service.createDraft(owner.id, dto);

    const found = await service.findOwnedByPublicId(public_id, owner.id);

    expect(found.public_id).toBe(public_id);
    await expect(
      service.findOwnedByPublicId(public_id, other.id),
    ).rejects.toBeInstanceOf(VideoNotFoundException);
    await expect(
      service.findOwnedByPublicId('doesnotexst', owner.id),
    ).rejects.toBeInstanceOf(VideoNotFoundException);
  });
});
