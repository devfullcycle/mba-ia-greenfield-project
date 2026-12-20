import { ApiProperty } from '@nestjs/swagger';

export class SignedUrlResponseDto {
  @ApiProperty({ description: 'Presigned GET URL on the storage' })
  url: string;

  @ApiProperty({
    description: 'When the URL stops working',
    format: 'date-time',
    example: '2026-12-11T17:00:00.000Z',
  })
  expires_at: string;
}
