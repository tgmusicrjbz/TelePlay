import assert from 'node:assert/strict';
import { test } from 'node:test';
import worker from './mehdi-voice-worker.mjs';

test('long audio is accepted once, survives Gemini key reordering, and returns the stored result', async (t) => {
  const origin = 'https://worker.example.test';
  const endpoint = `${origin}/transcribe/jobs/${'c'.repeat(32)}`;
  const records = new Map();
  const env = {
    TRANSCRIBE_API_KEY: 'test-secret', GEMINI_API_KEY: 'test-first', GEMINI_API_KEY_2: 'test-second',
    JOBS: {
      get: async (key) => records.has(key) ? JSON.parse(records.get(key)) : null,
      put: async (key, value) => records.set(key, value),
    },
  };
  const submit = () => {
    const body = new FormData();
    body.set('file', new File(['fake Ogg audio'], 'voice.ogg', { type: 'audio/ogg' }));
    return new Request(endpoint, { method: 'PUT', body, headers });
  };
  const headers = { 'X-API-Key': env.TRANSCRIBE_API_KEY };
  const tidy = [];
  const ctx = { waitUntil: (task) => tidy.push(task) };
  const calls = [];
  let complete = false;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const key = options.headers['x-goog-api-key'];
    if (url.endsWith('/upload/v1beta/files')) {
      calls.push(['start upload', key]);
      if (key === 'test-first') return new Response('quota', { status: 429 });
      return new Response(null, { headers: { 'x-goog-upload-url': `${origin}/upload` } });
    }
    if (url === `${origin}/upload`) return Response.json({ file: { uri: `${origin}/audio`, name: 'files/recording' } });
    if (url.endsWith('/interactions')) {
      assert.equal(JSON.parse(options.body).background, true);
      return Response.json({ id: 'test-job' });
    }
    if (url.endsWith('/interactions/test-job')) {
      calls.push(['poll', key]);
      return Response.json(complete ? { status: 'completed', output_text: 'سلام داکر' } : { status: 'in_progress' });
    }
    assert.equal(options.method, 'DELETE');
    calls.push(['cleanup', key]);
    return new Response(null, { status: 204 });
  });

  assert.equal((await worker.fetch(new Request(endpoint), env, ctx)).status, 401);
  const info = await worker.fetch(new Request(`${origin}/transcribe`), env, ctx);
  assert.equal((await info.json()).async_jobs, true);
  assert.equal((await worker.fetch(submit(), env, ctx)).status, 202);
  assert.equal((await worker.fetch(submit(), env, ctx)).status, 202);
  assert.ok([...records.keys()].every((key) => !key.startsWith('job:')));
  assert.ok([...records.values()].every((value) => !value.includes('test-second')));
  [env.GEMINI_API_KEY, env.GEMINI_API_KEY_2] = [env.GEMINI_API_KEY_2, env.GEMINI_API_KEY];
  const lookup = () => worker.fetch(new Request(endpoint, { headers }), env, ctx);
  assert.deepEqual(await (await lookup()).json(), { ok: true, state: 'pending' });
  complete = true;
  assert.deepEqual(await (await lookup()).json(), { ok: true, state: 'done', text: 'سلام Docker' });
  assert.deepEqual(await (await lookup()).json(), { ok: true, state: 'done', text: 'سلام Docker' });
  await Promise.all(tidy);
  assert.deepEqual(calls, [
    ['start upload', 'test-first'], ['start upload', 'test-second'],
    ['poll', 'test-second'], ['poll', 'test-second'], ['cleanup', 'test-second'],
  ]);
});
