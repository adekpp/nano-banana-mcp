import { z } from 'zod';
import { catalog, ratios, batchTools, topics } from './catalog.js';

const guide: Record<(typeof topics)[number], { tool: string; template: string; tip: string }> = {
  product: {
    tool: 'generate_image',
    template:
      'A studio photo of [product]. Use image 1 for shape and label, image 2 for lighting. [Surface], [angle], [lens], [softbox direction]. Keep the label “[copy]” legible.',
    tip: 'Use edit_image to preserve the original product and change only its setting.',
  },
  marketing: {
    tool: 'generate_image',
    template:
      'Create a [ratio] campaign poster for [audience]. [Subject] in the lower third, [palette], [lighting]. Headline exactly “[text]”. Keep [area] empty for the CTA.',
    tip: 'Use generate_svg for separately editable headings and geometric elements.',
  },
  illustration: {
    tool: 'generate_image',
    template:
      'Illustrate [character] doing [action] in [setting], using [medium], [palette] and [composition]. Preserve the outfit and silhouette from reference 1.',
    tip: 'Set start_session on the first turn and reuse the newest interaction ID for revisions.',
  },
  icons: {
    tool: 'generate_image',
    template:
      'A single [subject] app icon in [style]. Centered, uniform stroke, optical padding, no lettering. Crisp silhouette on a transparent background.',
    tip: 'Choose 1:1, background transparent and output_format png. For live vector groups use generate_svg.',
  },
  ui: {
    tool: 'generate_svg',
    template:
      'Design an editable [screen] for [audience] at [ratio]. Group the navbar, content and controls separately. Use live text for “[labels]”. [Spacing], [palette].',
    tip: 'Check typography and groups in the SVG. Use its companion PNG to evaluate appearance.',
  },
  '3d': {
    tool: 'generate_normal_map',
    template:
      'Estimate geometry of [object], including [surface detail]. Ignore painted texture and reflectance.',
    tip: 'Use generate_depth_map for distances. Specify whether glass is an opaque surface or a window.',
  },
  editing: {
    tool: 'edit_masked',
    template:
      'Replace [target] inside the white area with [new object]. Preserve perspective and contact shadows. Match [material and lighting].',
    tip: 'Supply a matching PNG mask. Use edit_image for changes without exact pixel boundaries.',
  },
};

export function promptGuide(topic?: string) {
  return {
    templates: topic ? { [topic]: guide[topic as keyof typeof guide] } : guide,
    guidance:
      'State the goal, describe the composition and list what must be preserved. Quote exact typography. Use explicit reference numbers. Review actual output before another paid call.',
  };
}

export function capabilities(tool?: string) {
  if (tool) {
    const item = catalog[tool];
    return {
      selected_tool: tool,
      description: item.description,
      input_schema: z.toJSONSchema(item.schema, { io: 'input' }),
      example: item.example,
    };
  }
  return {
    tools: Object.fromEntries(
      Object.entries(catalog).map(([name, value]) => [name, value.description.split('. ')[0]]),
    ),
    batch_operations: batchTools,
    input: [
      'text',
      'images (up to 14 total, best fidelity 10 objects and 4 characters)',
      'local video or public YouTube URL',
    ],
    output: ['PNG', 'JPEG', 'layered SVG + PNG', 'accompanying text'],
    image_size: ['1K', '2K', '4K', '8K'],
    aspect_ratio: ratios,
    thinking_level: ['minimal', 'medium', 'high'],
    search: ['off', 'web', 'images', 'both'],
    background: ['auto', 'opaque', 'transparent'],
    defaults: {
      image_size: '1K',
      upscale_size: '2K',
      thinking_level: 'medium',
      preview: true,
      search: 'off',
      start_session: false,
    },
    limits: { input_tokens: 131072, output_tokens: 65536, layer_range: [3, 6] },
    notes: [
      'Use get_capabilities with a tool name to see its complete schema. All image operations contact paid Google services.',
      'White mask pixels are editable. Transparent outputs require PNG. Never assume an exact image count from a prompt.',
      'Search results use a private browser view. SVG is single-turn. Direct upscale uses images or a stored ID without a prompt.',
      'Sessions are opt-in. Google retains stored interactions according to project settings. Use delete_interaction for one ID.',
    ],
    docs: 'https://aistudio.google.com/docs/models/gemini-nano-banana-3',
  };
}
