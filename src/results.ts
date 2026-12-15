import { cleanError } from './google.js';
import type { Args } from './operations.js';
import type { Workspace } from './storage.js';

export type Thumbnail = { type: 'image'; data: string; mimeType: string };
export type Part =
  { type: 'text'; text: string; annotations?: Args[] } | { type: 'image'; mime_type: string; data: string };
export type Parsed = {
  parts: Part[];
  drafts: Part[];
  suggestions: string[];
  sources: Args[];
  usage: Args;
  warnings: string[];
};

function block(item: Args): Part | undefined {
  if (typeof item.text === 'string') return { type: 'text', text: item.text, annotations: item.annotations };
  const media = item.inlineData ?? item.inline_data ?? item;
  const mime = media.mime_type ?? media.mimeType;
  if (typeof media.data === 'string' && typeof mime === 'string' && mime.startsWith('image/')) {
    return { type: 'image', mime_type: mime, data: media.data };
  }
}

export function parseResponse(raw: Args, batch = false): Parsed {
  const result: Parsed = {
    parts: [],
    drafts: [],
    suggestions: [],
    sources: [],
    warnings: [],
    usage: raw.usage ?? raw.usageMetadata ?? raw.usage_metadata ?? {},
  };
  if (raw.error || ['failed', 'cancelled', 'incomplete'].includes(raw.status)) {
    throw new Error(
      'Gemini ' +
        (raw.status ?? 'error') +
        ': ' +
        (raw.error?.message ?? raw.incomplete_details?.reason ?? 'No final response.'),
    );
  }
  if (batch) {
    const blocked = raw.promptFeedback?.blockReason;
    if (blocked) throw new Error('Gemini blocked this request: ' + blocked);
    for (const candidate of raw.candidates ?? []) {
      if (candidate.finishReason && candidate.finishReason !== 'STOP')
        result.warnings.push(candidate.finishReason);
      for (const item of candidate.content?.parts ?? []) {
        const part = block(item);
        if (part) (item.thought ? result.drafts : result.parts).push(part);
      }
    }
  } else {
    for (const step of raw.steps ?? []) {
      if (step.type === 'google_search_result') {
        if (typeof step.search_suggestions === 'string') result.suggestions.push(step.search_suggestions);
        if (Array.isArray(step.result)) result.sources.push(...step.result);
      }
      if (!['thought', 'model_output'].includes(step.type)) continue;
      const isDraft = step.type === 'thought';
      for (const item of (isDraft ? step.summary : step.content) ?? []) {
        const part = block(item);
        if (part) (isDraft ? result.drafts : result.parts).push(part);
      }
    }
  }
  if (!result.parts.some((p) => p.type === 'image')) {
    const reason =
      result.parts.find((p) => p.type === 'text')?.text ?? raw.finish_reason ?? result.warnings.join(', ');
    throw new Error(
      'Gemini returned no final image. ' + (reason || 'Check the prompt and content restrictions.'),
    );
  }
  return result;
}

// Prices in USD per million tokens, Gemini Nano Banana 3, December 2026.
// Search queries depend on a separate project allowance and are excluded.
export function estimate(usage: Args, files: Args[], batch = false) {
  const input = usage.total_input_tokens ?? usage.promptTokenCount;
  const thought = usage.total_thought_tokens ?? usage.thoughtsTokenCount ?? 0;
  const output = usage.total_output_tokens ?? usage.candidatesTokenCount;
  const split: Args[] = usage.output_tokens_by_modality ?? usage.candidatesTokensDetails ?? [];
  const count = (kind: string) =>
    split
      .filter((t) => t.modality?.toLowerCase() === kind)
      .reduce((n, t) => n + (t.tokens ?? t.tokenCount ?? 0), 0);
  const known = count('image');
  const tier = (area: number) => (area > 25e6 ? 11340 : area > 7e6 ? 3780 : area > 1.8e6 ? 1680 : 1120);
  const images = known || files.reduce((total, x) => total + (x.width ? tier(x.width * x.height) : 0), 0);
  const text = count('text') || Math.max(0, (output ?? 0) - images);
  const cost = ((input ?? 0) * 1.5 + (text + thought) * 7.5 + images * 30) / (batch ? 2e6 : 1e6);
  return {
    estimated_cost_usd: cost ? Number(cost.toFixed(7)) : null,
    estimate_basis:
      known && input != null ? 'reported tokens' : 'approximate, available tokens and raster sizes only',
    excludes_search_fees: true,
  };
}

