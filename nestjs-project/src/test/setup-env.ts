// Jest setup file, loaded after `dotenv/config`.
//
// Tests run inside the `nestjs-api` container, where the client-facing storage
// endpoint (`S3_PUBLIC_ENDPOINT`, e.g. http://localhost:9000) points at the
// container itself. Signing client URLs for the internal endpoint keeps them
// reachable from the test process.
if (process.env.S3_ENDPOINT) {
  process.env.S3_PUBLIC_ENDPOINT = process.env.S3_ENDPOINT;
}

// The running `video-worker` polls the default pg-boss schema of the same
// database. Tests enqueue into their own schema so the worker never consumes
// (and processes) jobs created by a test.
process.env.PG_BOSS_SCHEMA = 'pgboss_test';
