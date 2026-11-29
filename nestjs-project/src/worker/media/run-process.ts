import { spawn } from 'child_process';
import { MediaProcessingError } from './media.errors';

export interface ProcessOutput {
  exitCode: number | null;
  stdout: Buffer;
  stderr: string;
}

/**
 * Runs a binary with `spawn` (no shell) and collects its output. The process is
 * killed and the call rejects with MEDIA_TIMEOUT when it runs past `timeoutMs`.
 */
export function runProcess(
  command: string,
  args: string[],
  timeoutMs: number,
): Promise<ProcessOutput> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk));
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (exitCode) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(
          new MediaProcessingError(
            'MEDIA_TIMEOUT',
            `${command} did not finish within ${timeoutMs} ms`,
          ),
        );
        return;
      }
      resolve({
        exitCode,
        stdout: Buffer.concat(stdoutChunks),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
      });
    });
  });
}
