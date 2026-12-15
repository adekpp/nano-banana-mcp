import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';
import { MODEL, cleanError } from './google.js';

type Json = Record<string, any>;

export interface BatchContext {
  signal: AbortSignal;
  api: (method: string, path: string, body?: unknown) => Promise<any>;
  prepare: (tool: string, args: Json) => Promise<any>;
  upload: (bytes: Buffer, mime: string) => Promise<{ uri: string; name: string }>;
  download: (name: string) => Promise<Response>;
  collect: (key: string, response: any, filename?: string) => Promise<Json>;
}

const model = 'models/' + MODEL;
const inlineLimit = 20_000_000;
const fileLimit = 2_000_000_000;

function resource(name: unknown, kind: 'files' | 'batches'): string {
  const id = typeof name === 'string' ? name.replace(new RegExp('^' + kind + '/'), '') : '';
  const valid = kind === 'batches' ? /^[\w-]+$/ : /^[\w-][\w.-]*$/;
  if (!valid.test(id)) throw new Error('Invalid Gemini ' + kind + ' identifier.');
  return kind + '/' + id;
}

// Batch accepts generateContent, whereas the shared media pipeline prepares Interactions.
function contentPart(item: Json): Json {
  if (item.type === 'text') return { text: item.text };
  const role = item.annotations?.find((a: Json) => a.type === 'image_metadata')?.reference_type;
  const part: Json = item.uri
    ? { fileData: { fileUri: item.uri, mimeType: item.mime_type } }
    : { inlineData: { data: item.data, mimeType: item.mime_type } };
  if (role) part.imageMetadata = { referenceType: role.toUpperCase() };
  return part;
}

function generateContent(body: Json): Json {
  if (body.previous_interaction_id || body.store || body.tools?.length)
    throw new Error('Batch requests must be independent and have search disabled.');
  const parts = typeof body.input === 'string' ? [{ text: body.input }] : body.input.map(contentPart);
  const formats = [body.response_format].flat().filter(Boolean);
  const image = formats.find((f) => f.type === 'image') ?? {};
  const config = body.generation_config ?? {};
  const task = config.image_config?.task;
  const imageConfig: Json = {};
  if (task) imageConfig.task = task.toUpperCase();
  if (image.image_size) imageConfig.imageSize = image.image_size;
  if (image.aspect_ratio) imageConfig.aspectRatio = image.aspect_ratio;
  if (image.background) imageConfig.background = image.background.toUpperCase();
  const modalities = body.response_modalities ?? formats.map((f) => f.type);
  const generationConfig: Json = {
    responseModalities: modalities.length
      ? modalities.map((m: string) => m.toUpperCase())
      : ['TEXT', 'IMAGE'],
    imageConfig,
  };
  if (config.thinking_level)
    generationConfig.thinkingConfig = { thinkingLevel: config.thinking_level.toUpperCase() };
  if (image.mime_type) {
    const mimeType = image.mime_type === 'image/png' ? 'IMAGE_PNG' : 'IMAGE_JPEG';
    generationConfig.responseFormat = { image: { mimeType } };
  }
  return { contents: [{ role: 'user', parts }], generationConfig, store: false };
}

function issue(error: any): string {
  const message = typeof error === 'string' ? error : (error?.message ?? 'No error message');
  return cleanError(new Error(String(message)), process.env.GEMINI_API_KEY).slice(0, 512);
}

// Google returns a long-running operation whose metadata and result can both embed images.
// Explicitly select scalar status fields so neither prompts nor images reach this summary.
function status(operation: Json, fallbackId?: string): Json {
  const meta = operation.metadata ?? operation;
  const state = meta.state ?? (operation.error ? 'FAILED' : operation.done ? 'SUCCEEDED' : 'UNKNOWN');
  const stats = meta.batchStats ?? meta.completionStats ?? {};
  return {
    batch_id: resource(operation.name ?? meta.name ?? fallbackId, 'batches'),
    display_name: meta.displayName,
    model: meta.model,
    state,
    done: operation.done ?? /(?:SUCCEEDED|FAILED|CANCELLED|EXPIRED)$/.test(state),
    created_at: meta.createTime,
    updated_at: meta.updateTime,
    ended_at: meta.endTime,
    stats: {
      total: stats.requestCount,
      pending: stats.pendingRequestCount,
      succeeded: stats.successfulRequestCount,
      failed: stats.failedRequestCount,
    },
    ...(operation.error && { error: issue(operation.error) }),
  };
}

