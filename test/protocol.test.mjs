import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { fileURLToPath } from 'node:url';
import { readFile, realpath, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { parse } from 'smol-toml';
import { catalog, parseArgs } from '../dist/catalog.js';

for (const mode of ['legacy', { pin: '2026-07-28' }]) {
  test('MCP stdio + project roots via ' + JSON.stringify(mode), { timeout: 20_000 }, async (t) => {
    const client = new Client(
      { name: 'test', version: '1.0' },
      {
        capabilities: { roots: {} },
        versionNegotiation: { mode },
      },
    );
    const project = new URL('../docs/', import.meta.url);
    client.setRequestHandler('roots/list', async () => ({ roots: [{ uri: project.href }] }));
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL('../dist/index.js', import.meta.url))],
      env: { GEMINI_API_KEY: '', NANO_BANANA_ROOTS: '' },
    });
    t.after(() => client.close());
    await client.connect(transport, { timeout: 7000 });
    const { tools } = await client.listTools();
    assert.equal(tools.length, 22);
    const prompts = await client.listPrompts();
    assert.equal(prompts.prompts.length, 7);
    const prompt = await client.getPrompt({
      name: 'nano-banana-product',
      arguments: { brief: 'A cobalt vase' },
    });
    assert.match(prompt.messages[0].content.text, /A cobalt vase/);
    assert.deepEqual(tools.map((x) => x.name).sort(), Object.keys(catalog).sort());
    for (const tool of tools) {
      assert.ok(tool.description.includes('Example'));
      assert.equal(tool.inputSchema.type, 'object');
      assert.equal(tool.outputSchema.type, 'object');
    }
    const call = (name, args = {}) => client.callTool({ name, arguments: args }, { timeout: 4000 });
    const status = await call('check_status');
    assert.ok(!status.isError, status.content[0]?.text);
    assert.equal(status.structuredContent.api_key_configured, false);
    assert.equal(status.structuredContent.projects[0].root, await realpath(project));
    const guide = await call('get_prompt_guide', { topic: 'product' });
    assert.ok(guide.structuredContent.templates.product);
    const help = await call('get_capabilities', { tool: 'generate_image' });
    assert.ok(help.structuredContent.input_schema.properties.aspect_ratio);
    const absent = await call('generate_image', { prompt: 'A small vase' });
    assert.equal(absent.isError, true);
    assert.match(absent.content[0].text, /GEMINI_API_KEY/);
    const invalid = await call('generate_image', {
      prompt: 'A small vase',
      background: 'transparent',
      output_format: 'jpeg',
    });
    assert.equal(invalid.isError, true);
    assert.match(invalid.content[0].text, /PNG/);
  });
}

test(
  'real MCP round trip for image + progress + batch with a simulated Google service',
  { timeout: 20_000 },
  async (t) => {
    const project = await mkdtemp(join(tmpdir(), 'banana-stdio-'));
    const client = new Client({ name: 'test', version: '1' });
    t.after(async () => {
      await client.close();
      await rm(project, { recursive: true, force: true });
    });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [
        '--import',
        new URL('./fixtures/mock-google.mjs', import.meta.url).href,
        fileURLToPath(new URL('../dist/index.js', import.meta.url)),
      ],
      env: { GEMINI_API_KEY: 'fake-for-tests', NANO_BANANA_ROOTS: project },
    });
    await client.connect(transport);
    await client.listTools();
    const stages = [];
    const render = await client.callTool(
      { name: 'generate_image', arguments: { prompt: 'test image', start_session: true } },
      { onprogress: ({ progress }) => stages.push(progress) },
    );
    assert.ok(!render.isError, render.content[0]?.text);
    assert.equal(render.structuredContent.interaction_id, 'example-turn');
    assert.equal(render.content[1].type, 'image');
    assert.deepEqual(stages, [1, 2, 3, 4]);
    const job = await client.callTool({
      name: 'batch_submit',
      arguments: {
        requests: [{ key: 'cover', tool: 'generate_image', arguments: { prompt: 'cover' } }],
      },
    });
    assert.ok(!job.isError, job.content[0]?.text);
    const downloaded = await client.callTool({
      name: 'batch_collect',
      arguments: { batch_id: job.structuredContent.batch_id },
    });
    assert.ok(!downloaded.isError, downloaded.content[0]?.text);
    assert.equal(downloaded.structuredContent.items[0].files[0].width, 1024);
  },
);

test('22 documented calls match the schemas', async () => {
  const text = await readFile(new URL('../docs/poradnik.md', import.meta.url), 'utf8');
  const names = new Set();
  for (const match of text.matchAll(/\x60{3}json\s+([\s\S]*?)\x60{3}/g)) {
    const item = JSON.parse(match[1]);
    parseArgs(item.name, item.arguments);
    names.add(item.name);
  }
  assert.deepEqual(names, new Set(Object.keys(catalog)));
});

test('registration appends once, forwards the key by name and preserves existing settings', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'banana-setup-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = join(dir, 'config.toml');
  const old = '# user settings\n[mcp_servers.existing]\ncommand = "node"\n';
  await writeFile(config, old);
  const run = () =>
    execFileSync(
      process.execPath,
      [fileURLToPath(new URL('../scripts/install-codex.mjs', import.meta.url))],
      { env: { ...process.env, CODEX_HOME: dir, GEMINI_API_KEY: 'not-for-disk' }, windowsHide: true },
    );
  run();
  run();
  const data = await readFile(config, 'utf8');
  assert.ok(data.startsWith(old));
  assert.ok(!data.includes('not-for-disk'));
  const server = parse(data).mcp_servers['nano-banana'];
  assert.equal(server.tool_timeout_sec, 600);
  assert.ok(server.env_vars.includes('GEMINI_API_KEY'));
});
