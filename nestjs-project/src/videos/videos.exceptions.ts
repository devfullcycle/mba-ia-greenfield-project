import { DomainException } from '../common/exceptions/domain.exception';

export class FileTooLargeException extends DomainException {
  constructor() {
    super('FILE_TOO_LARGE', 413, 'File exceeds the maximum allowed size');
  }
}

export class UnsupportedFormatException extends DomainException {
  constructor() {
    super(
      'UNSUPPORTED_FORMAT',
      415,
      'Unsupported video format; accepted: video/mp4 (.mp4), video/webm (.webm)',
    );
  }
}

export class VideoNotFoundException extends DomainException {
  constructor() {
    super('VIDEO_NOT_FOUND', 404, 'Video not found');
  }
}

export class VideoNotUploadingException extends DomainException {
  constructor() {
    super('VIDEO_NOT_UPLOADING', 409, 'Video is not accepting uploads');
  }
}

export class UploadIncompleteException extends DomainException {
  constructor() {
    super('UPLOAD_INCOMPLETE', 409, 'Not every part has been uploaded');
  }
}

export class VideoNotReadyException extends DomainException {
  constructor() {
    super('VIDEO_NOT_READY', 409, 'Video is not ready');
  }
}

/**
 * A requested part number is outside 1..part_count. The range depends on the
 * stored video, so it is checked in the service but answered with the same
 * VALIDATION_ERROR envelope as request validation.
 */
export class PartNumberOutOfRangeException extends DomainException {
  constructor(partCount: number) {
    super(
      'VALIDATION_ERROR',
      400,
      `part_numbers must be between 1 and ${partCount}`,
    );
  }
}
