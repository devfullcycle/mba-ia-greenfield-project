import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import appConfig from '../config/app.config';
import storageConfig from '../config/storage.config';
import videoConfig from '../config/video.config';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { testStorageConfig } from '../test/storage-test.helpers';
import {
  createUserWithChannel,
  insertVideo,
  testAppConfig,
  testVideoConfig,
} from '../test/video-test.helpers';
import { User } from '../users/entities/user.entity';
import { Video } from './entities/video.entity';
import { VideoStatus } from './video-status.enum';
import { VideosService } from './videos.service';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('VideosService (integration — Postgres, MinIO)', () => {
  let moduleRef: TestingModule;
  let service: VideosService;
  let storage: StorageService;
  let dataSource: DataSource;
  const keys: string[] = [];

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        TypeOrmModule.forRoot({
          ...createTestDataSource(ALL_ENTITIES).options,
          synchronize: false,
        }),
        TypeOrmModule.forFeature([Video]),
      ],
      providers: [
        VideosService,
        StorageService,
        { provide: storageConfig.KEY, useValue: testStorageConfig() },
        { provide: videoConfig.KEY, useValue: testVideoConfig },
        { provide: appConfig.KEY, useValue: testAppConfig },
      ],
    }).compile();
    await moduleRef.init();
    service = moduleRef.get(VideosService);
    storage = moduleRef.get(StorageService);
    dataSource = moduleRef.get(DataSource);
  });

  afterAll(async () => {
    await Promise.all(keys.map((k) => storage.deleteObject(k)));
    await moduleRef.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  async function readyVideoWithObject(fileName: string) {
    const { user, channel } = await createUserWithChannel(dataSource);
    const video = await insertVideo(dataSource, channel, {
      status: VideoStatus.READY,
      original_filename: fileName,
      size_bytes: 2048,
    });
    keys.push(video.storage_key);
    await storage.putObject(
      video.storage_key,
      Buffer.alloc(2048, 9),
      'video/mp4',
    );
    return { user, video };
  }

  it('loads the channel of a ready video found by slug', async () => {
    const { video } = await readyVideoWithObject('clip.mp4');

    const result = await service.findForViewer(video.slug);

    expect(result.id).toBe(video.id);
    expect(result.channel.id).toBe(video.channel_id);
  });

  it('returns a stream URL that serves byte ranges (206)', async () => {
    const { video } = await readyVideoWithObject('clip.mp4');

    const url = await service.getMediaUrl(video.slug, 'stream');
    const response = await fetch(url, { headers: { Range: 'bytes=100-199' } });

    expect(response.status).toBe(206);
    expect(response.headers.get('content-range')).toBe('bytes 100-199/2048');
  });

  it('returns a download URL served as an attachment', async () => {
    const { video } = await readyVideoWithObject('minha viagem.mp4');

    const url = await service.getMediaUrl(video.slug, 'download');
    const response = await fetch(url);

    expect(
      new URL(url).searchParams.get('response-content-disposition'),
    ).toContain('attachment');
    expect(response.headers.get('content-disposition')).toContain(
      'filename="minha viagem.mp4"',
    );
  });
});
