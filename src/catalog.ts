import { z } from 'zod';

export const ratios = [
  '1:1',
  '1:4',
  '1:8',
  '2:3',
  '3:2',
  '3:4',
  '4:1',
  '4:3',
  '4:5',
  '5:4',
  '8:1',
  '9:16',
  '16:9',
  '21:9',
] as const;
export const topics = ['product', 'marketing', 'illustration', 'icons', 'ui', '3d', 'editing'] as const;
export const batchTools = [
  'generate_image',
  'edit_image',
  'edit_masked',
  'generate_from_video',
  'generate_svg',
  'upscale_images',
  'remove_background',
  'segment_objects',
  'split_layers',
  'generate_segmentation_map',
  'generate_depth_map',
  'generate_normal_map',
] as const;
const toolNames = [
  ...batchTools,
  'continue_edit',
  'delete_interaction',
  'batch_submit',
  'batch_list',
  'batch_status',
  'batch_collect',
  'batch_cancel',
  'get_capabilities',
  'get_prompt_guide',
  'check_status',
] as const;

interface Tool {
  description: string;
  schema: z.ZodObject<any>;
  example: Record<string, unknown>;
}

function tool(description: string, fields: z.ZodRawShape, example: Tool['example']): Tool {
  return {
    description: description + ' Example ' + JSON.stringify(example),
    schema: z.strictObject(fields),
    example,
  };
}

function render(description: string, fields: z.ZodRawShape, example: Tool['example']): Tool {
  return tool(
    description + ' Sends inputs to paid Gemini. Returns project files, metadata and an optional thumbnail.',
    { ...fields, ...output },
    example,
  );
}

const text = z.string().regex(/\S/, 'Must contain non-whitespace characters.');
const path = text.refine((value) => !value.includes('\0'), 'Invalid path.');
const image = path.describe('Local source image inside an allowed project. Use a relative or absolute path.');
const prompt = text.describe('Describe the subject, layout, style and exact wording of any visible text.');
const references = (max = 14) =>
  z
    .array(path)
    .max(max)
    .optional()
    .describe(
      'Ordered project image paths (up to ' +
        max +
        "). Explain each reference's role in the prompt. " +
        'Best fidelity for up to 10 objects and 4 characters across the workflow.',
    );
const image_size = z
  .enum(['1K', '2K', '4K', '8K'])
  .optional()
  .describe(
    'Target pixel area tier, default 1K. Larger tiers cost more. The aspect ratio determines actual dimensions.',
  );
const aspect_ratio = z.enum(ratios).optional().describe('Width to height. Omit for model-selected framing.');
const output_format = z
  .enum(['auto', 'png', 'jpeg'])
  .optional()
  .describe('Default auto typically gives JPEG for opaque images. Choose png for lossless output or alpha.');
