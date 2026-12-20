import { registerAs } from '@nestjs/config';
import { PG_BOSS_DEFAULT_SCHEMA } from '../queue/queue.constants';

// PG_BOSS_SCHEMA is validated (and defaulted) by envValidationSchema; the
// fallback only covers contexts that skip validation.
export default registerAs('queue', () => ({
  schema: process.env.PG_BOSS_SCHEMA || PG_BOSS_DEFAULT_SCHEMA,
}));
