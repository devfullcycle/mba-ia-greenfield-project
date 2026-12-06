import { ApiProperty } from '@nestjs/swagger';

export class UploadSignatureResponseDto {
  @ApiProperty({ example: 'http://localhost:9000/streamtube-videos/...' })
  url: string;

  @ApiProperty({ enum: ['PUT', 'GET', 'POST', 'DELETE'], example: 'PUT' })
  method: 'PUT' | 'GET' | 'POST' | 'DELETE';

  @ApiProperty({ example: '2026-12-06T20:00:00.000Z' })
  expires_at: string;
}
