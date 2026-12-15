import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { openWorkspace, validateFilename, validateMask, validateUpscale } from '../dist/storage.js';

async function fixture(t) {
  const tmp = await realpath(os.tmpdir());
  const dir = await mkdtemp(path.join(tmp, 'banana-storage-'));
  t.after(async () => {
    assert.equal(path.dirname(await realpath(dir)), tmp);
    await rm(dir, { recursive: true, force: true });
  });
  const root = path.join(dir, 'project');
  const outside = path.join(dir, 'project-other');
  await Promise.all([mkdir(root), mkdir(outside)]);
  const ws = await openWorkspace([root]);
  return { ws, root, outside };
}

function raster(width, height, background = 'white') {
  return sharp({ create: { width, height, channels: 4, background } });
}

test('each path stays in a configured root, including before directory creation', async (t) => {
  const { ws, root, outside } = await fixture(t);
  await assert.rejects(openWorkspace([]), /roots/);
  await assert.rejects(openWorkspace(['.']), /absolute/);
  await assert.rejects(ws.outputDir(path.join(outside, 'new')), /outside/);
  await assert.rejects(ws.readVideo('../project-other/movie.mp4'), /outside/);
  await assert.rejects(ws.outputDir('\\\\server\\share'), /UNC/);
  await assert.rejects(ws.outputDir('\\\\?\\C:\\folder'), /UNC/);
  for (const name of [
    '',
    '.',
    '..',
    'con',
    'NUL.jpg',
    'COM1.png',
    'Lpt9',
    'x:stream',
    'a.',
    'a ',
    'a/b',
    'a\\b',
  ]) {
    assert.throws(() => validateFilename(name), /filename/);
  }
  await symlink(outside, path.join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(ws.outputDir('linked/new'), /symbolic links|junctions/);
  await assert.rejects(ws.readImage('linked/test.png'), /symbolic links|junctions/);
  assert.deepEqual(await readdir(outside), []);
  const dual = await openWorkspace([root, outside]);
  assert.equal(await dual.outputDir(path.join(outside, 'ok')), path.join(outside, 'ok'));
});

test('media preserves original bytes and uses post-EXIF dimensions', async (t) => {
  const { ws, root } = await fixture(t);
  const jpeg = await raster(512, 640).withMetadata({ orientation: 6 }).jpeg().toBuffer();
  await writeFile(path.join(root, 'photo.jpg'), jpeg);
  const image = await ws.readImage('photo.jpg');
  assert.deepEqual(image, { width: 640, height: 512, data: jpeg, mime: 'image/jpeg' });
  await writeFile(path.join(root, 'example.WEBM'), 'video');
  assert.deepEqual(await ws.readVideo('example.WEBM'), { data: Buffer.from('video'), mime: 'video/webm' });
  await assert.rejects(ws.readVideo('photo.jpg'), /Unsupported video/);
});

test('the original, versioned filenames and previews are independent', async (t) => {
  const { ws } = await fixture(t);
  const dir = await ws.outputDir();
  assert.match(dir, /generated[\\/]nano-banana[\\/]\d{4}-\d\d-\d\d$/);
  const png = await raster(1536, 768, 'transparent').png().toBuffer();
  const [a, b] = await Promise.all([
    ws.save(dir, 'image.jpg', 'image/png', png, true),
    ws.save(dir, 'image', 'image/png', png, false),
  ]);
  assert.deepEqual((await readdir(dir)).sort(), ['image-v2.png', 'image.png']);
  assert.deepEqual(await readFile(a.file.path), png);
  assert.equal(a.file.width, 1536);
  assert.equal(a.file.bytes, png.length);
  assert.equal(a.thumbnail.mimeType, 'image/png');
  const thumb = await sharp(Buffer.from(a.thumbnail.data, 'base64')).metadata();
  assert.equal(thumb.width, 768);
  assert.equal(thumb.height, 384);
  assert.equal(b.thumbnail, undefined);
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><g/></svg>');
  const result = await ws.save(dir, 'vector.png', 'image/svg+xml', svg, true);
  assert.deepEqual(await readFile(path.join(dir, 'vector.svg')), svg);
  assert.equal(result.thumbnail, undefined);
  await assert.rejects(ws.save(dir, '../outside', 'image/png', png, false), /filename/);
  await assert.rejects(ws.save(dir, 'fake', 'image/jpeg', png, false), /MIME/);
});

test('binary PNG masks must match size and contain editable pixels', async () => {
  const base = { width: 640, height: 512 };
  const mask = { ...base, data: await raster(640, 512).png().toBuffer(), mime: 'image/png' };
  await validateMask(base, mask);
  await assert.rejects(validateMask(base, { ...mask, mime: 'image/jpeg' }), /PNG/);
  await assert.rejects(validateMask({ width: 512, height: 640 }, mask), /EXIF/);
  await assert.rejects(
    validateMask(base, { ...mask, data: await raster(640, 512, 'black').png().toBuffer() }),
    /white/,
  );
  const over = { width: 4096, height: 4096 };
  await assert.rejects(validateMask(over, { ...mask, ...over }), /budget/);
});

test('upscale handles patch and long-side boundaries', () => {
  assert.throws(() => validateUpscale({ width: 1024, height: 1024 }, '8K'), /2K first/);
  assert.throws(() => validateUpscale({ width: 15, height: 20 }, '2K'), /16/);
  assert.throws(() => validateUpscale({ width: 1920, height: 120 }, '4K'), /ratio/);
  assert.throws(() => validateUpscale({ width: 8192, height: 8193 }, '4K'), /8192/);
  validateUpscale({ width: 4096, height: 512 }, '8K');
  validateUpscale({ width: 2048, height: 2048 }, '8K');
  validateUpscale({ width: 16, height: 16 }, '2K');
});
