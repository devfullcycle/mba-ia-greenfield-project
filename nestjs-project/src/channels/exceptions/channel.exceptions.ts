import { DomainException } from '../../common/exceptions/domain.exception';

export class ChannelNotFoundException extends DomainException {
  constructor(userId: string) {
    super('CHANNEL_NOT_FOUND', 404, `No channel found for user ${userId}`);
  }
}
