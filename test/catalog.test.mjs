import test from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { catalog, parseArgs, ratios, batchTools } from '../dist/catalog.js';

test('all tools publish strict object schemas with parameter help and working examples', () => {
  const names = Object.keys(catalog);
  assert.equal(names.length, 22);
  for (const [name, { schema, example, description }] of Object.entries(catalog)) {
    const json = z.toJSONSchema(schema, { io: 'input' });
    assert.equal(json.type, 'object', name);
    assert.equal(json.additionalProperties, false, name);
    for (const [field, info] of Object.entries(json.properties)) {
      assert.ok(info.description, name + '.' + field);
    }
    assert.ok(description.includes(JSON.stringify(example)), name);
    assert.deepEqual(parseArgs(name, example), example);
    assert.deepEqual(parseArgs('get_capabilities', { tool: name }), { tool: name });
    assert.throws(() => parseArgs(name, { ...example, unknownOption: 42 }));
  }
  assert.throws(() => parseArgs('constructor', {}), /Unknown tool/);
});

test('creative options cover all sizes, ratios, backgrounds and mixed outputs', () => {
  assert.equal(new Set(ratios).size, 14);
  for (const aspect_ratio of ratios) {
    for (const image_size of ['1K', '2K', '4K', '8K']) {
      parseArgs('generate_image', { prompt: 'Landscape', aspect_ratio, image_size });
    }
  }
  for (const background of ['auto', 'transparent', 'opaque']) {
    for (const response_mode of ['image', 'image_and_text']) {
      parseArgs('edit_image', { image: 'scene.png', prompt: 'Crop', background, response_mode });
    }
  }
  const create = (options) => parseArgs('generate_image', { prompt: 'test', ...options });
  create({ reference_images: Array(14).fill('a.png') });
  assert.throws(() => create({ reference_images: Array(15).fill('a.png') }));
  assert.throws(() =>
    parseArgs('edit_image', {
      image: 'base.png',
      prompt: 'Edit',
      reference_images: Array(14).fill('b.png'),
    }),
  );
  for (const invalid of [
    { background: 'transparent', output_format: 'jpeg' },
    { image_size: '512px' },
    { aspect_ratio: '32:9' },
    { thinking_level: 'low' },
    { prompt: ' \n' },
    { filename: '../secret.png' },
    { filename: 'file:stream' },
    { max_output_tokens: 100 },
  ])
    assert.throws(() => create(invalid));
});

test('search cannot save interaction state or intermediate material', () => {
  for (const search of ['web', 'images', 'both']) {
    const args = { prompt: "Illustrate today's weather.", search };
    parseArgs('generate_image', args);
    assert.throws(() => parseArgs('generate_image', { ...args, start_session: true }), /Search/);
    assert.throws(() => parseArgs('generate_image', { ...args, include_intermediate: true }), /Search/);
    assert.throws(() => parseArgs('continue_edit', { ...args, previous_interaction_id: 'abc' }));
  }
});

test('upscale, SVG, layers and sessions each accept only compatible controls', () => {
  const upscale = (args) => parseArgs('upscale_images', args);
  upscale({ previous_interaction_id: 'abc', image_size: '8K' });
  upscale({ images: Array(14).fill('file.jpg') });
  for (const invalid of [
    {},
    { images: [] },
    { images: Array(15).fill('base.png') },
    { images: ['a.jpg'], previous_interaction_id: 'abc' },
    ...['aspect_ratio', 'thinking_level', 'search', 'prompt'].map((key) => ({
      images: ['a.jpg'],
      [key]: 'x',
    })),
  ])
    assert.throws(() => upscale(invalid));
  assert.throws(() => parseArgs('generate_svg', { prompt: 'Bird', start_session: true }));
  assert.throws(() => parseArgs('generate_svg', { prompt: 'Bird', search: 'web' }));
  for (const layers of [2, 4.5, 7])
    assert.throws(() => parseArgs('split_layers', { image: 'a.png', layers }));
  assert.throws(() => parseArgs('edit_masked', { image: 'base.png', prompt: 'Remove chair' }));
  for (const interaction_id of ['..', 'a/b', 'abc?filter=x']) {
    assert.throws(() => parseArgs('delete_interaction', { interaction_id }));
  }
});

test('video accepts local paths or HTTPS YouTube references', () => {
  const check = (video) => parseArgs('generate_from_video', { video, prompt: 'Draw a thumbnail' });
  for (const valid of [
    'C:\\media\\test.mp4',
    'clip.webm',
    'https://youtu.be/abcd',
    'https://www.youtube.com/watch?v=abcd',
  ]) {
    check(valid);
  }
  for (const invalid of [
    'http://youtube.com/watch?v=abcd',
    'file:///test.mp4',
    'https://youtube.com.evil.example/video',
  ]) {
    assert.throws(() => check(invalid));
  }
});

test('batch validation applies the actual target schema before submission', () => {
  const json = z.toJSONSchema(catalog.batch_submit.schema, { io: 'input' });
  const request = json.properties.requests.items;
  assert.equal(request.additionalProperties, false);
  assert.equal(request.properties.arguments.type, 'object');
  assert.deepEqual(request.properties.arguments.additionalProperties, {});
  const submit = (requests) => parseArgs('batch_submit', { requests });
  const items = batchTools.map((tool) => {
    const { start_session, ...args } = catalog[tool].example;
    return { key: tool, tool, arguments: args };
  });
  assert.deepEqual(submit(items).requests, items);
  assert.throws(() => submit([items[0], items[0]]), /Duplicate/);
  assert.throws(() => submit([{ key: 'a', tool: 'batch_submit', arguments: {} }]));
  for (const invalid of [
    { search: 'images' },
    { start_session: true },
    { include_intermediate: true },
    { preview: false },
    { output_dir: 'example' },
    { background: 'transparent', output_format: 'jpeg' },
    { prompt: '' },
  ]) {
    assert.throws(
      () => submit([{ key: 'cover', tool: 'generate_image', arguments: { prompt: 'Sunrise', ...invalid } }]),
      /Batch item cover/,
    );
  }
  assert.throws(() => parseArgs('batch_cancel', { batch_id: 'batches/a:cancel' }));
});
