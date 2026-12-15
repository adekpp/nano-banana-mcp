import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import { parseArgs } from '../dist/catalog.js';
import { prepare } from '../dist/operations.js';

function fixture(images = {}) {
  const uploads = [];
  const ws = {
    async readImage(name) {
      // Only the mask is decoded by prepare. Other bytes identify input order.
      return { data: Buffer.from(name), mime: 'image/png', width: 1024, height: 1024, ...images[name] };
    },
    async readVideo(name) {
      return { data: Buffer.from(name), mime: 'video/webm' };
    },
  };
  async function upload(data, mime) {
    uploads.push({ data, mime });
    return { uri: 'https://example.invalid/files/' + uploads.length };
  }
  async function run(tool, args) {
    return prepare(tool, parseArgs(tool, args), ws, upload);
  }
  return { run, uploads };
}

const imageNames = (body) =>
  body.input
    .filter((item) => item.type === 'image')
    .map((item) => Buffer.from(item.data, 'base64').toString());

test('default generation sends no filesystem options or unsupported token controls', async () => {
  const { run, uploads } = fixture();
  const body = await run('generate_image', {
    prompt: 'A rainy city',
    filename: 'city.png',
    output_dir: 'sketches',
    preview: false,
  });
  assert.deepEqual(body, {
    model: 'gemini-nano-banana-3',
    store: false,
    input: [{ type: 'text', text: 'A rainy city' }],
    response_format: { type: 'image', image_size: '1K' },
    generation_config: { thinking_level: 'medium' },
  });
  for (const option of ['max_output_tokens', 'temperature', 'top_p']) {
    await assert.rejects(run('generate_image', { prompt: 'A rainy city', [option]: 1 }));
  }
  assert.equal(uploads.length, 0);
});

test('ordered references, alpha, mixed modalities, optional summaries and continuation', async () => {
  const { run, uploads } = fixture();
  const edited = await run('edit_image', {
    image: 'base',
    prompt: 'Match the reference style.',
    reference_images: ['style', 'palette'],
    response_mode: 'image_and_text',
    image_size: '4K',
    aspect_ratio: '4:5',
    background: 'transparent',
    thinking_level: 'high',
    include_intermediate: true,
    start_session: true,
  });
  assert.deepEqual(imageNames(edited), ['base', 'style', 'palette']);
  assert.deepEqual(edited.input.at(-1), { type: 'text', text: 'Match the reference style.' });
  assert.deepEqual(edited.response_format, [
    { type: 'text' },
    {
      type: 'image',
      image_size: '4K',
      aspect_ratio: '4:5',
      mime_type: 'image/png',
      background: 'transparent',
    },
  ]);
  assert.deepEqual(edited.generation_config, { thinking_level: 'high', thinking_summaries: 'auto' });
  assert.equal(edited.store, true);
  const next = await run('continue_edit', {
    previous_interaction_id: 'turn1',
    prompt: 'Add a studio background.',
    reference_images: ['studio'],
    background: 'opaque',
    output_format: 'jpeg',
    thinking_level: 'minimal',
  });
  assert.equal(next.previous_interaction_id, 'turn1');
  assert.equal(next.store, true);
  assert.deepEqual(imageNames(next), ['studio']);
  assert.equal(next.response_format.mime_type, 'image/jpeg');
  assert.equal(next.response_format.background, 'opaque');
  assert.deepEqual(next.generation_config, { thinking_level: 'minimal' });
  assert.equal(uploads.length, 0);
});

test('search maps web and image options to explicit Google Search tool types', async () => {
  const { run } = fixture();
  for (const [search, search_types] of Object.entries({
    web: ['web_search'],
    images: ['image_search'],
    both: ['web_search', 'image_search'],
  })) {
    const body = await run('generate_image', { prompt: 'Today’s weather', search });
    assert.deepEqual(body.tools, [{ type: 'google_search', search_types }]);
    assert.equal(body.store, false);
  }
});

test('hard masks attach the correct image metadata to base and mask before the prompt', async () => {
  const data = await sharp({ create: { width: 1024, height: 1024, channels: 3, background: 'white' } })
    .png()
    .toBuffer();
  const { run, uploads } = fixture({ mask: { data }, wrong: { data, height: 512 } });
  const args = { image: 'base', mask: 'mask', prompt: 'Add a chair.' };
  const body = await run('edit_masked', args);
  assert.deepEqual(
    body.input.map((part) => part.type),
    ['image', 'image', 'text'],
  );
  assert.deepEqual(body.input[0].annotations, [{ type: 'image_metadata', reference_type: 'base_image' }]);
  assert.deepEqual(body.input[1].annotations, [{ type: 'image_metadata', reference_type: 'mask' }]);
  assert.equal(body.input[1].data, data.toString('base64'));
  assert.equal(body.response_format.mime_type, 'image/png');
  await assert.rejects(run('edit_masked', { ...args, mask: 'wrong' }), /dimensions/);
  assert.equal(uploads.length, 0);
});

