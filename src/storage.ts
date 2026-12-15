import { access, constants, lstat, mkdir, open, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

type Size = { width: number; height: number };
type Media = { data: Buffer; mime: string };
type InputImage = Media & Size;
type Thumbnail = { type: 'image'; data: string; mimeType: string };
type Artifact = { path: string; mime: string; bytes: number; has_alpha?: boolean } & Partial<Size>;

const videoTypes = new Map(
  Object.entries({
    mp4: 'video/mp4',
    mpeg: 'video/mpeg',
    mov: 'video/mov',
    avi: 'video/avi',
    flv: 'video/x-flv',
    mpg: 'video/mpg',
    webm: 'video/webm',
    wmv: 'video/wmv',
    '3gpp': 'video/3gpp',
    '3gp': 'video/3gpp',
  }),
);
const extensions = new Map(
  Object.entries({
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/webp': 'webp',
    'image/svg+xml': 'svg',
  }),
);

// Check each component, including Windows reserved names and alternate streams.
function validateComponent(name: string): void {
  const device = /^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|(?:com|lpt)[\d¹²³]) *(\.|$)/i;
  if (
    !name ||
    /[\x00-\x1f<>:"/\\|?*]|[. ]$/.test(name) ||
    device.test(name) ||
    name.length > 255 ||
    (process.platform !== 'win32' && Buffer.byteLength(name) > 255)
  ) {
    throw new Error(
      'Invalid local filename. Use a single filename without device names or special characters.',
    );
  }
}

function outputStem(name: string): string {
  return name.replace(/\.(?:png|jpe?g|webp|svg)$/i, '');
}

export function validateFilename(name: string): void {
  validateComponent(name);
  const stem = outputStem(name);
  validateComponent(stem);
  // Reserve space for an output extension, a version and a multi-image suffix.
  validateComponent(stem + '-0000-v0000.webp');
}

function checkPath(value: string) {
  if (
    !value ||
    /^[\\/]{2}/.test(value) ||
    (process.platform === 'win32' && /^(?:[\\/]|[a-z]:(?![\\/]))/i.test(value))
  ) {
    throw new Error('Use a project path on a local disk, without UNC or device prefixes.');
  }
  const tail = value.slice(path.parse(value).root.length);
  for (const part of tail.split(/[\\/]/)) {
    if (part && part !== '.' && part !== '..') validateComponent(part);
  }
}

function rasterImage(data: Buffer) {
  // Keep vector documents away from the raster decoders and thumbnail pipeline.
  const bytes = data.toString('latin1', 0, 12);
  if (
    !bytes.startsWith('\x89PNG\r\n\x1a\n') &&
    !bytes.startsWith('\xff\xd8\xff') &&
    !(bytes.startsWith('RIFF') && bytes.endsWith('WEBP')) &&
    bytes.slice(4, 8) !== 'ftyp'
  ) {
    throw new Error('Expected PNG, JPEG, WebP, HEIC or HEIF input.');
  }
  return sharp(data);
}

function contains(root: string, value: string) {
  const rel = path.relative(root, value);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
}

export async function openWorkspace(roots: string[]): Promise<Workspace> {
  if (!roots.length) throw new Error('No project roots. Configure a local workspace before using files.');
  const dirs = await Promise.all(
    roots.map(async (root) => {
      checkPath(root);
      if (!path.isAbsolute(root)) throw new Error('Project roots must be absolute.');
      const dir = await realpath(root);
      checkPath(dir);
      if (!(await stat(dir)).isDirectory()) throw new Error('A project root must be a directory.');
      return dir;
    }),
  );
  return new Workspace([...new Set(dirs)]);
}

export class Workspace {
  constructor(readonly roots: string[]) {}

  // Walk before creating each directory. A single recursive mkdir followed by
  // a containment check could already have created a directory via a junction.
  private async resolve(value: string, directory: boolean): Promise<string> {
    checkPath(value);
    const target = path.resolve(this.roots[0], value);
    const root = this.roots.find((r) => contains(r, target));
    if (!root) throw new Error('Path is outside the configured project roots.');
    let current = root;
    for (const part of path.relative(root, target).split(path.sep).filter(Boolean)) {
      current = path.join(current, part);
      if (directory) {
        try {
          await mkdir(current);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        }
      }
      const info = await lstat(current);
      if (info.isSymbolicLink() || !contains(root, await realpath(current))) {
        throw new Error('Project paths may not traverse symbolic links or junctions.');
      }
      if ((directory || current !== target) && !info.isDirectory()) {
        throw new Error('Expected a directory inside the project.');
      }
    }
    return current;
  }

  private async read(value: string) {
    const file = await this.resolve(value, false);
    if (!(await lstat(file)).isFile()) throw new Error('Expected a regular media file.');
    const handle = await open(file, 'r');
    try {
      const info = await handle.stat();
      if (!info.isFile() || !info.size || info.size > 2_000_000_000) {
        throw new Error('Provide a non-empty media file no larger than 2 GB.');
      }
      return await handle.readFile();
    } finally {
      await handle.close();
    }
  }

  async readImage(value: string): Promise<InputImage> {
    const data = await this.read(value);
    const info = await rasterImage(data).metadata();
    const { width, height } = info.autoOrient;
    if (['png', 'jpeg', 'webp'].includes(info.format)) {
      return { data, mime: 'image/' + info.format, width, height };
    }
    if (info.format === 'heif' && info.compression !== 'av1') {
      const mime = path.extname(value).toLowerCase() === '.heif' ? 'image/heif' : 'image/heic';
      return { data, mime, width, height };
    }
    throw new Error('Expected PNG, JPEG, WebP, HEIC or HEIF input.');
  }

  async readVideo(value: string): Promise<Media> {
    const mime = videoTypes.get(path.extname(value).slice(1).toLowerCase());
    if (!mime) throw new Error('Unsupported video extension. Try MP4, MOV or WebM.');
    return { data: await this.read(value), mime };
  }

  async outputDir(value?: string): Promise<string> {
    const now = new Date();
    const date = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    const dir = await this.resolve(value ?? path.join('generated', 'nano-banana', date), true);
    await access(dir, constants.W_OK);
    return dir;
  }

  async save(
    dir: string,
    filenameStem: string,
    mime: string,
    data: Buffer,
    preview: boolean,
  ): Promise<{ file: Artifact; thumbnail?: Thumbnail }> {
    validateFilename(filenameStem);
    const ext = extensions.get(mime);
    if (!ext || !data.length) throw new Error('Expected a non-empty image from Gemini.');
    const stem = outputStem(filenameStem);
    const output = await this.resolve(dir, true);

    // Never render SVG input. Gemini supplies its own separate PNG preview.
    let dimensions: Partial<Size> & { has_alpha?: boolean } = {};
    let thumbnail: Thumbnail | undefined;
    if (ext !== 'svg') {
      const image = rasterImage(data);
      const info = await image.metadata();
      if ('image/' + info.format !== mime)
        throw new Error('Image content does not match the reported MIME type.');
      dimensions = { ...info.autoOrient, has_alpha: info.hasAlpha };
      if (preview) {
        const small = image.autoOrient().resize(768, 768, { fit: 'inside', withoutEnlargement: true });
        const bytes = await (
          info.hasAlpha ? small.png({ palette: true }) : small.jpeg({ quality: 82 })
        ).toBuffer();
        thumbnail = {
          type: 'image',
          data: bytes.toString('base64'),
          mimeType: info.hasAlpha ? 'image/png' : 'image/jpeg',
        };
      }
    }

    for (let version = 1; ; version++) {
      const name = stem + (version === 1 ? '' : '-v' + version) + '.' + ext;
      validateComponent(name);
      const destination = path.join(output, name);
      try {
        await writeFile(destination, data, { flag: 'wx' });
        return { file: { path: destination, mime, bytes: data.length, ...dimensions }, thumbnail };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    }
  }
}

function patches({ width, height }: Size) {
  return Math.ceil(width / 32) * Math.ceil(height / 32);
}

function validAspectRatio({ width, height }: Size) {
  return width <= 8 * height && height <= 8 * width;
}

export async function validateMask(base: Size, mask: InputImage): Promise<void> {
  if (mask.mime !== 'image/png' || base.width !== mask.width || base.height !== mask.height) {
    throw new Error('Provide a PNG mask matching the base image dimensions after EXIF orientation.');
  }
  if (Math.min(base.width, base.height) < 512 || patches(base) > 4096 || !validAspectRatio(base)) {
    throw new Error(
      'The mask base must fit 512x512 through the 2K patch budget and an aspect ratio of 1:8 to 8:1.',
    );
  }
  const pixels = await rasterImage(mask.data).removeAlpha().greyscale().raw().toBuffer();
  if (!pixels.some((value) => value > 127)) {
    throw new Error('The PNG mask needs at least one editable white pixel (value > 127).');
  }
}

export function validateUpscale(image: Size, target: string): void {
  const { width, height } = image;
  if (!['2K', '4K', '8K'].includes(target)) throw new Error('Upscale target must be 2K, 4K or 8K.');
  if (
    Math.min(width, height) < 16 ||
    Math.max(width, height) > 16384 ||
    width * height > 8192 ** 2 ||
    !validAspectRatio(image)
  ) {
    throw new Error('Upscale requires 16–16384 px per side, at most 8192² pixels and a ratio of 1:8 to 8:1.');
  }
  if (target === '8K' && patches(image) <= 2048 && Math.max(width, height) < 4096) {
    throw new Error('8K requires a 2K-tier input. Upscale to 2K first.');
  }
}
