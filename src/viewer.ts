import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import type { Parsed } from './results.js';

function escape(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

// Keep search results out of machine-readable MCP responses and the file archive.
// The transient page displays the result and Google's unmodified suggestion component together.
export async function viewGrounded(result: Parsed, lifetime = 600_000) {
  const token = '/' + randomBytes(32).toString('hex');
  const parts: string[] = [];
  const links = new Set<string>();
  function showSource(ref: Record<string, string>) {
    const url = URL.parse(ref.url ?? ref.uri);
    if (url && ['https:', 'http:'].includes(url.protocol) && !links.has(url.href)) {
      links.add(url.href);
      parts.push('<a href="' + escape(url.href) + '">' + escape(ref.title || url.href) + '</a>');
    }
  }
  for (const part of result.parts) {
    if (part.type === 'image') {
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(part.mime_type))
        throw new Error('Unexpected image format for search.');
      parts.push('<img alt="Gemini" src="data:' + part.mime_type + ';base64,' + escape(part.data) + '">');
    } else {
      parts.push('<p>' + escape(part.text) + '</p>');
      for (const ref of part.annotations ?? []) {
        if (ref.type !== 'url_citation') continue;
        showSource(ref);
      }
    }
  }
  for (const ref of result.sources) showSource(ref);
  const html =
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>Nano Banana 3</title><style>body{font:18px/1.5 system-ui;max-width:70rem;margin:2rem auto;padding:0 1rem}main>img{max-width:100%;display:block}main>p{white-space:pre-wrap}main>a{display:block}</style><main>' +
    parts.join('\n') +
    '</main>' +
    result.suggestions.join('');
  const server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; img-src data: https://*.gstatic.com; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    if (req.method !== 'GET' || req.url !== token || req.headers.host !== host) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html);
  });
  let host: string;
  await new Promise<void>((ok, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => ok());
  });
  const bound = server.address();
  if (!bound || typeof bound === 'string') throw new Error('Cannot open local search viewer.');
  host = '127.0.0.1:' + bound.port;
  server.unref();
  setTimeout(() => {
    server.close();
    server.closeAllConnections();
  }, lifetime).unref();
  return {
    viewer_url: 'http://' + host + token,
    expires_in_seconds: lifetime / 1000,
    instructions:
      'Give the user this private link to open in their browser while MCP is running. Do not fetch it automatically. View the original result, citations and Google suggestions together. Save individual images manually.',
  };
}
