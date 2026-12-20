import { spawn } from 'child_process';
import { Injectable } from '@nestjs/common';
import { PROCESS_STDERR_LIMIT_BYTES } from '../worker.constants';

export interface ProcessResult {
  exitCode: number | null;
  stdout: Buffer;
  /** Tail of stderr, at most PROCESS_STDERR_LIMIT_BYTES. */
  stderr: string;
  /** True when the process was killed by the timeout or the abort signal. */
  killed: boolean;
}

export interface RunProcessOptions {
  timeoutMs: number;
  signal?: AbortSignal;
}

/**
 * Runs a binary without a shell (arguments are passed as-is, so URLs are never
 * interpreted) and collects its output. The process is killed with SIGKILL on
 * timeout or when `signal` aborts (job expired or worker shutting down).
 */
@Injectable()
export class ProcessRunner {
  async run(
    command: string,
    args: string[],
    options: RunProcessOptions,
  ): Promise<ProcessResult> {
    return new Promise((resolve, reject) => {
      const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      const stdout: Buffer[] = [];
      let stderr = '';
      let killed = false;

      const kill = () => {
        killed = true;
        child.kill('SIGKILL');
      };
      const timer = setTimeout(kill, options.timeoutMs);
      options.signal?.addEventListener('abort', kill, { once: true });

      child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
      child.stderr.on('data', (chunk: Buffer) => {
        stderr = (stderr + chunk.toString('utf8')).slice(
          -PROCESS_STDERR_LIMIT_BYTES,
        );
      });

      const cleanup = () => {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', kill);
      };
      child.on('error', (error) => {
        cleanup();
        reject(error);
      });
      child.on('close', (exitCode) => {
        cleanup();
        resolve({ exitCode, stdout: Buffer.concat(stdout), stderr, killed });
      });
    });
  }
}
