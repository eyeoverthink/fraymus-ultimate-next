// Step 12: speech through the gateway. A route to a voice server (OpenAI-style /v1/audio/speech,
// as Speaches serves it) answers with audio; a receipt records the route and sizes, never the text;
// a provider that doesn't speak is skipped; a refused request isn't retried elsewhere.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCore, type Core } from '../src/index.ts';
import { hashEmbedder } from '../../knowledge/test/helpers.ts';

let dir: string;
let core: Core;
let base: string;
let owner: { cookie: string; csrf: string };
let voice: Server;
let voiceUrl: string;
const heard: any[] = [];
const WAV = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(40, 1)]);

async function call(method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, { method, headers: { cookie: owner.cookie, 'x-csrf-token': owner.csrf, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return res;
}

before(async () => {
  voice = createServer(async (req, res) => {
    let text = '';
    for await (const c of req) text += c;
    const body = JSON.parse(text || '{}');
    heard.push({ path: req.url, body, auth: req.headers.authorization });
    if (body.voice === 'nobody') {
      res.writeHead(400, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: { message: 'unknown voice' } }));
    }
    res.writeHead(200, { 'content-type': 'audio/wav' });
    res.end(WAV);
  });
  await new Promise<void>((r) => voice.listen(0, '127.0.0.1', () => r()));
  voiceUrl = `http://127.0.0.1:${(voice.address() as { port: number }).port}/v1`;
  dir = mkdtempSync(join(tmpdir(), 'fraymus-core-speech-'));
  core = await createCore({ dataDir: dir, port: 0, knowledge: { embed: hashEmbedder } });
  base = (await core.listen()).url;
  const res = await fetch(base + '/api/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'vaughn', password: 'correct horse battery staple' }) });
  owner = { cookie: (res.headers.get('set-cookie') ?? '').split(';')[0], csrf: (await res.json()).csrf };
  assert.equal((await call('PUT', '/api/providers/openai-compatible/settings', { values: { baseUrl: voiceUrl } })).status, 200);
  assert.equal((await call('PUT', '/api/model-routes/fraymus-voice', { localOnly: true, targets: [{ provider: 'ollama', model: 'llama3.1:8b' }, { provider: 'openai-compatible', model: 'kokoro' }] })).status, 200);
});

after(async () => {
  await core.close();
  await new Promise((r) => voice.close(r));
  rmSync(dir, { recursive: true, force: true });
});

test('speech through a local-only route: Ollama is skipped (it does not speak), the voice server answers', async () => {
  const res = await call('POST', '/v1/audio/speech', { model: 'fraymus-voice', input: 'Each morning starts with a little more light.', voice: 'af_heart' });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'audio/wav');
  assert.equal(res.headers.get('x-fraymus-provider'), 'openai-compatible');
  assert.equal(res.headers.get('x-fraymus-model'), 'kokoro');
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), WAV);
  assert.deepEqual(heard.at(-1), { path: '/v1/audio/speech', body: { model: 'kokoro', input: 'Each morning starts with a little more light.', response_format: 'wav', voice: 'af_heart' }, auth: undefined });
  const chain = readFileSync(core.state.chain.log.file, 'utf8');
  assert.match(chain, /speech via fraymus-voice → openai-compatible\/kokoro ok in \d+ ms; 45 chars → 44 bytes/);
  assert.equal(chain.includes('little more light'), false);
});

test('a refused request is not sent anywhere else; bad input never leaves the box', async () => {
  const before = heard.length;
  const res = await call('POST', '/v1/audio/speech', { model: 'fraymus-voice', input: 'hi', voice: 'nobody' });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error.message, /unknown voice/);
  assert.equal(heard.length, before + 1);
  assert.equal((await call('POST', '/v1/audio/speech', { model: 'fraymus-voice', input: 'hi', response_format: 'midi' })).status, 400);
  assert.equal((await call('POST', '/v1/audio/speech', { model: 'fraymus-voice', input: 'x'.repeat(5000) })).status, 400);
  assert.equal((await call('POST', '/v1/audio/speech', { model: 'nope', input: 'hi' })).status, 404);
  assert.equal(heard.length, before + 1);
});
