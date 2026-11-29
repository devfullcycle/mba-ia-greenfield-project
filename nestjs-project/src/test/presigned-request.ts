import * as http from 'http';

export interface RawResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

/**
 * Presigned URLs are signed with the public host (localhost:9000), which is
 * not reachable from inside the container. The request is sent to the internal
 * endpoint while keeping the public `Host` header, which is the one covered by
 * the signature.
 */
export function requestPresigned(
  presignedUrl: string,
  internalEndpoint: string,
  method: 'GET' | 'PUT',
  headers: Record<string, string> = {},
  body?: Buffer,
): Promise<RawResponse> {
  const url = new URL(presignedUrl);
  const internal = new URL(internalEndpoint);

  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        protocol: internal.protocol,
        hostname: internal.hostname,
        port: internal.port,
        path: `${url.pathname}${url.search}`,
        method,
        headers: {
          ...headers,
          host: url.host,
          ...(body ? { 'content-length': String(body.length) } : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        );
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}
