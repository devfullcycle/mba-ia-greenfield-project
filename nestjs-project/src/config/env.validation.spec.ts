import { envValidationSchema } from './env.validation';

const storageEnv = {
  STORAGE_ENDPOINT: 'http://minio:9000',
  STORAGE_PUBLIC_ENDPOINT: 'http://localhost:9000',
  STORAGE_ACCESS_KEY: 'key',
  STORAGE_SECRET_KEY: 'secret',
  STORAGE_BUCKET: 'bucket',
};

interface EnvValidationResult {
  value: Record<string, unknown>;
  error?: Error;
}

const validate = (
  env: Record<string, string | undefined>,
): EnvValidationResult =>
  envValidationSchema.validate(
    {
      DB_USERNAME: 'user',
      DB_PASSWORD: 'pass',
      DB_NAME: 'db',
      JWT_SECRET: 's',
      JWT_REFRESH_SECRET: 'r',
      REDIS_HOST: 'redis',
      ...env,
    },
    { allowUnknown: true, abortEarly: false },
  );

const withoutKey = (key: string): Record<string, string> =>
  Object.fromEntries(
    Object.entries(storageEnv).filter(([name]) => name !== key),
  );

describe('envValidationSchema — queue variables', () => {
  it('should reject when REDIS_HOST is missing', () => {
    const { error } = validate({ REDIS_HOST: undefined });
    expect(error).toBeDefined();
    expect(error!.message).toContain('REDIS_HOST');
    expect(error!.message).toContain('is required');
  });

  it('should default REDIS_PORT to 6379 when not set', () => {
    const { value, error } = validate(storageEnv);
    expect(error).toBeUndefined();
    expect(value.REDIS_PORT).toBe(6379);
  });

  it('should default the cleanup interval to 1 hour and the minimum age to 24 hours', () => {
    const { value, error } = validate(storageEnv);
    expect(error).toBeUndefined();
    expect(value.CLEANUP_INTERVAL_MS).toBe(60 * 60 * 1000);
    expect(value.CLEANUP_MIN_AGE_MS).toBe(24 * 60 * 60 * 1000);
  });

  it('should reject a cleanup minimum age below one second', () => {
    const { error } = validate({ ...storageEnv, CLEANUP_MIN_AGE_MS: '10' });
    expect(error).toBeDefined();
    expect(error!.message).toContain('CLEANUP_MIN_AGE_MS');
  });
});

describe('envValidationSchema — storage variables', () => {
  it('should accept a complete set of storage variables', () => {
    const { error } = validate(storageEnv);
    expect(error).toBeUndefined();
  });

  it.each([
    'STORAGE_ENDPOINT',
    'STORAGE_PUBLIC_ENDPOINT',
    'STORAGE_ACCESS_KEY',
    'STORAGE_SECRET_KEY',
    'STORAGE_BUCKET',
  ])('should reject when %s is missing with a Joi required error', (key) => {
    const { error } = validate(withoutKey(key));
    expect(error).toBeDefined();
    expect(error!.message).toContain(key);
    expect(error!.message).toContain('is required');
  });

  it('should reject STORAGE_ENDPOINT that is not a URI', () => {
    const { error } = validate({ ...storageEnv, STORAGE_ENDPOINT: 'minio' });
    expect(error).toBeDefined();
    expect(error!.message).toContain('STORAGE_ENDPOINT');
  });

  it('should reject STORAGE_PUBLIC_ENDPOINT that is not a URI', () => {
    const { error } = validate({
      ...storageEnv,
      STORAGE_PUBLIC_ENDPOINT: 'localhost',
    });
    expect(error).toBeDefined();
    expect(error!.message).toContain('STORAGE_PUBLIC_ENDPOINT');
  });

  it('should default STORAGE_REGION to us-east-1 when not set', () => {
    const { value, error } = validate(storageEnv);
    expect(error).toBeUndefined();
    expect(value.STORAGE_REGION).toBe('us-east-1');
  });
});
