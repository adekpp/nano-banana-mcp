import { delimiter, parse } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  McpServer,
  CLIENT_CAPABILITIES_META_KEY,
  inputRequired,
  inputResponse,
  type ServerContext,
  type ClientCapabilities,
  type Root,
} from '@modelcontextprotocol/server';
import { z } from 'zod';
import { catalog } from './catalog.js';
import { promptGuide } from './help.js';
import { cleanError, GoogleClient, TIMEOUT_MS } from './google.js';
import { execute } from './service.js';

const instructions =
  'Use get_capabilities for limits and examples and get_prompt_guide for templates. Generate with generate_image, edit with edit_image or edit_masked, use generate_svg for vectors. For revisions set start_session then continue_edit with the latest ID. Image calls send project media to paid Google APIs. Share saved paths. Pass search viewer URLs directly to users without fetching them.';

const fileSchema = z.object({
  path: z.string(),
  mime: z.string(),
  bytes: z.number(),
  width: z.number().optional(),
  height: z.number().optional(),
  has_alpha: z.boolean().optional().describe('Whether the original raster carries an alpha channel.'),
});
const images = {
  files: z
    .array(fileSchema)
    .optional()
    .describe('Full-quality project files. Grounded results use viewer_url instead.'),
  sequence: z
    .array(
      z.union([
        z.object({ type: z.literal('text'), text: z.string() }),
        z.object({ type: z.literal('image'), path: z.string() }),
      ]),
    )
    .optional(),
  estimated_cost_usd: z.number().nullable().optional(),
  usage: z.looseObject({}).optional(),
  intermediate: z.array(z.looseObject({ type: z.string() })).optional(),
  interaction_id: z.string().optional().describe('Use as previous_interaction_id on the next turn.'),
  viewer_url: z.string().optional().describe('Private link for the user to view Google search results.'),
  warnings: z.array(z.string()).optional(),
};
const batch = { batch_id: z.string(), state: z.string(), done: z.boolean(), stats: z.looseObject({}) };
function outputFor(name: string): z.ZodObject<any> {
  const shape: Record<string, z.ZodRawShape> = {
    batch_submit: { ...batch, submitted: z.number(), transport: z.enum(['inline', 'jsonl']) },
    batch_list: { batches: z.array(z.looseObject(batch)), next_page_token: z.string().optional() },
    batch_status: batch,
    batch_cancel: { batch_id: z.string(), cancellation_requested: z.boolean() },
    batch_collect: {
      ...batch,
      ready: z.boolean(),
      errors: z.number().optional(),
      items: z
        .array(
          z.looseObject({
            key: z.string(),
            files: z.array(fileSchema).optional(),
            error: z.string().optional(),
          }),
        )
        .optional(),
    },
    delete_interaction: { deleted: z.boolean(), interaction_id: z.string() },
    check_status: {
      projects: z.array(z.object({ root: z.string(), writable: z.boolean() })),
      api_key_configured: z.boolean(),
      api: z.string(),
    },
    get_prompt_guide: {
      templates: z.record(z.string(), z.object({ tool: z.string(), template: z.string(), tip: z.string() })),
      guidance: z.string(),
    },
    get_capabilities: {
      tools: z.record(z.string(), z.string()).optional(),
      input_schema: z.looseObject({}).optional(),
      description: z.string().optional(),
    },
  };
  return z.looseObject({ model: z.string(), tool: z.string(), ...(shape[name] ?? images) });
}

function projectDirs(roots: Root[] | undefined) {
  const configured = process.env.NANO_BANANA_ROOTS?.split(delimiter).filter(Boolean) ?? [];
  const shared = (roots ?? [])
    .filter((r) => typeof r.uri === 'string' && r.uri.startsWith('file:'))
    .map((r) => fileURLToPath(r.uri));
  if (roots || configured.length) return [...shared, ...configured];
  const cwd = process.cwd();
  if (
    [parse(cwd).root, homedir(), process.env.SystemRoot, process.env.SystemRoot + '\\System32'].some(
      (r) => r?.toLowerCase() === cwd.toLowerCase(),
    )
  ) {
    throw new Error(
      'Start MCP in your project folder or set NANO_BANANA_ROOTS to absolute project directories.',
    );
  }
  return [cwd];
}

