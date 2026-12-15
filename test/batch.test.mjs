import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runBatch } from '../dist/batch.js';
import { prepare } from '../dist/operations.js';
import { parseArgs } from '../dist/catalog.js';

const batch = { batch_id: 'batches/demo' };
const context = (overrides = {}) => ({
  signal: new AbortController().signal,
  api: async () => assert.fail('Unexpected API request'),
  prepare: async (_, content) => content,
  upload: async () => assert.fail('Unexpected upload'),
  download: async () => assert.fail('Unexpected download'),
  collect: async (_key, response, filename) => ({ filename, id: response.responseId }),
  ...overrides,
});

test('batch_submit converts masks, files, mixed outputs and specialized tasks to generateContent', async () => {
  const png = { type: 'image', mime_type: 'image/png' };
  const requests = [
    {
      key: 'main',
      tool: 'edit_masked',
      arguments: {
        input: [
          {
            ...png,
            uri: 'gs://file',
            annotations: [{ type: 'image_metadata', reference_type: 'base_image' }],
          },
          { ...png, data: 'mask', annotations: [{ type: 'image_metadata', reference_type: 'mask' }] },
          { type: 'text', text: 'Change the mug' },
        ],
        filename: 'mug.png',
        generation_config: { thinking_level: 'high' },
        response_format: [{ type: 'text' }, { ...png, image_size: '2K', background: 'auto' }],
      },
    },
    {
      key: 'icon',
      tool: 'generate_svg',
      arguments: {
        input: 'Create a logo',
        generation_config: { image_config: { task: 'svg_layering' } },
        response_modalities: ['text', 'image'],
        response_format: { type: 'image', aspect_ratio: '1:1' },
      },
    },
    {
      key: 'big',
      tool: 'upscale_images',
      arguments: {
        input: [{ ...png, data: 'b64' }],
        generation_config: { image_config: { task: 'upscale' } },
        response_format: { type: 'image', image_size: '8K' },
      },
    },
  ];
  const summary = await runBatch(
    'batch_submit',
    { requests, display_name: 'Sample' },
    context({
      api: async (method, path, body) => {
        assert.equal(method, 'POST');
        assert.equal(path, 'models/gemini-nano-banana-3:batchGenerateContent');
        assert.equal(body.batch.displayName, 'Sample');
        const [main, icon, big] = body.batch.inputConfig.requests.requests;
        assert.deepEqual(main.metadata, { key: 'main', filename: 'mug.png' });
        assert.deepEqual(main.request.contents[0].parts, [
          {
            fileData: { fileUri: 'gs://file', mimeType: 'image/png' },
            imageMetadata: { referenceType: 'BASE_IMAGE' },
          },
          { inlineData: { data: 'mask', mimeType: 'image/png' }, imageMetadata: { referenceType: 'MASK' } },
          { text: 'Change the mug' },
        ]);
        assert.deepEqual(main.request.generationConfig, {
          responseModalities: ['TEXT', 'IMAGE'],
          thinkingConfig: { thinkingLevel: 'HIGH' },
          responseFormat: { image: { mimeType: 'IMAGE_PNG' } },
          imageConfig: { imageSize: '2K', background: 'AUTO' },
        });
        assert.deepEqual(icon.request.generationConfig, {
          responseModalities: ['TEXT', 'IMAGE'],
          imageConfig: { task: 'SVG_LAYERING', aspectRatio: '1:1' },
        });
        assert.deepEqual(big.request.generationConfig, {
          responseModalities: ['IMAGE'],
          imageConfig: { task: 'UPSCALE', imageSize: '8K' },
        });
        return { name: batch.batch_id, metadata: { state: 'BATCH_STATE_PENDING' } };
      },
    }),
  );
  assert.equal(summary.transport, 'inline');
  assert.equal(summary.submitted, 3);
  assert.equal(summary.batch_id, batch.batch_id);
});

test('batch_submit uploads JSONL for large inputs and sends only the file ID', async () => {
  const requests = [{ key: 'item', tool: 'generate_image', arguments: { input: 'é'.repeat(10_000_000) } }];
  const result = await runBatch(
    'batch_submit',
    { requests },
    context({
      upload: async (bytes, mime) => {
        assert.equal(mime, 'application/jsonl');
        assert.ok(bytes.length > 20_000_000);
        assert.equal(JSON.parse(bytes.toString()).key, 'item');
        return { name: 'files/large' };
      },
      api: async (_, __, { batch: submitted }) => {
        assert.deepEqual(submitted.inputConfig, { fileName: 'files/large' });
        return { name: batch.batch_id };
      },
    }),
  );
  assert.equal(result.transport, 'jsonl');
});

