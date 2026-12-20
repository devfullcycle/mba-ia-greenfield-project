import { ProcessRunner } from './process-runner';

// Runs the current Node binary as a child process: no database or network.
const NODE = process.execPath;

describe('ProcessRunner', () => {
  const runner = new ProcessRunner();

  it('should collect stdout as bytes and the exit code', async () => {
    const result = await runner.run(
      NODE,
      ['-e', 'process.stdout.write(Buffer.from([0xff, 0xd8, 0xff]))'],
      { timeoutMs: 10000 },
    );

    expect(result.exitCode).toBe(0);
    expect(result.killed).toBe(false);
    expect(result.stdout).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
  });

  it('should report a non-zero exit code with stderr', async () => {
    const result = await runner.run(
      NODE,
      ['-e', 'console.error("bad input"); process.exit(3)'],
      { timeoutMs: 10000 },
    );

    expect(result.exitCode).toBe(3);
    expect(result.stderr).toContain('bad input');
  });

  it('should kill the process when the timeout elapses', async () => {
    const result = await runner.run(
      NODE,
      ['-e', 'setTimeout(() => {}, 60000)'],
      {
        timeoutMs: 200,
      },
    );

    expect(result.killed).toBe(true);
  });

  it('should kill the process when the signal aborts', async () => {
    const controller = new AbortController();
    const pending = runner.run(NODE, ['-e', 'setTimeout(() => {}, 60000)'], {
      timeoutMs: 60000,
      signal: controller.signal,
    });

    controller.abort();

    expect((await pending).killed).toBe(true);
  });

  it('should reject when the binary does not exist', async () => {
    await expect(
      runner.run('streamtube-missing-binary', [], { timeoutMs: 1000 }),
    ).rejects.toThrow();
  });
});
