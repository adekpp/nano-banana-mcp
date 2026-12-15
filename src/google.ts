import { request } from 'undici';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';

export const MODEL = 'gemini-nano-banana-3';
export const TIMEOUT_MS = 540_000;
const ORIGIN = 'https://generativelanguage.googleapis.com';
type Transport = (
  url: string,
  method: string,
  headers: Record<string, string>,
  body: string | Buffer | undefined,
  signal: AbortSignal,
) => Promise<Response>;

const send: Transport = async (url, method, headers, body, signal) => {
  // Image rendering can take longer than fetch's default header timeout.
  const response = await request(url, {
    method: method as 'POST' | 'DELETE' | 'GET',
    body,
    headers,
    signal,
    headersTimeout: TIMEOUT_MS,
    bodyTimeout: TIMEOUT_MS,
  });
  const resultHeaders = new Headers();
  for (const [k, v] of Object.entries(response.headers)) {
    if (v !== undefined) resultHeaders.set(k, String(v));
  }
  const empty = [204, 205, 304].includes(response.statusCode);
  if (empty) await response.body.dump();
  return new Response(empty ? null : (Readable.toWeb(response.body) as ReadableStream), {
    status: response.statusCode,
    headers: resultHeaders,
  });
};

function checkFileName(name: string) {
  if (!/^files\/[a-zA-Z0-9._-]+$/.test(name) || name.endsWith('/.') || name.endsWith('/..')) {
    throw new Error('Invalid Gemini file identifier.');
  }
}

export function cleanError(error: unknown, key?: string): string {
  let message = error instanceof Error ? error.message : 'Unexpected server error.';
  if (key) message = message.replaceAll(key, '[redacted]');
  return message
    .replace(/([?&]key=|x-goog-api-key[:=]\s*)[^\s&]+/gi, '$1[redacted]')
    .replace(/[A-Za-z0-9+/=_-]{200,}/g, '[data]')
    .slice(0, 1200);
}

const hints: Record<number, string> = {
  400: 'Check the options, model limits and API key.',
  401: 'Check GEMINI_API_KEY and restart your MCP client.',
  403: 'Check model access, key restrictions, region and paid billing in Google AI Studio.',
  404: 'Check the ID and project. A session, file or job may have expired.',
  429: 'Check quota and rate limits. Wait before retrying.',
  500: 'Google encountered an internal error.',
  503: 'Service unavailable. Check status before resubmitting a billable operation.',
};

export class GoogleClient {
  readonly uploads: string[] = [];
  constructor(
    private key: string,
    readonly signal: AbortSignal,
    private transport: Transport = send,
  ) {}

  private async perform(
    url: string,
    method: string,
    body?: string | Buffer,
    headers: Record<string, string> = {},
    authenticated = true,
    signal = this.signal,
  ): Promise<Response> {
    signal.throwIfAborted();
    if (!this.key)
      throw new Error(
        'GEMINI_API_KEY is missing. Set it in the MCP client environment and restart the client.',
      );
    if (new URL(url).origin !== ORIGIN) throw new Error('Unexpected Gemini endpoint.');
    if (authenticated) headers['x-goog-api-key'] = this.key;
    // Never automatically resubmit a generation or a job, even on a network timeout.
    let response: Response;
    try {
      response = await this.transport(url, method, headers, body, signal);
    } catch (error) {
      signal.throwIfAborted();
      throw new Error(
        'Gemini network error. Check connectivity before retrying. ' + cleanError(error, this.key),
      );
    }
    if (!response.ok) {
      const payload = (await response.json().catch(() => null)) as any;
      const message = String(payload?.error?.message ?? payload?.message ?? '');
      throw new Error(
        cleanError(
          new Error(
            ['Gemini HTTP ' + response.status, message, hints[response.status]].filter(Boolean).join(' — '),
          ),
          this.key,
        ),
      );
    }
    return response;
  }

  async api(method: string, path: string, body?: unknown, signal = this.signal): Promise<any> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (path === 'interactions' || path.startsWith('interactions/')) {
      headers['Api-Revision'] = '2026-05-20';
    }
    const response = await this.perform(
      ORIGIN + '/v1beta/' + path,
      method,
      body === undefined ? undefined : JSON.stringify(body),
      headers,
      true,
      signal,
    );
    const raw = await response.text();
    if (!raw.trim()) return {};
    try {
      return JSON.parse(raw);
    } catch {
      throw new Error('Invalid response from Gemini. The operation may have completed.');
    }
  }

  async upload(bytes: Buffer, mime: string): Promise<{ name: string; uri: string }> {
    const start = await this.perform(
      ORIGIN + '/upload/v1beta/files',
      'POST',
      JSON.stringify({ file: { display_name: 'nano-banana-mcp' } }),
      {
        'Content-Type': 'application/json',
        'X-Goog-Upload-Protocol': 'resumable',
        'X-Goog-Upload-Command': 'start',
        'X-Goog-Upload-Header-Content-Length': String(bytes.length),
        'X-Goog-Upload-Header-Content-Type': mime,
      },
    );
    const target = start.headers.get('x-goog-upload-url');
    await start.body?.cancel();
    if (!target) throw new Error('Gemini Files did not return an upload URL.');
    const sent = await this.perform(
      target,
      'POST',
      bytes,
      {
        'Content-Type': mime,
        'X-Goog-Upload-Offset': '0',
        'X-Goog-Upload-Command': 'upload, finalize',
      },
      false,
    );
    let { file } = (await sent.json()) as any;
    if (!file?.name) throw new Error('Missing file metadata from Gemini.');
    const name = file.name;
    checkFileName(name);
    this.uploads.push(name);
    while (file.state === 'PROCESSING') {
      await delay(1800, undefined, { signal: this.signal });
      file = await this.api('GET', name);
    }
    if (!file.uri || file.state === 'FAILED')
      throw new Error('Gemini could not process the uploaded file. Check its encoding.');
    return { name, uri: file.uri };
  }

  download(name: string) {
    checkFileName(name);
    return this.perform(ORIGIN + '/download/v1beta/' + name + ':download?alt=media', 'GET');
  }

  async cleanup() {
    const signal = AbortSignal.timeout(6000);
    await Promise.all(
      this.uploads.map(async (name) => {
        try {
          await this.api('DELETE', name, undefined, signal);
        } catch {
          console.error('Temporary Gemini file could not be removed. It will expire on Google Files.');
        }
      }),
    );
  }
}