async function submit(args: Json, ctx: BatchContext) {
  if (!args.requests?.length) throw new Error('Submit at least one request.');
  const displayName = args.display_name ?? 'nano-banana-' + new Date().toISOString();
  const batch: Json = { model, displayName };
  const inline: Json[] = [];
  const lines: Buffer[] = [];
  let bytes = 0;
  let inlineBytes = Buffer.byteLength(
    JSON.stringify({ batch: { ...batch, inputConfig: { requests: { requests: [] } } } }),
  );
  for (const { key, tool, arguments: options } of args.requests) {
    ctx.signal.throwIfAborted();
    const request = generateContent(await ctx.prepare(tool, options));
    const metadata = { key, filename: options.filename };
    const line = Buffer.from(JSON.stringify({ key, request }) + '\n');
    bytes += line.length;
    if (bytes > fileLimit)
      throw new Error('Batch input exceeds the 2 GB file limit. Split it into smaller batches.');
    lines.push(line);
    // Account for replacing the key of a JSONL row with inline request metadata.
    inlineBytes +=
      line.length +
      Buffer.byteLength(JSON.stringify({ metadata })) -
      Buffer.byteLength(JSON.stringify({ key }));
    if (inlineBytes < inlineLimit) inline.push({ metadata, request });
    else inline.length = 0;
  }
  if (inline.length) batch.inputConfig = { requests: { requests: inline } };
  else {
    const file = await ctx.upload(Buffer.concat(lines, bytes), 'application/jsonl');
    batch.inputConfig = { fileName: resource(file.name, 'files') };
  }
  ctx.signal.throwIfAborted();
  const created = await ctx.api('POST', model + ':batchGenerateContent', { batch });
  return {
    ...status(created),
    transport: inline.length ? 'inline' : 'jsonl',
    submitted: args.requests.length,
  };
}

async function* results(output: Json, ctx: BatchContext): AsyncGenerator<Json> {
  const rows = output.inlinedResponses?.inlinedResponses ?? output.inlinedResponses;
  if (Array.isArray(rows)) {
    yield* rows;
    return;
  }
  const file = resource(output.responsesFile ?? output.fileName, 'files');
  const response = await ctx.download(file);
  if (!response.ok || !response.body)
    throw new Error('Cannot download batch results (HTTP ' + response.status + ').');
  // Process one JSONL result at a time, even when a line spans many network chunks.
  const stream = Readable.fromWeb(response.body as ReadableStream<Uint8Array>, { signal: ctx.signal });
  const reader = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of reader) {
      if (!line.trim()) continue;
      let row;
      try {
        row = JSON.parse(line);
      } catch {
        row = { error: 'Invalid JSONL result.' };
      }
      yield row;
    }
  } finally {
    reader.close();
    stream.destroy();
  }
}

async function collect(operation: Json, summary: Json, ctx: BatchContext) {
  const output = [
    operation.response?.output,
    operation.response,
    operation.metadata?.output,
    operation.output,
    operation.dest,
  ].find((o) => o?.inlinedResponses || o?.responsesFile || o?.fileName);
  if (!output) {
    if (!summary.done) return { ...summary, ready: false };
    throw new Error('Batch has no results. ' + (summary.error ?? summary.state));
  }
  const items: Json[] = [];
  let errors = 0;
  for await (const row of results(output, ctx)) {
    ctx.signal.throwIfAborted();
    const id = row?.key ?? row?.metadata?.key;
    const key = typeof id === 'string' && /^[\w-]+$/.test(id) ? id : 'item-' + (items.length + 1);
    try {
      if (row?.error) throw new Error(issue(row.error));
      const response = row?.response ?? (row?.candidates ? row : null);
      if (!response) throw new Error('Missing response for this item.');
      const filename = row.metadata?.filename;
      const saved = await ctx.collect(key, response, typeof filename === 'string' ? filename : key);
      items.push({ ...saved, key });
    } catch (error) {
      ctx.signal.throwIfAborted();
      errors++;
      items.push({ key, error: issue(error) });
    }
  }
  return { ...summary, ready: true, items, errors };
}

export async function runBatch(name: string, args: Json, ctx: BatchContext): Promise<Json> {
  ctx.signal.throwIfAborted();
  if (name === 'batch_submit') return submit(args, ctx);
  if (name === 'batch_list') {
    const params = new URLSearchParams({ pageSize: String(args.page_size ?? 20) });
    if (args.page_token) params.set('pageToken', args.page_token);
    const page = await ctx.api('GET', 'batches?' + params);
    return {
      batches: (page.operations ?? []).map((op: Json) => status(op)),
      next_page_token: page.nextPageToken,
    };
  }
  const batchId = resource(args.batch_id, 'batches');
  if (name === 'batch_cancel') {
    await ctx.api('POST', batchId + ':cancel', {});
    return { batch_id: batchId, cancellation_requested: true };
  }
  const job = await ctx.api('GET', batchId);
  const summary = status(job, batchId);
  if (name === 'batch_collect') return collect(job, summary, ctx);
  return summary;
}
