import { access, constants } from 'node:fs/promises';
import { runBatch } from './batch.js';
import { parseArgs } from './catalog.js';
import { GoogleClient, MODEL } from './google.js';
import { capabilities, promptGuide } from './help.js';
import { prepare, type Args } from './operations.js';
import { parseResponse, saveResults, estimate, type Thumbnail } from './results.js';
import { openWorkspace, validateFilename } from './storage.js';
import { viewGrounded } from './viewer.js';

interface Execution {
  roots: string[];
  client: GoogleClient;
  keyConfigured: boolean;
  progress?: (value: number, message: string) => Promise<void>;
}

export async function execute(name: string, input: unknown, ctx: Execution) {
  const args = parseArgs(name, input);
  const { client, progress } = ctx;
  const thumbnails: Thumbnail[] = [];
  function done(data: Args) {
    const structuredContent = { ...data, model: data.model ?? MODEL, tool: name };
    return {
      structuredContent,
      content: [{ type: 'text' as const, text: JSON.stringify(structuredContent) }, ...thumbnails],
    };
  }
  if (name === 'get_capabilities') return done(capabilities(args.tool));
  if (name === 'get_prompt_guide') return done(promptGuide(args.topic));
  if (name === 'check_status') {
    const { roots } = await openWorkspace(ctx.roots);
    const projects = await Promise.all(
      roots.map(async (root) => ({
        root,
        writable: await access(root, constants.W_OK).then(
          () => true,
          () => false,
        ),
      })),
    );
    if (args.check_api) await client.api('GET', 'models/' + MODEL);
    return done({
      projects,
      api_key_configured: ctx.keyConfigured,
      api: args.check_api ? 'available' : 'not_checked',
      ...(!ctx.keyConfigured && {
        setup: 'Set GEMINI_API_KEY and restart your MCP client to enable Google operations.',
      }),
    });
  }
  if (!ctx.keyConfigured)
    throw new Error('Missing GEMINI_API_KEY. Set the environment variable and restart your MCP client.');
  if (name === 'delete_interaction') {
    await client.api('DELETE', 'interactions/' + encodeURIComponent(args.interaction_id));
    return done({ deleted: true, interaction_id: args.interaction_id });
  }

  await progress?.(1, 'Validating project files and options');
  const ws =
    name.startsWith('batch_') && !['batch_collect', 'batch_submit'].includes(name)
      ? undefined
      : await openWorkspace(ctx.roots);
  const upload = client.upload.bind(client);
  let keepUploads = false;
  try {
    if (name.startsWith('batch_')) {
      for (const item of args.requests ?? []) validateFilename(item.arguments.filename ?? item.key);
      const dir = name === 'batch_collect' ? await ws!.outputDir(args.output_dir) : '';
      await progress?.(2, 'Processing Gemini batch');
      const data = await runBatch(name, args, {
        signal: client.signal,
        api: async (method, path, body) => {
          // Preserve input references if Google accepted a job but its reply was lost.
          if (path.endsWith(':batchGenerateContent')) keepUploads = true;
          return client.api(method, path, body);
        },
        prepare: (tool, options) => prepare(tool, options, ws!, upload),
        upload,
        download: client.download.bind(client),
        collect: async (key, response, filename) =>
          saveResults(ws!, dir, key, { ...args, filename }, parseResponse(response, true), thumbnails, true),
      });
      return done(data);
    }
    const grounded = args.search && args.search !== 'off';
    if (args.filename) validateFilename(args.filename);
    const dir = grounded ? '' : await ws!.outputDir(args.output_dir);
    const body = await prepare(name, args, ws!, upload);
    await progress?.(2, 'Waiting for Gemini Nano Banana 3');
    const raw = await client.api('POST', 'interactions', body);
    keepUploads = body.store;
    const parsed = parseResponse(raw);
    await progress?.(3, grounded ? 'Preparing private search viewer' : 'Saving image files');
    if (grounded || parsed.suggestions.length || parsed.sources.length) {
      return done({ ...(await viewGrounded(parsed)), usage: parsed.usage, ...estimate(parsed.usage, []) });
    }
    const saved = await saveResults(ws!, dir, name, args, parsed, thumbnails);
    return done({ ...saved, ...(body.store && raw.id && { interaction_id: raw.id }) });
  } finally {
    if (!keepUploads && client.uploads.length) await client.cleanup();
  }
}
