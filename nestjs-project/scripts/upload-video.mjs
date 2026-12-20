#!/usr/bin/env node
/**
 * Reference upload client for StreamTube (Phase 03). Stands in for the browser
 * client: runs the full multipart flow against the API and sends the bytes
 * straight to the object storage through presigned URLs (TD-04, TD-05).
 *
 * Runs on the HOST, not in a container: like a browser, it must reach the
 * public storage endpoint the URLs are signed for (http://localhost:9000).
 * No dependencies; Node 20+.
 *
 *   node scripts/upload-video.mjs --token <access_token> --file <video.mp4>
 *
 * Options:
 *   --file <path>          video to upload (.mp4 or .webm)            required
 *   --token <jwt>          access token (or env STREAMTUBE_TOKEN)      required
 *   --api <url>            API base URL           (default http://localhost:3000)
 *   --concurrency <n>      parts uploaded in parallel                  (default 4)
 *   --interrupt-part <n>   demo: abort the first attempt of part n mid-transfer
 *                          to show that only that part is sent again
 */
import { open, stat } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { parseArgs } from 'node:util';
import { chunk, planParts } from './lib/part-plan.mjs';

const CONTENT_TYPES = { '.mp4': 'video/mp4', '.webm': 'video/webm' };
/** Server limit per POST /videos/:public_id/upload/parts (TD-12). */
const MAX_PARTS_PER_SIGN_REQUEST = 100;
const MAX_ATTEMPTS_PER_PART = 5;
const POLL_INTERVAL_MS = 2000;
const POLL_TIMEOUT_MS = 15 * 60 * 1000;

const { values: args } = parseArgs({
  options: {
    file: { type: 'string' },
    token: { type: 'string' },
    api: { type: 'string', default: 'http://localhost:3000' },
    concurrency: { type: 'string', default: '4' },
    'interrupt-part': { type: 'string' },
  },
});

const token = args.token ?? process.env.STREAMTUBE_TOKEN;
if (!args.file || !token) {
  console.error(
    'Usage: node scripts/upload-video.mjs --token <access_token> --file <video>',
  );
  process.exit(2);
}
const contentType = CONTENT_TYPES[extname(args.file).toLowerCase()];
if (!contentType) {
  console.error(`Unsupported extension: ${extname(args.file)} (use .mp4 or .webm)`);
  process.exit(2);
}
const concurrency = Number(args.concurrency);
const interruptPart = args['interrupt-part'] ? Number(args['interrupt-part']) : null;
const api = args.api.replace(/\/$/, '');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const mib = (bytes) => (bytes / 1024 / 1024).toFixed(1);

