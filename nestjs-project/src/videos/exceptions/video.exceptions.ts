import { DomainException } from '../../common/exceptions/domain.exception';

export class VideoUploadSizeExceededException extends DomainException {
  constructor(maxSizeBytes: number) {
    super(
      'UPLOAD_SIZE_EXCEEDED',
      400,
      `Declared upload size exceeds the maximum of ${maxSizeBytes} bytes`,
    );
  }
}

export class UploadSizeMismatchException extends DomainException {
  constructor(declaredBytes: number, storedBytes: number | null) {
    super(
      'UPLOAD_SIZE_MISMATCH',
      422,
      `Uploaded object size (${storedBytes ?? 'missing'}) does not match the declared size (${declaredBytes})`,
    );
  }
}

export class VideoNotFoundException extends DomainException {
  constructor(publicId: string) {
    super('VIDEO_NOT_FOUND', 404, `Video ${publicId} was not found`);
  }
}

export class InvalidVideoStateException extends DomainException {
  constructor(currentStatus: string) {
    super(
      'INVALID_VIDEO_STATE',
      409,
      `Operation is not allowed while the video is "${currentStatus}"`,
    );
  }
}

export class InvalidPartNumberException extends DomainException {
  constructor(partNumber: number, partCount: number) {
    super(
      'INVALID_PART_NUMBER',
      400,
      `Part number ${partNumber} is outside the range 1..${partCount}`,
    );
  }
}

export class VideoNotReadyException extends DomainException {
  constructor(currentStatus: string) {
    super(
      'VIDEO_NOT_READY',
      409,
      `The video is not ready for playback; it is "${currentStatus}"`,
    );
  }
}