const previous_interaction_id = z
  .string()
  .regex(/^[^/?#\\\s]+$/, 'Use a Gemini interaction ID without a URL or path.')
  .refine((id) => id !== '.' && id !== '..', 'Invalid interaction ID.')
  .describe('ID from a stored Gemini interaction. A file path cannot restore a session.');
const batch_id = z
  .string()
  .regex(/^(?:batches\/)?[A-Za-z0-9_-]+$/, 'Use the batch name, e.g. batches/123456.')
  .describe('Job name returned by batch_submit or batch_list, e.g. batches/123456.');
const destination = {
  output_dir: path
    .optional()
    .describe('Directory inside an allowed project. Defaults to generated/nano-banana/YYYY-MM-DD.'),
  preview: z
    .boolean()
    .optional()
    .describe('Return a thumbnail up to 768 px in MCP, default true. Full files stay on disk.'),
};
const output = {
  ...destination,
  filename: z
    .string()
    .regex(/^[^<>:"/\\|?*\u0000-\u001f]+$/, 'Use a single file name. Set the folder with output_dir.')
    .refine((value) => !/[. ]$/.test(value), 'Do not end a file name with a dot or space.')
    .optional()
    .describe('Optional file name, e.g. poster.png. The server avoids overwriting existing files.'),
};
const session = {
  start_session: z
    .boolean()
    .optional()
    .describe(
      'Set true to store this interaction at Google and receive an ID for continue_edit. Default false.',
    ),
};
const quality = {
  image_size,
  thinking_level: z
    .enum(['minimal', 'medium', 'high'])
    .optional()
    .describe('Default medium. Choose minimal for speed or high for dense layouts and complex selections.'),
  include_intermediate: z
    .boolean()
    .optional()
    .describe(
      'Include any intermediate summaries or draft images provided by Gemini separately. Default false.',
    ),
};
const imageOptions = {
  ...quality,
  aspect_ratio,
  output_format,
  background: z
    .enum(['auto', 'transparent', 'opaque'])
    .optional()
    .describe(
      'Default auto follows the prompt and input alpha. Transparent requires PNG. Opaque removes alpha.',
    ),
  response_mode: z
    .enum(['image', 'image_and_text'])
    .optional()
    .describe(
      'Default image returns visuals only. Choose image_and_text for ordered images and accompanying text.',
    ),
};
const creative = {
  ...imageOptions,
  ...session,
  search: z
    .enum(['off', 'web', 'images', 'both'])
    .optional()
    .describe(
      'Default off. Google grounding may incur search fees. View the result and suggestions in the local viewer ' +
        'and manually save individual results. Incompatible with sessions, intermediate output and batches.',
    ),
};
const mapOptions = {
  image,
  prompt: text
    .optional()
    .describe('Optional instructions to resolve ambiguous surfaces, objects or geometry.'),
  ...quality,
  ...session,
};
const request = z.strictObject({
  key: z
    .string()
    .regex(/^[A-Za-z0-9_-]+$/, 'Use letters, digits, hyphens or underscores.')
    .describe('Unique key to match results to this request even when they arrive out of order.'),
  tool: z.enum(batchTools).describe('Single-turn image operation. Use get_capabilities for its arguments.'),
  arguments: z
    .record(z.string(), z.unknown())
    .describe(
      'Inputs for that tool. Omit sessions, search, intermediate results, output_dir and preview. Set the folder at collection.',
    ),
});

export const catalog: Record<string, Tool> = {
  generate_image: render(
    'Create a raster image from text, optionally combining visual references. For changes to one existing image use edit_image.',
    { prompt, reference_images: references(), ...creative },
    {
      prompt: 'Studio photograph of a cobalt glass vase, soft side light.',
      aspect_ratio: '4:5',
      image_size: '2K',
    },
  ),

  edit_image: render(
    'Change style, text or content in a source image. Name what should stay unchanged. Choose edit_masked for exact boundaries.',
    {
      image,
      prompt: text.describe('What to change and what to preserve in the first image.'),
      reference_images: references(13),
      ...creative,
    },
    {
      image: 'vase.png',
      prompt: 'Change the glaze to jade green. Preserve shape and framing.',
      start_session: true,
    },
  ),

  edit_masked: render(
    'Restrict edits to white pixels of a PNG mask. Black pixels stay unchanged. Use a 512×512 through 2K base within 8:1.',
    {
      image,
      mask: path.describe(
        'Binary PNG matching the EXIF-oriented base dimensions. Include at least one white pixel.',
      ),
      prompt: text.describe('Replacement or change inside the white area.'),
      ...quality,
      ...session,
    },
    { image: 'room.jpg', mask: 'chair-mask.png', prompt: 'Replace the chair with a small oak bench.' },
  ),

  generate_from_video: render(
    'Create a still poster, thumbnail or illustration from a video. Local video is uploaded to Google.',
    {
      video: path.describe(
        'Local project video such as MP4, MOV or WebM, or a public HTTPS YouTube video URL.',
      ),
      prompt: text.describe('Describe which scene or theme to capture and how the still image should look.'),
      reference_images: references(),
      ...creative,
    },
    {
      video: 'walk.mp4',
      prompt: 'Make a travel poster featuring the bridge at sunset.',
      aspect_ratio: '2:3',
    },
  ),

  generate_svg: render(
    'Generate an editable layered SVG with text and groups plus a flattened PNG preview. Single turn, without search.',
    { prompt, reference_images: references(), aspect_ratio, ...quality },
    { prompt: "Two-tone geometric concert poster with the editable title 'BLUE HOUR'.", aspect_ratio: '3:4' },
  ),

  upscale_images: render(
    'Enlarge images in input order without reframing. Supply images OR a stored turn. For small inputs upscale to 2K before 8K.',
    {
      images: z
        .array(path)
        .min(1)
        .max(14)
        .optional()
        .describe('One to fourteen project images. Omit when using a stored turn.'),
      previous_interaction_id: previous_interaction_id
        .optional()
        .describe('Upscale images from this stored turn instead of files.'),
      image_size: z
        .enum(['2K', '4K', '8K'])
        .optional()
        .describe('Target tier, default 2K. 8K requires at least a 2K-tier input.'),
      output_format,
      ...session,
    },
    { images: ['vase.png'], image_size: '4K' },
  ),

  remove_background: render(
    'Isolate the main subject on a transparent RGBA PNG. For individual objects in a busy scene use segment_objects.',
    {
      image,
      prompt: text.optional().describe('Optional edge or subject guidance, such as keeping fine hair.'),
      ...quality,
      ...session,
    },
    { image: 'product.jpg', prompt: 'Keep both shoelaces and the metal eyelets.' },
  ),

  segment_objects: render(
    'Extract specific subjects as transparent PNGs. For a dense color label map use generate_segmentation_map.',
    {
      image,
      prompt: text.describe('List target objects in order, one cutout per target.'),
      markup_image: path
        .optional()
        .describe('Optional marked copy of the clean image with target outlines or arrows.'),
      ...quality,
      ...session,
    },
    { image: 'shelf.jpg', markup_image: 'shelf-marked.png', prompt: 'Extract each circled cup separately.' },
  ),

  split_layers: render(
    'Separate a scene into full-canvas PNG layers, reconstructed background first and transparent foregrounds above it.',
    {
      image,
      layers: z
        .number()
        .int()
        .min(3)
        .max(6)
        .optional()
        .describe('Requested total layer count including background, 3 to 6.'),
      prompt: text.optional().describe('Optional grouping and stacking instructions, back to front.'),
      ...quality,
      ...session,
    },
    { image: 'poster.png', layers: 3, prompt: 'Separate the paper background, bouquet and title.' },
  ),

  generate_segmentation_map: render(
    'Create a lossless PNG label map with a distinct flat color for each instance. For cutouts use segment_objects.',
    mapOptions,
    { image: 'garden.jpg', prompt: 'Give each tulip a distinct color.', thinking_level: 'high' },
  ),

  generate_depth_map: render(
    'Estimate metric depth as an RGB PNG. Describe how to handle glass and reflections. Distances are estimates.',
    mapOptions,
    { image: 'window.jpg', prompt: 'Use the scene behind the glass.' },
  ),

  generate_normal_map: render(
    'Estimate camera-space 3D surface normals encoded in RGB PNG. Use depth maps for distance.',
    mapOptions,
    { image: 'fabric.png', prompt: 'Capture folds and ignore the printed design.' },
  ),

  continue_edit: render(
    'Refine a saved Gemini session. Use the latest interaction ID and repeat desired output settings. For expired IDs use edit_image.',
    {
      previous_interaction_id,
      prompt: text.describe('Describe the next change relative to the stored turn.'),
      reference_images: references(),
      ...imageOptions,
    },
    { previous_interaction_id: 'interaction-id', prompt: 'Keep the composition and soften the shadows.' },
  ),

  delete_interaction: tool(
    'Permanently delete one stored Gemini interaction by ID. Returns deletion status. Local files remain available.',
    { interaction_id: previous_interaction_id.describe('Exact Gemini interaction ID to delete.') },
    { interaction_id: 'interaction-id' },
  ),

  batch_submit: tool(
    'Submit paid asynchronous Gemini jobs for independent images. Returns a batch ID for batch_status and batch_collect.',
    {
      requests: z
        .array(request)
        .min(1)
        .describe('One or more independent image operations, each with a unique key.'),
      display_name: text.optional().describe('Optional human-readable job name for batch_list.'),
    },
    { requests: [{ key: 'cover', tool: 'generate_image', arguments: { prompt: 'A moonlit lake.' } }] },
  ),

  batch_list: tool(
    'List Gemini batch jobs and states. Use the next page token to retrieve more results.',
    {
      page_size: z
        .number()
        .int()
        .positive()
        .optional()
        .describe('Requested maximum jobs in this page, default 20.'),
      page_token: text
        .optional()
        .describe('Continuation token from the previous page. Omit for the first page.'),
    },
    { page_size: 10 },
  ),

  batch_status: tool(
    'Check one Google batch job without downloading files. Use batch_collect after completion.',
    { batch_id },
    { batch_id: 'batches/123456' },
  ),

  batch_collect: tool(
    'Download completed Gemini batch results to the project. Check per-request files and errors before retrying failed items.',
    { batch_id, ...destination },
    { batch_id: 'batches/123456', output_dir: 'covers' },
  ),

  batch_cancel: tool(
    'Request cancellation of a pending or running Google batch. Check final state with batch_status. Completed work may incur charges.',
    { batch_id },
    { batch_id: 'batches/123456' },
  ),

  get_capabilities: tool(
    'Inspect local tool documentation, options, constraints and examples before choosing parameters. No API key required.',
    { tool: z.enum(toolNames).optional().describe('Tool to inspect. Omit for a catalog overview.') },
    { tool: 'edit_masked' },
  ),

  get_prompt_guide: tool(
    'Get local prompt-writing techniques and templates by use case. No API key required.',
    { topic: z.enum(topics).optional().describe('Creative use case. Omit to explore all topics.') },
    { topic: 'product' },
  ),

  check_status: tool(
    'Check local project access and key configuration. Optionally probe Google model access without generating images.',
    {
      check_api: z
        .boolean()
        .optional()
        .describe('Contact Google for model metadata. Default false runs only local checks.'),
    },
    { check_api: false },
  ),
} satisfies Record<(typeof toolNames)[number], Tool>;

export function isYouTubeUrl(value: string): boolean {
  if (!/^(?:https?:|[a-z][\w+.-]*:\/\/)/i.test(value)) return false;
  const url = URL.parse(value);
  if (
    !url ||
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    !/^(?:youtu\.be|(?:www\.|m\.)?youtube\.com)$/.test(url.hostname)
  ) {
    throw new Error('Use a local project video or a public HTTPS YouTube link.');
  }
  return true;
}

// Keep tool schemas as plain objects for MCP discovery. Validate relationships here
// so the same constraints apply to direct requests and each item in a batch.
export function parseArgs(name: string, input: unknown): Record<string, any> {
  if (!Object.hasOwn(catalog, name)) throw new Error('Unknown tool. Use get_capabilities to list tools.');
  const parsed = catalog[name].schema.safeParse(input);
  if (!parsed.success) {
    throw new Error(
      parsed.error.issues.map((issue) => [name, ...issue.path].join('.') + ' — ' + issue.message).join('\n'),
    );
  }
  const args: Record<string, any> = parsed.data;
  if (args.background === 'transparent' && args.output_format === 'jpeg') {
    throw new Error('Transparent output requires PNG. Choose output_format png or auto.');
  }
  if (args.search && args.search !== 'off' && (args.start_session || args.include_intermediate)) {
    throw new Error('Search is view-only. Omit start_session and include_intermediate or set search to off.');
  }
  if (name === 'upscale_images' && Boolean(args.images) === Boolean(args.previous_interaction_id)) {
    throw new Error('Supply exactly one of images or previous_interaction_id for upscaling.');
  }
  if (name === 'generate_from_video') isYouTubeUrl(args.video);
  if (name === 'batch_submit') {
    const keys = new Set<string>();
    for (const item of args.requests) {
      if (keys.has(item.key))
        throw new Error('Duplicate batch key ' + item.key + '. Use unique request keys.');
      keys.add(item.key);
      try {
        const requestArgs = parseArgs(item.tool, item.arguments);
        if (
          requestArgs.previous_interaction_id ||
          requestArgs.start_session ||
          requestArgs.include_intermediate ||
          requestArgs.output_dir ||
          requestArgs.preview !== undefined ||
          (requestArgs.search && requestArgs.search !== 'off')
        ) {
          throw new Error(
            'Omit sessions, intermediate results, search, output_dir and preview in batch requests.',
          );
        }
        item.arguments = requestArgs;
      } catch (error) {
        throw new Error(
          'Batch item ' + item.key + ' — ' + (error instanceof Error ? error.message : String(error)),
        );
      }
    }
  }
  return args;
}