test('video uses Files for local inputs and passes a YouTube URI directly', async () => {
  const { run, uploads } = fixture();
  const local = await run('generate_from_video', {
    video: 'walk.webm',
    prompt: 'Draw a poster.',
    reference_images: ['logo'],
  });
  assert.deepEqual(uploads, [{ data: Buffer.from('walk.webm'), mime: 'video/webm' }]);
  assert.deepEqual(local.input[0], {
    type: 'video',
    mime_type: 'video/webm',
    uri: 'https://example.invalid/files/1',
  });
  assert.deepEqual(
    local.input.map((part) => part.type),
    ['video', 'image', 'text'],
  );
  const video = 'https://www.youtube.com/watch?v=ABCDEFGHIJK';
  const remote = await run('generate_from_video', { video, prompt: 'Travel poster' });
  assert.deepEqual(remote.input[0], { type: 'video', mime_type: 'video/mp4', uri: video });
  assert.equal(uploads.length, 1);
});

test('SVG requests native layered generation with both output modalities', async () => {
  const { run } = fixture();
  const body = await run('generate_svg', { prompt: 'Map', aspect_ratio: '3:2', image_size: '2K' });
  assert.deepEqual(body.generation_config.image_config, { task: 'svg_layering' });
  assert.deepEqual(body.response_modalities, ['text', 'image']);
  assert.deepEqual(body.response_format, { type: 'image', aspect_ratio: '3:2', image_size: '2K' });
  assert.equal(body.store, false);
  assert.equal(body.tools, undefined);
});

test('upscale sends only ordered source images or a stored interaction and no sampling controls', async () => {
  const { run, uploads } = fixture({ high: { width: 2048, height: 2048 } });
  const direct = await run('upscale_images', { images: ['a', 'b'] });
  assert.deepEqual(imageNames(direct), ['a', 'b']);
  assert.equal(direct.input.length, 2);
  assert.deepEqual(direct.generation_config, { image_config: { task: 'upscale' } });
  assert.deepEqual(direct.response_format, { type: 'image', image_size: '2K' });
  const fromSession = await run('upscale_images', { previous_interaction_id: 'turn2', image_size: '4K' });
  assert.equal(fromSession.input, undefined);
  assert.equal(fromSession.previous_interaction_id, 'turn2');
  assert.equal(fromSession.response_format.image_size, '4K');
  await run('upscale_images', { images: ['high'], image_size: '8K' });
  await assert.rejects(run('upscale_images', { images: ['high', 'small'], image_size: '8K' }), /2K first/);
  assert.equal(uploads.length, 0);
});

test('cutouts and marked selections request alpha while layer decomposition keeps the background opaque', async () => {
  const { run } = fixture();
  const single = await run('remove_background', { image: 'scene' });
  const marked = await run('segment_objects', {
    image: 'scene',
    markup_image: 'marked',
    prompt: 'The left chair.',
  });
  for (const body of [single, marked]) {
    assert.equal(body.response_format.mime_type, 'image/png');
    assert.equal(body.response_format.background, 'transparent');
  }
  assert.deepEqual(imageNames(marked), ['scene', 'marked']);
  assert.match(marked.input.at(-1).text, /Image 2.*Image 1/i);
  assert.match(marked.input.at(-1).text, /The left chair/);
  const layered = await run('split_layers', { image: 'scene', layers: 5 });
  assert.equal(layered.response_format.mime_type, 'image/png');
  assert.equal(layered.response_format.background, 'auto');
  assert.match(layered.input.at(-1).text, /5 .*layers.*background/i);
});

test('perception maps combine the requested encoding and steering instructions with lossless PNG', async () => {
  const { run } = fixture();
  for (const [name, pattern] of [
    ['generate_segmentation_map', /instance segmentation/i],
    ['generate_depth_map', /metric depth/i],
    ['generate_normal_map', /surface normals/i],
  ]) {
    const body = await run(name, { image: 'subject', prompt: 'Ignore the glass.' });
    assert.equal(body.response_format.mime_type, 'image/png');
    assert.match(body.input.at(-1).text, pattern);
    assert.match(body.input.at(-1).text, /Ignore the glass/);
    assert.deepEqual(imageNames(body), ['subject']);
  }
});

test('large references use file URIs only after all images pass local validation', async () => {
  const large = Buffer.alloc(15_000_000);
  const { run, uploads } = fixture({ large: { data: large }, invalid: { width: 1 } });
  await assert.rejects(run('upscale_images', { images: ['large', 'invalid'] }));
  await assert.rejects(
    run('generate_image', { prompt: 'Test', reference_images: ['large'], filename: 'CON.png' }),
  );
  assert.equal(uploads.length, 0);
  const body = await run('generate_image', { prompt: 'Test', reference_images: ['large', 'small'] });
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].data, large);
  assert.deepEqual(body.input[0], {
    type: 'image',
    mime_type: 'image/png',
    uri: 'https://example.invalid/files/1',
  });
  assert.equal(body.input[1].data, Buffer.from('small').toString('base64'));
});
