import { MODEL } from './google.js';
import { isYouTubeUrl } from './catalog.js';
import { type Workspace, validateFilename, validateMask, validateUpscale } from './storage.js';

export type Args = Record<string, any>;
type Upload = (bytes: Buffer, mime: string) => Promise<{ uri: string }>;
type Media = { mime: string; data: Buffer; role?: 'base_image' | 'mask' };

const maps: Record<string, string> = {
  generate_segmentation_map:
    'Create a pixel-aligned RGB instance segmentation map. Assign each individual target a distinct solid color, all other pixels pure black. No gradients, gaps, outlines or legend.',
  generate_depth_map:
    'Estimate per-pixel monocular metric depth. Encode as a smooth RGB spectrum, using these distances in meters and color anchors: 0 black, .38 dark red, .8 red, 1.28 orange, 1.83 yellow, 2.47 yellow-green, 3.23 green, 4.14 aquamarine, 5.28 cyan, 6.73 sky blue, 8.71 blue, 11.6 violet, 16.5 magenta, 27.4 pink, 50 pale pink, infinity white. Remove texture, lighting and labels.',
  generate_normal_map:
    'Estimate unit surface normals in camera coordinates at each pixel. Axes point right (+X), up (+Y), and toward the viewer (+Z). Encode RGB as 127.5 * (1-nx, 1+ny, 1+nz). Exclude illumination, albedo and labels.',
};

function instruction(name: string, a: Args) {
  let preset = maps[name];
  switch (name) {
    case 'remove_background':
      preset =
        'Extract the main subject as a single transparent RGBA PNG. Preserve original position, scale, fine edges and colors. Remove all background, without a checkerboard or artificial halo.';
      break;
    case 'segment_objects':
      preset =
        'Isolate each requested object into its own full-canvas RGBA image with transparent surroundings. Preserve position and scale. Return images in requested order.' +
        (a.markup_image
          ? ' Image 2 marks targets only. Extract from the clean original Image 1, omitting all marks.'
          : '');
      break;
    case 'split_layers':
      preset =
        'Decompose this image into ' +
        (a.layers ?? '3 to 6') +
        ' separate full-canvas PNG layers in back-to-front order. First reconstruct the opaque background behind removed objects. Then emit one transparent RGBA image per foreground layer at original position and scale. No contact sheet.';
      break;
  }
  return [preset, a.prompt].filter(Boolean).join('\n');
}

export async function prepare(name: string, a: Args, ws: Workspace, upload: Upload): Promise<Args> {
  if (a.filename) validateFilename(a.filename);
  const upscale = name === 'upscale_images';
  const svg = name === 'generate_svg';
  const cutout = name === 'segment_objects' || name === 'remove_background';
  const forcePNG =
    cutout ||
    !!maps[name] ||
    name === 'split_layers' ||
    name === 'edit_masked' ||
    a.background === 'transparent';
  const size = a.image_size ?? (upscale ? '2K' : '1K');
  const media: Media[] = [];
  if (a.image) {
    const base = await ws.readImage(a.image);
    if (name === 'edit_masked') {
      const mask = await ws.readImage(a.mask);
      await validateMask(base, mask);
      media.push({ ...base, role: 'base_image' }, { ...mask, role: 'mask' });
    } else media.push(base);
  }
  if (a.markup_image) media.push(await ws.readImage(a.markup_image));
  for (const path of a.images ?? a.reference_images ?? []) {
    const image = await ws.readImage(path);
    if (upscale) validateUpscale(image, size);
    media.push(image);
  }

  const input: Args[] = [];
  if (a.video) {
    if (isYouTubeUrl(a.video)) input.push({ type: 'video', uri: a.video, mime_type: 'video/mp4' });
    else {
      const video = await ws.readVideo(a.video);
      const { uri } = await upload(video.data, video.mime);
      input.push({ type: 'video', mime_type: video.mime, uri });
    }
  }

  // Leave headroom for base64 expansion, prompts and transport metadata.
  let inlineBudget = 14_000_000;
  for (const { data, mime, role } of media) {
    const item: Args = { type: 'image', mime_type: mime };
    if (role) item.annotations = [{ type: 'image_metadata', reference_type: role }];
    if (data.length > inlineBudget) item.uri = (await upload(data, mime)).uri;
    else {
      item.data = data.toString('base64');
      inlineBudget -= data.length;
    }
    input.push(item);
  }
  const prompt = instruction(name, a);
  if (prompt && !upscale) input.push({ type: 'text', text: prompt });
  const image: Args = { type: 'image', image_size: size };
  if (a.aspect_ratio) image.aspect_ratio = a.aspect_ratio;
  if (cutout) image.background = 'transparent';
  else if (a.background || name === 'split_layers') image.background = a.background ?? 'auto';
  if (forcePNG || a.output_format === 'png') image.mime_type = 'image/png';
  else if (a.output_format === 'jpeg') image.mime_type = 'image/jpeg';

  const config: Args = {};
  if (!upscale) {
    config.thinking_level = a.thinking_level ?? 'medium';
    if (a.include_intermediate) config.thinking_summaries = 'auto';
  }
  if (svg || upscale) config.image_config = { task: svg ? 'svg_layering' : 'upscale' };
  const mixed = a.response_mode === 'image_and_text';
  const body: Args = {
    model: MODEL,
    store: Boolean(a.start_session || a.previous_interaction_id),
    generation_config: config,
    response_format: mixed ? [{ type: 'text' }, image] : image,
  };
  if (input.length) body.input = input;
  if (svg) body.response_modalities = ['text', 'image'];
  if (a.previous_interaction_id) body.previous_interaction_id = a.previous_interaction_id;
  if (a.search && a.search !== 'off') {
    body.tools = [
      {
        type: 'google_search',
        search_types:
          a.search === 'both'
            ? ['web_search', 'image_search']
            : [a.search === 'images' ? 'image_search' : 'web_search'],
      },
    ];
  }
  return body;
}
