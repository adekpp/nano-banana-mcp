import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { MockAgent, getGlobalDispatcher, setGlobalDispatcher } from 'undici';
import sharp from 'sharp';
import { execute } from '../dist/service.js';
import { GoogleClient } from '../dist/google.js';
import { parseResponse } from '../dist/results.js';

const origin = 'https://generativelanguage.googleapis.com';
const key = 'private-test-key';
const buffer = await sharp({ create: { width: 1080, height: 540, channels: 4, background: '#12558399' } })
  .png()
  .toBuffer();
const png = { type: 'image', mime_type: 'image/png', data: buffer.toString('base64') };
const txt = { type: 'text', text: 'final caption' };
const model = (...content) => ({ type: 'model_output', content });
const json = (body, status = 200) => Response.json(body, { status });
const fakeOutput = { id: 'turn-one', steps: [model(png)] };

async function fixture(t, transport) {
  const root = await mkdtemp(join(tmpdir(), 'nano-service-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const client = new GoogleClient(key, AbortSignal.timeout(10000), transport);
  const ctx = { roots: [root], client, keyConfigured: true };
  return { root, ctx, call: (name, args) => execute(name, args, ctx) };
}

test('the HTTP adapter sends the revision, protects keys, reads real streams and handles 204', async (t) => {
  const previous = getGlobalDispatcher();
  const agent = new MockAgent();
  agent.disableNetConnect();
  setGlobalDispatcher(agent);
  t.after(async () => {
    setGlobalDispatcher(previous);
    await agent.close();
  });
  const http = agent.get(origin);
  const headers = { 'x-goog-api-key': key, 'api-revision': '2026-05-20' };
  http.intercept({ path: '/v1beta/interactions', method: 'POST', headers }).reply(200, fakeOutput);
  http.intercept({ path: '/v1beta/interactions/turn-one', method: 'DELETE', headers }).reply(204);
  const { call } = await fixture(t);
  const image = await call('generate_image', { prompt: 'one panel', start_session: true });
  assert.equal(image.structuredContent.interaction_id, 'turn-one');
  const deletion = await call('delete_interaction', { interaction_id: 'turn-one' });
  assert.equal(deletion.structuredContent.deleted, true);
  agent.assertNoPendingInterceptors();
});

test('interleaved output, drafts, one thumbnail, native quality, usage and continued session', async (t) => {
  const calls = [];
  const { call } = await fixture(t, async (url, method, headers, body) => {
    calls.push(JSON.parse(body));
    return json({
      steps: [
        { type: 'thought', summary: [png, { type: 'text', text: 'draft' }] },
        model(png, txt),
        model(png),
      ],
      id: 'turn-' + calls.length,
      usage: {
        total_input_tokens: 100,
        total_output_tokens: 2250,
        total_thought_tokens: 10,
        output_tokens_by_modality: [
          { modality: 'image', tokens: 2240 },
          { modality: 'text', tokens: 10 },
        ],
      },
    });
  });
  const result = await call('generate_image', {
    prompt: 'a vase',
    start_session: true,
    include_intermediate: true,
    filename: 'picture.png',
    response_mode: 'image_and_text',
  });
  const data = result.structuredContent;
  assert.equal(data.files.length, 2);
  assert.equal(data.intermediate.length, 2);
  assert.deepEqual(
    data.sequence.map((p) => p.type),
    ['image', 'text', 'image'],
  );
  assert.ok(!result.content[0].text.includes(png.data));
  assert.equal(result.content[1].type, 'image');
  assert.equal(result.content.length, 2);
  assert.deepEqual(await readFile(data.files[0].path), buffer);
  assert.equal((await sharp(Buffer.from(result.content[1].data, 'base64')).metadata()).width, 768);
  assert.equal(data.estimated_cost_usd, 0.0675);
  const next = await call('continue_edit', {
    prompt: 'new color',
    previous_interaction_id: data.interaction_id,
    preview: false,
  });
  assert.equal(next.content.length, 1);
  assert.equal(next.structuredContent.intermediate, undefined);
  assert.equal(next.structuredContent.interaction_id, 'turn-2');
  assert.equal(calls[1].previous_interaction_id, 'turn-1');
});

test('SVG and raster preview are saved separately even when one additional output is invalid', async (t) => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><g><text>Simple</text></g></svg>';
  const { call } = await fixture(t, async () =>
    json({
      steps: [
        model({ type: 'image', mime_type: 'image/svg+xml', data: Buffer.from(svg).toString('base64') }, png, {
          ...png,
          data: '!!!',
        }),
      ],
    }),
  );
  const result = await call('generate_svg', { prompt: 'A sign', filename: 'art.svg' });
  const { files, warnings } = result.structuredContent;
  assert.equal(files.length, 2);
  assert.match(files[0].path, /art\.svg$/);
  assert.match(files[1].path, /art-preview\.png$/);
  assert.equal(await readFile(files[0].path, 'utf8'), svg);
  assert.equal(result.content[1].mimeType, 'image/png');
  assert.match(warnings[0], /Could not save/);
});

test('search returns only a loopback viewer, with suggestions, escaped text and citation', async (t) => {
  const { call, root } = await fixture(t, async () =>
    json({
      steps: [
        {
          type: 'google_search_result',
          search_suggestions: '<div>Google Suggestions</div>',
          result: [{ title: 'Image source', url: 'https://example.org/article' }],
        },
        model(
          {
            ...txt,
            text: '<script>unsafe</script>',
            annotations: [{ type: 'url_citation', url: 'https://example.com', title: 'source' }],
          },
          png,
        ),
      ],
    }),
  );
  const result = await call('generate_image', { prompt: 'new weather', search: 'both' });
  assert.equal(result.content.length, 1);
  assert.ok(!result.content[0].text.includes(png.data));
  const url = result.structuredContent.viewer_url;
  assert.equal(new URL(url).hostname, '127.0.0.1');
  const response = await fetch(url);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const html = await response.text();
  assert.ok(html.includes(png.data));
  assert.match(html, /Google Suggestions/);
  assert.ok(html.includes('https://example.org/article'));
  assert.match(html, /href="https:\/\/example.com\/"/);
  assert.doesNotMatch(html, /<script>/);
  assert.equal((await fetch(url + 'x')).status, 404);
  assert.deepEqual(await readdir(root), []);
});

test('Files upload, generation, cleanup and invalid media outside the project', async (t) => {
  const calls = [];
  const { call, root } = await fixture(t, async (url, method, headers, body) => {
    const path = new URL(url).pathname;
    calls.push([method, path]);
    if (path === '/upload/v1beta/files')
      return new Response(null, { headers: { 'x-goog-upload-url': origin + '/upload/resume' } });
    if (path === '/upload/resume') {
      assert.equal(headers['x-goog-api-key'], undefined);
      assert.equal(String(body), 'video sample');
      return json({ file: { state: 'ACTIVE', uri: origin + '/v1beta/files/abc', name: 'files/abc' } });
    }
    if (method === 'DELETE') return json({});
    assert.equal(JSON.parse(body).input[0].uri, origin + '/v1beta/files/abc');
    return json(fakeOutput);
  });
  await writeFile(join(root, 'clip.mp4'), 'video sample');
  await assert.rejects(call('generate_from_video', { video: '../clip.mp4', prompt: 'frame' }), /outside/);
  assert.equal(calls.length, 0);
  await call('generate_from_video', { video: 'clip.mp4', prompt: 'frame' });
  assert.deepEqual(calls, [
    ['POST', '/upload/v1beta/files'],
    ['POST', '/upload/resume'],
    ['POST', '/v1beta/interactions'],
    ['DELETE', '/v1beta/files/abc'],
  ]);
});

test('rejected parameters, redaction, cancellation, rate limits and blocked output', async (t) => {
  let count = 0;
  const { call } = await fixture(t, async () => {
    count++;
    return json({ error: { message: 'failure ' + key } }, 429);
  });
  await assert.rejects(
    call('generate_image', { prompt: 'x', background: 'transparent', output_format: 'jpeg' }),
    /PNG/,
  );
  await assert.rejects(call('generate_image', { prompt: 'x', filename: 'CON.png' }), /Invalid local/);
  await assert.rejects(call('generate_image', { prompt: 'x', output_dir: '../bad' }), /outside/);
  assert.equal(count, 0);
  await assert.rejects(
    call('generate_image', { prompt: 'x' }),
    (err) => err.message.includes('429') && !err.message.includes(key),
  );
  assert.equal(count, 1);
  const client = new GoogleClient(key, AbortSignal.abort(), async () => assert.fail('network call'));
  await assert.rejects(client.api('GET', 'models/foo'), /abort/i);
  assert.throws(
    () => parseResponse({ steps: [{ type: 'thought', summary: [png] }, model(txt)] }),
    /no final image/,
  );
  assert.throws(() => parseResponse({ promptFeedback: { blockReason: 'SAFETY' } }, true), /SAFETY/);
  assert.throws(() => parseResponse({ status: 'failed', error: { message: 'blocked' } }), /blocked/);
});

test('batch collect saves only final images, preserving per-item errors and applying batch pricing', async (t) => {
  const part = { inlineData: { mimeType: 'image/png', data: png.data } };
  const { call } = await fixture(t, async () =>
    json({
      done: true,
      name: 'batches/abc',
      response: {
        inlinedResponses: {
          inlinedResponses: [
            {
              metadata: { key: 'good' },
              response: {
                candidates: [{ content: { parts: [{ ...part, thought: true }, part] } }],
                usageMetadata: {
                  promptTokenCount: 200,
                  candidatesTokenCount: 1120,
                  candidatesTokensDetails: [{ modality: 'IMAGE', tokenCount: 1120 }],
                },
              },
            },
            { metadata: { key: 'bad' }, error: { message: 'failed' } },
          ],
        },
      },
    }),
  );
  const result = await call('batch_collect', { batch_id: 'abc' });
  const { items, errors } = result.structuredContent;
  assert.equal(errors, 1);
  assert.equal(items[0].files.length, 1);
  assert.equal(items[0].estimated_cost_usd, 0.01695);
  assert.ok(items[0].files[0].path.endsWith('good.png'));
  assert.equal(items[1].error, 'failed');
});
