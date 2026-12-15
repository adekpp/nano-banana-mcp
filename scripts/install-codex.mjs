import { access, appendFile, mkdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'smol-toml';

const home = process.env.CODEX_HOME || join(homedir(), '.codex');
const config = join(home, 'config.toml');
const entry = fileURLToPath(new URL('../dist/index.js', import.meta.url));
await access(entry);
await mkdir(home, { recursive: true });
const current = await readFile(config, 'utf8').catch((error) => {
  if (error.code === 'ENOENT') return '';
  throw error;
});
function settings(text) {
  return parse(text.replace(/^\uFEFF/, '')).mcp_servers?.['nano-banana'];
}
const existing = settings(current);
if (existing) {
  if (
    existing.command !== process.execPath ||
    existing.args?.[0] !== entry ||
    !existing.env_vars?.includes('GEMINI_API_KEY') ||
    existing.tool_timeout_sec !== 600
  ) {
    throw new Error(
      'A different nano-banana entry already exists in ' + config + '. No settings were changed.',
    );
  }
  console.log('nano-banana is already registered in ' + config);
} else {
  const block = [
    '',
    '[mcp_servers.nano-banana]',
    'command = ' + JSON.stringify(process.execPath),
    'args = [' + JSON.stringify(entry) + ']',
    'env_vars = ["GEMINI_API_KEY", "NANO_BANANA_ROOTS"]',
    'startup_timeout_sec = 20',
    'tool_timeout_sec = 600',
    '',
  ].join(current.includes('\r\n') ? '\r\n' : '\n');
  if (settings(current + block)?.args?.[0] !== entry) throw new Error('Configuration validation failed.');
  await appendFile(config, block, { mode: 0o600 });
  console.log('Registered nano-banana in ' + config + '. Restart Codex to reload MCP servers.');
}