/** Calls the API with the bearer token; exits with the error body on failure. */
async function callApi(method, path, body) {
  const response = await fetch(`${api}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body && { 'Content-Type': 'application/json' }),
    },
    body: body && JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`${method} ${path} -> ${response.status} ${text}`);
  }
  return text ? JSON.parse(text) : null;
}

async function signParts(publicId, partNumbers) {
  const { parts } = await callApi('POST', `/videos/${publicId}/upload/parts`, {
    part_numbers: partNumbers,
  });
  return new Map(parts.map((p) => [p.part_number, p.url]));
}

/**
 * Sends one part, retrying only that part on a network error, a 5xx or an
 * expired URL (403, re-signed). Returns the number of attempts used.
 */
async function uploadPart(file, publicId, part, urls) {
  const buffer = Buffer.alloc(part.size);
  await file.read(buffer, 0, part.size, part.offset);

  for (let attempt = 1; ; attempt++) {
    const controller = new AbortController();
    if (attempt === 1 && part.partNumber === interruptPart) {
      setTimeout(() => controller.abort(new Error('simulated interruption')), 50);
    }
    let failure;
    try {
      // A Buffer body makes fetch send Content-Length, which UploadPart needs.
      const response = await fetch(urls.get(part.partNumber), {
        method: 'PUT',
        body: buffer,
        signal: controller.signal,
      });
      await response.arrayBuffer();
      if (response.ok) {
        return attempt;
      }
      if (response.status === 403) {
        urls.set(part.partNumber, (await signParts(publicId, [part.partNumber])).get(part.partNumber));
      }
      failure = `HTTP ${response.status}`;
      if (response.status < 500 && response.status !== 403) {
        throw new Error(`part ${part.partNumber}: ${failure}`);
      }
    } catch (error) {
      if (error.message?.startsWith(`part ${part.partNumber}:`)) throw error;
      failure = error.cause?.message ?? error.message;
    }
    if (attempt === MAX_ATTEMPTS_PER_PART) {
      throw new Error(`part ${part.partNumber} failed ${attempt} times: ${failure}`);
    }
    console.log(`  part ${part.partNumber}: attempt ${attempt} failed (${failure}); retrying this part`);
    await sleep(1000 * 2 ** (attempt - 1));
  }
}

/** Runs `worker` over `items` with at most `limit` in flight. */
async function runPool(items, limit, worker) {
  let next = 0;
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      await worker(items[next++]);
    }
  });
  await Promise.all(lanes);
}

async function main() {
  const { size } = await stat(args.file);
  const filename = basename(args.file);
  console.log(`File: ${filename} (${mib(size)} MiB, ${contentType})`);

  const init = await callApi('POST', '/videos/uploads', {
    filename,
    content_type: contentType,
    size_bytes: size,
  });
  const publicId = init.public_id;
  const parts = planParts(size, init.part_size_bytes);
  if (parts.length !== init.part_count) {
    throw new Error(`part plan mismatch: ${parts.length} != ${init.part_count}`);
  }
  console.log(`Draft ${publicId}: ${init.part_count} part(s) of ${mib(init.part_size_bytes)} MiB`);

  const file = await open(args.file, 'r');
  const started = Date.now();
  let uploadedBytes = 0;
  let uploadedParts = 0;
  let retriedParts = 0;
  let lastReport = 0;
  try {
    // Sign right before each batch so URLs (valid 1 h) do not expire unused.
    for (const batch of chunk(parts, MAX_PARTS_PER_SIGN_REQUEST)) {
      const urls = await signParts(publicId, batch.map((p) => p.partNumber));
      console.log(`Signed parts ${batch[0].partNumber}-${batch.at(-1).partNumber} (storage: ${new URL(urls.get(batch[0].partNumber)).host})`);
      await runPool(batch, concurrency, async (part) => {
        const attempts = await uploadPart(file, publicId, part, urls);
        if (attempts > 1) {
          retriedParts++;
          console.log(`  part ${part.partNumber}: sent after ${attempts} attempts`);
        }
        uploadedBytes += part.size;
        uploadedParts++;
        const percent = Math.floor((uploadedBytes / size) * 100);
        if (percent >= lastReport + 10 || uploadedParts === parts.length) {
          lastReport = percent;
          const seconds = (Date.now() - started) / 1000;
          console.log(`  ${percent}% (${uploadedParts}/${parts.length} parts, ${(uploadedBytes / 1024 / 1024 / seconds).toFixed(1)} MiB/s)`);
        }
      });
    }
  } finally {
    await file.close();
  }
  console.log(`Upload done in ${((Date.now() - started) / 1000).toFixed(1)}s; parts retried: ${retriedParts}`);

  const completed = await callApi('POST', `/videos/${publicId}/upload/complete`);
  console.log(`Complete: ${completed.processing_status}`);

  const deadline = Date.now() + POLL_TIMEOUT_MS;
  let video;
  do {
    await sleep(POLL_INTERVAL_MS);
    video = await callApi('GET', `/videos/${publicId}`);
  } while (video.processing_status === 'processing' && Date.now() < deadline);

  console.log('Result:');
  console.log(`  public_id:        ${video.public_id}`);
  console.log(`  status:           ${video.processing_status}${video.failure_reason ? ` (${video.failure_reason})` : ''}`);
  console.log(`  duration_seconds: ${video.duration_seconds}`);
  console.log(`  resolution:       ${video.width}x${video.height}`);
  console.log(`  codecs:           ${video.video_codec} / ${video.audio_codec}`);
  process.exitCode = video.processing_status === 'ready' ? 0 : 1;
}

main().catch((error) => {
  console.error(`Error: ${error.message}`);
  process.exit(1);
});
