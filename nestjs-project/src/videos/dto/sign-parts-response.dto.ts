import { ApiProperty } from '@nestjs/swagger';

export class SignedPartDto {
  @ApiProperty({ example: 1 })
  part_number: number;

  @ApiProperty({
    description: 'Presigned UploadPart URL; PUT the part bytes to it',
    example:
      'http://localhost:9000/streamtube-videos/videos/0b9c.../original?partNumber=1&uploadId=...&X-Amz-Signature=...',
  })
  url: string;

  @ApiProperty({
    description: 'When the URL stops working (1 hour after signing)',
    example: '2026-12-11T15:00:00.000Z',
    format: 'date-time',
  })
  expires_at: string;
}

export class SignPartsResponseDto {
  @ApiProperty({ type: [SignedPartDto] })
  parts: SignedPartDto[];
}
