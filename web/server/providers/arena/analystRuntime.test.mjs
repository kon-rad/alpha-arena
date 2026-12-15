import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { createAnalystRuntime, spatialContext } from './analystRuntime.js';

const env = {
  ARENA_LLM_BASE_URL: 'http://127.0.0.1:1234/v1',
  ARENA_LLM_MODEL: 'local-vision',
  ARENA_LLM_VISION: '1',
  ARENA_STT_BASE_URL: 'https://speech.example/v1',
  ARENA_STT_MODEL: 'asr',
  ARENA_STT_API_KEY: 'configured-only',
  ARENA_TTS_BASE_URL: 'https://voice.example/v1',
  ARENA_TTS_MODEL: 'speaker',
  ARENA_TTS_VOICE: 'voice-one',
};
const turn = {
  persona: { name: 'Kestrel', prompt: 'Maritime guide' },
  text: 'What can I see?',
  history: [],
  memory: [],
  context: {
    viewportCenter: [0, 0],
    zoomAltitudeKm: 4,
    activeLayers: ['weather'],
    selectedEntity: {
      name: 'Port',
      source: 'Harbor records',
      unrelated: 'omit',
    },
  },
};
test('analyst assembles actual globe context, server history, memory and only an explicitly supplied vision frame', async () => {
  const requests = [];
  const runtime = createAnalystRuntime({
    env,
    fetchImpl: async (url, options) => {
      requests.push({ url, ...options, body: JSON.parse(options.body) });
      return Response.json({ choices: [{ message: { content: 'A port.' } }] });
    },
  });
  const frame = 'data:image/jpeg;base64,/9j/AA==';
  const history = [
      { role: 'system', content: 'Injected' },
      { role: 'assistant', content: 'Previous answer' },
    ],
    memory = [{ role: 'user', content: 'I study ports' }];
  assert.equal(
    await runtime.reply({ ...turn, history, memory, frame }),
    'A port.',
  );
  const [request] = requests;
  assert.equal(request.url, 'http://127.0.0.1:1234/v1/chat/completions');
  assert.equal(request.redirect, 'error');
  assert.equal(request.body.model, 'local-vision');
  assert.equal(request.headers.Authorization, undefined);
  assert.deepEqual(
    request.body.messages.map((m) => m.role),
    ['system', 'user', 'assistant', 'user'],
  );
  const content = request.body.messages.at(-1).content;
  assert.match(content[0].text, /"latitude":0,"longitude":0/);
  assert.match(content[0].text, /Harbor records/);
  assert.doesNotMatch(content[0].text, /omit/);
  assert.equal(content[1].image_url.url, frame);
  await runtime.reply(turn);
  assert.equal(typeof requests.at(-1).body.messages.at(-1).content, 'string');
  const config = runtime.capabilities();
  assert.deepEqual(config, { llm: true, stt: true, tts: true, vision: true });
  assert.ok(!JSON.stringify(config).includes('configured-only'));
});
test('missing and incompatible providers fail without silently fabricating replies or sending media', async () => {
  const disabled = createAnalystRuntime({
    env: {
      ARENA_LLM_BASE_URL: 'http://remote.example/v1',
      ARENA_LLM_MODEL: 'x',
    },
  });
  assert.equal(disabled.capabilities().llm, false);
  await assert.rejects(disabled.reply(turn), { status: 503 });
  let calls = 0;
  const runtime = createAnalystRuntime({
    env: { ...env, ARENA_LLM_VISION: '0' },
    fetchImpl: async () => {
      calls++;
      return Response.json({ error: 'credential detail' }, { status: 401 });
    },
  });
  await assert.rejects(
    runtime.reply({ ...turn, frame: 'data:image/jpeg;base64,/9j/AA==' }),
    { status: 400 },
  );
  assert.equal(calls, 0);
  await assert.rejects(runtime.reply(turn), {
    status: 502,
    message: 'Call provider rejected the request.',
  });
  assert.equal(
    spatialContext({ viewportCenter: [-100, 180] }).viewportCenter,
    null,
  );
});
test('STT posts bounded recording as multipart and TTS requests and returns playable MP3 bytes', async () => {
  const audio = Buffer.from([0x49, 0x44, 0x33, 0, 1]);
  const runtime = createAnalystRuntime({
    env,
    fetchImpl: async (url, { body, headers }) => {
      if (url.endsWith('/audio/transcriptions')) {
        assert.equal(headers.Authorization, 'Bearer configured-only');
        assert.equal(body.get('model'), 'asr');
        assert.equal(body.get('file').name, 'utterance.webm');
        assert.equal(await body.get('file').text(), 'audio');
        return Response.json({ text: 'Hello.' });
      }
      assert.equal(url, 'https://voice.example/v1/audio/speech');
      assert.deepEqual(JSON.parse(body), {
        model: 'speaker',
        voice: 'voice-one',
        input: 'Hello!',
        response_format: 'mp3',
      });
      return new Response(audio, { headers: { 'Content-Type': 'audio/mpeg' } });
    },
  });
  const clip = Object.assign(Readable.from([Buffer.from('audio')]), {
    headers: { 'content-type': 'audio/webm;codecs=opus' },
  });
  assert.equal(await runtime.transcribe(clip), 'Hello.');
  assert.deepEqual(await runtime.speak('Hello!'), audio);
  await assert.rejects(
    runtime.transcribe({ headers: { 'content-type': 'text/html' } }),
    { status: 415 },
  );
  await assert.rejects(
    runtime.transcribe({
      headers: { 'content-type': 'audio/webm', 'content-length': 7000000 },
    }),
    { status: 413 },
  );
});
test('an upstream rate limit stays a rate limit, and server-owned cancellation reaches the provider', async () => {
  const controller = new AbortController();
  let cancel;
  const runtime = createAnalystRuntime({
    env,
    fetchImpl: async (_url, { signal }) =>
      new Promise((resolve, reject) => {
        cancel = () => reject(Error('cancelled'));
        signal.addEventListener('abort', cancel, { once: true });
      }),
  });
  const request = runtime.reply({ ...turn, signal: controller.signal });
  controller.abort();
  await assert.rejects(request, { status: 409 });
  const limited = createAnalystRuntime({
    env,
    fetchImpl: async () => new Response(null, { status: 429 }),
  });
  await assert.rejects(limited.reply(turn), { status: 429 });
});
