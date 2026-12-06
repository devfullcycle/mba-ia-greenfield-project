import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsInt, Min, ValidateIf } from 'class-validator';
import { UploadOperation } from '../videos.constants';

export class SignUploadDto {
  @ApiProperty({ enum: UploadOperation, example: UploadOperation.UPLOAD_PART })
  @IsIn(Object.values(UploadOperation))
  operation: UploadOperation;

  @ApiPropertyOptional({
    example: 1,
    minimum: 1,
    description: 'Required when operation is upload_part',
  })
  @ValidateIf((o: SignUploadDto) => o.operation === UploadOperation.UPLOAD_PART)
  @IsInt()
  @Min(1)
  part_number?: number;
}