export function makeServer() {
  const server = new McpServer({ name: 'nano-banana', version: '1.0.0' }, { instructions });
  for (const [name, tool] of Object.entries(catalog)) {
    const local = name === 'get_capabilities' || name === 'get_prompt_guide';
    const readOnly = local || ['check_status', 'batch_list', 'batch_status'].includes(name);
    server.registerTool(
      name,
      {
        title: name
          .split('_')
          .map((s) => s[0].toUpperCase() + s.slice(1))
          .join(' ')
          .replace('Svg', 'SVG'),
        description: tool.description,
        inputSchema: tool.schema,
        outputSchema: outputFor(name),
        annotations: {
          readOnlyHint: readOnly,
          destructiveHint: ['delete_interaction', 'batch_cancel'].includes(name),
          openWorldHint: !local,
          idempotentHint: readOnly,
        },
      },
      async (args: Record<string, unknown>, ctx: ServerContext) => {
        const req = ctx.mcpReq;
        const key = process.env.GEMINI_API_KEY?.trim() ?? '';
        const signal = AbortSignal.any([req.signal, AbortSignal.timeout(TIMEOUT_MS)]);
        try {
          const needsProject =
            !local && !['delete_interaction', 'batch_status', 'batch_list', 'batch_cancel'].includes(name);
          let shared: Root[] | undefined;
          if (needsProject) {
            const modern = (req.envelope as Record<string, ClientCapabilities> | undefined)?.[
              CLIENT_CAPABILITIES_META_KEY
            ];
            if (modern?.roots) {
              const response = inputResponse(req.inputResponses, 'workspace');
              if (response.kind !== 'roots') {
                return inputRequired({ inputRequests: { workspace: inputRequired.listRoots() } });
              }
              shared = response.roots;
            } else if (!modern && server.server.getClientCapabilities()?.roots) {
              shared = (await server.server.listRoots({}, { signal, timeout: 10_000 })).roots;
            }
          }
          const token = req._meta?.progressToken;
          const progress = async (value: number, message: string) => {
            if (token !== undefined)
              await req
                .notify({
                  method: 'notifications/progress',
                  params: { progressToken: token, progress: value, total: 4, message },
                })
                .catch(() => {});
          };
          const result = await execute(name, args, {
            client: new GoogleClient(key, signal),
            keyConfigured: !!key,
            roots: needsProject ? projectDirs(shared) : [],
            progress,
          });
          await progress(4, 'Completed');
          return result;
        } catch (e) {
          const text = signal.aborted
            ? 'Operation cancelled or timed out. Check job status and files before retrying.'
            : cleanError(e, key);
          return { isError: true as const, content: [{ type: 'text' as const, text }] };
        }
      },
    );
  }
  for (const [topic, item] of Object.entries(promptGuide().templates)) {
    server.registerPrompt(
      'nano-banana-' + topic,
      {
        title: 'Nano Banana 3 · ' + topic.toUpperCase(),
        description:
          'Draft a ' + topic + ' prompt and JSON arguments for ' + item.tool + ' without calling Google.',
        argsSchema: z.object({
          brief: z
            .string()
            .min(1)
            .describe('Subject, constraints, desired output and any project image paths.'),
        }),
      },
      ({ brief }) => ({
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                'Prepare a ready-to-use Nano Banana 3 prompt and MCP tool arguments for this brief. Do not generate an image.',
                brief,
                'Suggested tool: ' + item.tool,
                'Adapt this template: ' + item.template,
                item.tip,
                'Use get_capabilities for valid fields. Omit placeholders and references without provided files.',
              ].join('\n'),
            },
          },
        ],
      }),
    );
  }
  return server;
}