test('batch_submit translates the same prepared prompts as direct video and cutout tools', async () => {
  const url = 'https://youtu.be/21YIujVHJjU';
  const args = parseArgs('batch_submit', {
    requests: [
      { key: 'still', tool: 'generate_from_video', arguments: { video: url, prompt: 'A poster' } },
      { key: 'cut', tool: 'remove_background', arguments: { image: 'cat.jpg' } },
    ],
  });
  const media = { readImage: async () => ({ data: Buffer.from('fake'), mime: 'image/jpeg' }) };
  await runBatch(
    'batch_submit',
    args,
    context({
      prepare: (tool, options) => prepare(tool, options, media, () => assert.fail('Unexpected upload')),
      api: async (_, __, body) => {
        const [still, cut] = body.batch.inputConfig.requests.requests;
        assert.equal(still.request.contents[0].parts[0].fileData.fileUri, url);
        assert.equal(still.request.contents[0].parts.at(-1).text, 'A poster');
        assert.equal(cut.request.generationConfig.imageConfig.background, 'TRANSPARENT');
        assert.equal(cut.request.generationConfig.responseFormat.image.mimeType, 'IMAGE_PNG');
        return { name: batch.batch_id };
      },
    }),
  );
});

test('batch_list paginates, batch_status omits input and result payloads', async () => {
  const operation = {
    name: batch.batch_id,
    metadata: {
      displayName: 'Batch 1',
      state: 'BATCH_STATE_RUNNING',
      batchStats: { requestCount: '2' },
      inputConfig: { text: 'hidden' },
    },
    response: { image: 'hidden' },
  };
  const listing = await runBatch(
    'batch_list',
    { page_size: 10, page_token: 'a+b=' },
    context({
      api: async (method, path) => {
        assert.equal(method, 'GET');
        assert.equal(path, 'batches?pageSize=10&pageToken=a%2Bb%3D');
        return { operations: [operation], nextPageToken: 'next' };
      },
    }),
  );
  assert.equal(listing.next_page_token, 'next');
  const ctx = context({ api: async () => operation });
  const status = await runBatch('batch_status', batch, ctx);
  assert.deepEqual(listing.batches[0], status);
  assert.equal(status.stats.total, '2');
  assert.ok(!JSON.stringify(status).includes('hidden'));
  assert.equal((await runBatch('batch_collect', batch, ctx)).ready, false);
});

test('batch_collect reports per-item errors without losing other inline results', async () => {
  const inlinedResponses = [
    { response: { responseId: 'r' }, metadata: { key: 'first', filename: 'logo' } },
    { key: 'missing', error: { message: 'Bad image?key=hidden', details: ['hidden'] } },
  ];
  const ctx = context({
    api: async () => ({
      done: true,
      response: { output: { inlinedResponses: { inlinedResponses } } },
    }),
  });
  const result = await runBatch('batch_collect', batch, ctx);
  assert.equal(result.errors, 1);
  assert.deepEqual(result.items[0], { key: 'first', filename: 'logo', id: 'r' });
  assert.equal(result.items[1].key, 'missing');
  assert.match(result.items[1].error, /^Bad image/);
  assert.ok(!JSON.stringify(result).includes('hidden'));
});

test('batch_collect parses streamed JSONL split across chunks, including incomplete rows', async () => {
  const ctx = context({
    api: async () => ({ done: true, response: { responsesFile: 'files/report' } }),
    download: async (name) => {
      assert.equal(name, 'files/report');
      const pieces = [
        '{"key":"a","response":{"responseId":"1"}}\r\n{bad}\n{"key":"b"',
        ',"response":{"responseId":"2"}}',
      ];
      return new Response(
        new ReadableStream({
          start(controller) {
            for (const piece of pieces) controller.enqueue(Buffer.from(piece));
            controller.close();
          },
        }),
      );
    },
  });
  const result = await runBatch('batch_collect', batch, ctx);
  assert.equal(result.errors, 1);
  assert.equal(result.items[0].filename, 'a');
  assert.match(result.items[1].error, /JSONL/);
  assert.equal(result.items[2].id, '2');
});

test('batch_cancel targets exactly one job and URLs cannot be injected into paths', async () => {
  const cancelled = await runBatch(
    'batch_cancel',
    { batch_id: 'demo' },
    context({
      api: async (method, path) => {
        assert.equal(method, 'POST');
        assert.equal(path, 'batches/demo:cancel');
      },
    }),
  );
  assert.ok(cancelled.cancellation_requested);
  await assert.rejects(
    runBatch('batch_status', { batch_id: 'batches/../files/secret' }, context()),
    /identifier/,
  );
  await assert.rejects(
    runBatch(
      'batch_collect',
      batch,
      context({
        api: async () => ({ done: true, response: { responsesFile: 'https://other.invalid/file' } }),
      }),
    ),
    /identifier/,
  );
  await assert.rejects(
    runBatch('batch_submit', { requests: [] }, context({ signal: AbortSignal.abort() })),
    /aborted/i,
  );
});
