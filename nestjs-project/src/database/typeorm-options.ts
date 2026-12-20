import type { ConfigType } from '@nestjs/config';
import type { TypeOrmModuleOptions } from '@nestjs/typeorm';
import databaseConfig from '../config/database.config';

/**
 * TypeORM connection options shared by the API and the video worker, so both
 * processes connect the same way. Entities come from each process's
 * `TypeOrmModule.forFeature` registrations; the schema is owned by migrations.
 */
export function typeOrmOptionsFromConfig(
  db: ConfigType<typeof databaseConfig>,
): TypeOrmModuleOptions {
  return {
    type: 'postgres',
    host: db.host,
    port: db.port,
    username: db.username,
    password: db.password,
    database: db.name,
    autoLoadEntities: true,
    synchronize: false,
  };
}
