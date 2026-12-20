import type { ValidationResult } from 'joi';
import { envValidationSchema } from './env.validation';

const requiredEnv = {
  DB_USERNAME: 'user',
  DB_PASSWORD: 'pass',
  DB_NAME: 'db',
  JWT_SECRET: 'secret',
  JWT_REFRESH_SECRET: 'refresh-secret',
  S3_ENDPOINT: 'http://minio:9000',
  S3_PUBLIC_ENDPOINT: 'http://localhost:9000',
  S3_REGION: 'us-east-1',
  S3_ACCESS_KEY_ID: 'access-key',
  S3_SECRET_ACCESS_KEY: 'secret-key',
  S3_BUCKET: 'streamtube-videos',
};

const validate = (
  env: Record<string, string | undefined>,
): ValidationResult<Record<string, unknown>> =>
  envValidationSchema.validate(
    { ...requiredEnv, ...env },
    { allowUnknown: true, abortEarly: false },
  );

describe('envValidationSchema — SWAGGER_ENABLED', () => {
  it('should reject SWAGGER_ENABLED with an invalid value', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'invalid' });
    expect(error).toBeDefined();
    expect(error!.message).toContain('SWAGGER_ENABLED');
  });

  it('should accept SWAGGER_ENABLED=true', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'true' });
    expect(error).toBeUndefined();
  });

  it('should accept SWAGGER_ENABLED=false', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'false' });
    expect(error).toBeUndefined();
  });

  it('should apply default false when SWAGGER_ENABLED is not set', () => {
    const result = validate({});
    expect(result.error).toBeUndefined();
    // Narrows to Joi's success branch, whose value is typed (the error branch is `any`).
    if (result.error) throw result.error;
    expect(result.value.SWAGGER_ENABLED).toBe('false');
  });
});

describe('envValidationSchema — PG_BOSS_SCHEMA', () => {
  it('should default PG_BOSS_SCHEMA to pgboss when not set', () => {
    const result = validate({ PG_BOSS_SCHEMA: undefined });
    expect(result.error).toBeUndefined();
    if (result.error) throw result.error;
    expect(result.value.PG_BOSS_SCHEMA).toBe('pgboss');
  });

  it('should accept a custom PG_BOSS_SCHEMA', () => {
    const { error } = validate({ PG_BOSS_SCHEMA: 'pgboss_test' });
    expect(error).toBeUndefined();
  });

  it.each(['PgBoss', 'pg-boss', '1pgboss', 'pgboss;drop'])(
    'should reject PG_BOSS_SCHEMA %s that is not a lowercase identifier',
    (schema) => {
      const { error } = validate({ PG_BOSS_SCHEMA: schema });
      expect(error).toBeDefined();
      expect(error!.message).toContain('PG_BOSS_SCHEMA');
    },
  );
});

describe('envValidationSchema — S3_*', () => {
  const requiredS3Keys = [
    'S3_ENDPOINT',
    'S3_PUBLIC_ENDPOINT',
    'S3_REGION',
    'S3_ACCESS_KEY_ID',
    'S3_SECRET_ACCESS_KEY',
    'S3_BUCKET',
  ];

  it('should accept a complete S3 configuration', () => {
    const { error } = validate({});
    expect(error).toBeUndefined();
  });

  it.each(requiredS3Keys)('should reject a missing %s', (key) => {
    const { error } = validate({ [key]: undefined });
    expect(error).toBeDefined();
    expect(error!.message).toContain(key);
  });

  it.each(['S3_ENDPOINT', 'S3_PUBLIC_ENDPOINT'])(
    'should reject %s that is not an http(s) URL',
    (key) => {
      const { error } = validate({ [key]: 'minio:9000' });
      expect(error).toBeDefined();
      expect(error!.message).toContain(key);
    },
  );

  it('should reject an S3_BUCKET that is not a valid bucket name', () => {
    const { error } = validate({ S3_BUCKET: 'Invalid_Bucket' });
    expect(error).toBeDefined();
    expect(error!.message).toContain('S3_BUCKET');
  });
});