export async function saveResults(
  ws: Workspace,
  dir: string,
  name: string,
  args: Args,
  result: Parsed,
  thumbnails: Thumbnail[],
  batch = false,
) {
  const stem = (args.filename ?? name).replace(/\.(?:png|jpe?g|webp|svg)$/i, '');
  const files: Args[] = [],
    sequence: Args[] = [],
    intermediate: Args[] = [];
  const warnings = [...result.warnings];
  const count = result.parts.filter((p) => p.type === 'image').length;
  async function save(parts: Part[], draft: boolean) {
    let index = 0;
    const target = draft ? intermediate : sequence;
    for (const part of parts) {
      if (part.type === 'text') {
        target.push({ type: 'text', text: part.text });
        continue;
      }
      let suffix = '';
      if (draft) suffix = '-draft-' + (index + 1);
      else if (name === 'split_layers') suffix = index ? '-layer-' + index : '-layer-0-background';
      else if (name === 'generate_svg') suffix = part.mime_type === 'image/svg+xml' ? '' : '-preview';
      else if (count > 1) suffix = '-' + (index + 1);
      index++;
      try {
        const { file, thumbnail } = await ws.save(
          dir,
          stem + suffix,
          part.mime_type,
          Buffer.from(part.data, 'base64'),
          !draft && args.preview !== false && thumbnails.length === 0,
        );
        if (thumbnail) thumbnails.push(thumbnail);
        if (!draft) files.push(file);
        target.push({ type: 'image', path: file.path });
      } catch (e) {
        warnings.push('Could not save ' + (draft ? 'draft' : 'image') + ' ' + index + ': ' + cleanError(e));
      }
    }
  }
  await save(result.parts, false);
  if (!files.length) throw new Error(warnings.join(' ') || 'No images were saved.');
  if (args.include_intermediate) await save(result.drafts, true);
  if (
    name === 'generate_svg' &&
    !['image/svg+xml', 'image/png'].every((m) => files.some((f) => f.mime === m))
  ) {
    warnings.push('The SVG and PNG pair is incomplete. Check the returned files.');
  }
  if (name === 'split_layers' && (count < 3 || count > 6 || (args.layers && count !== args.layers))) {
    warnings.push('Gemini returned ' + count + ' layers. Check the grouping before compositing.');
  }
  if (args.images && args.images.length !== count)
    warnings.push('Upscale output count differs from the number of inputs.');
  const cutout = ['remove_background', 'segment_objects'].includes(name) || args.background === 'transparent';
  if (files.some((file, i) => (cutout || (name === 'split_layers' && i > 0)) && !file.has_alpha))
    warnings.push('At least one requested transparent image has no alpha channel. Check the original file.');
  const needsPNG =
    cutout ||
    args.output_format === 'png' ||
    name.endsWith('_map') ||
    name === 'edit_masked' ||
    name === 'split_layers';
  if (needsPNG && files.some((file) => file.mime !== 'image/png'))
    warnings.push(
      'Gemini did not return lossless PNG for all images. The original formats have been preserved.',
    );
  return {
    files,
    sequence,
    usage: result.usage,
    ...estimate(result.usage, files, batch),
    ...(intermediate.length && { intermediate }),
    ...(warnings.length && { warnings }),
  };
}
