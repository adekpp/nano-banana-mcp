// Preloaded only by the spawned MCP test server. Unmatched network calls must fail.
import { MockAgent, setGlobalDispatcher } from 'undici';
import sharp from 'sharp';

const agent = new MockAgent();
agent.disableNetConnect();
setGlobalDispatcher(agent);
const http = agent.get('https://generativelanguage.googleapis.com');
const image = await sharp({ create: { width: 1024, height: 1024, channels: 3, background: '#087068' } })
  .png()
  .toBuffer();
const data = image.toString('base64');
http.intercept({ method: 'POST', path: '/v1beta/interactions' }).reply(200, {
  id: 'example-turn',
  steps: [{ type: 'model_output', content: [{ type: 'image', mime_type: 'image/png', data }] }],
});
http
  .intercept({ method: 'POST', path: '/v1beta/models/gemini-nano-banana-3:batchGenerateContent' })
  .reply(200, {
    name: 'batches/example',
    metadata: { state: 'BATCH_STATE_PENDING' },
  });
http.intercept({ method: 'GET', path: '/v1beta/batches/example' }).reply(200, {
  name: 'batches/example',
  done: true,
  response: {
    inlinedResponses: {
      inlinedResponses: [
        {
          metadata: { key: 'cover' },
          response: {
            candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data } }] } }],
          },
        },
      ],
    },
  },
});
