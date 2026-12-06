import { ApiProperty } from '@nestjs/swagger';

export class VideoUrlResponseDto {
  @ApiProperty({
    description: 'Presigned GET URL served directly by the object storage',
    example:
      'http://localhost:9000/streamtube-videos/videos/0b1c/source?X-Amz-Signature=abc',
  })
  url: string;

  @ApiProperty({
    description: 'Instant at which the URL stops working (ISO-8601)',
    example: '2026-12-06T19:56:25.000Z',
  })
  expires_at: string;
}
