import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const client = new Client({ name: 'nano-banana-check', version: '1.0.0' });
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [fileURLToPath(new URL('../dist/index.js', import.meta.url))],
  env: {
    GEMINI_API_KEY: process.env.GEMINI_API_KEY ?? '',
    NANO_BANANA_ROOTS: process.env.NANO_BANANA_ROOTS ?? '',
  },
});
try {
  await client.connect(transport);
  const { tools } = await client.listTools();
  assert.equal(tools.length, 22);
  const result = await client.callTool({
    name: 'check_status',
    arguments: { check_api: process.argv.includes('--check-api') },
  });
  assert.ok(!result.isError, result.content[0]?.text);
  console.log(JSON.stringify({ tools: tools.length, ...result.structuredContent }, null, 2));
  if (process.argv.includes('--paid-image')) {
    const generated = await client.callTool(
      {
        name: 'generate_image',
        arguments: {
          prompt: 'A single green leaf on an ivory background, botanical illustration.',
          image_size: '1K',
          thinking_level: 'minimal',
          output_format: 'png',
          filename: 'nano-banana-smoke.png',
        },
      },
      { timeout: 600_000 },
    );
    assert.ok(!generated.isError, generated.content[0]?.text);
    assert.equal(generated.content[1]?.type, 'image');
    assert.ok(generated.structuredContent.files?.length);
    console.log(JSON.stringify(generated.structuredContent, null, 2));
  }
} finally {
  await client.close();
}
