import assert from 'node:assert/strict';
import { once } from 'node:events';
import { access, readFile } from 'node:fs/promises';
import { get } from 'node:http';
import { type AddressInfo } from 'node:net';
import { test, type TestContext } from 'node:test';
import { createApp } from '../server.ts';
import { type askCodex, type Exchange } from '../codex.ts';

async function start(t: TestContext, run: typeof askCodex) {
  const server = createApp(process.cwd(), run).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  function post(body: unknown, headers = {}) {
    return fetch(`${origin}/api/chat`, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
  }
  return { origin, post };
}

test('serves the cell and forwards prompts and conversation to the CLI runner', async (t) => {
  const history = [{ prompt: 'My name is Ada.', reply: 'Hello, Ada.' }];
  const { origin, post } = await start(t, async (prompt, context) => {
    assert.equal(prompt, 'What is my name?');
    assert.deepEqual(context, history);
    return 'Ada';
  });
  const home = await fetch(origin);
  assert.equal(home.status, 200);
  assert.match(home.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/);
  const html = await home.text();
  assert.match(html, /<title>Sage Cell Server<\/title>/);
  assert.match(html, /<option value="sage">Sage<\/option>/);
  assert.match(html, /<option value="html">HTML<\/option>/);
  assert.match(html, /<option value="chat">ChatGPT<\/option>/);
  assert.doesNotMatch(html.replace('<option value="chat">ChatGPT</option>', ''), /chatgpt|openai|codex/i);
  assert.doesNotMatch(await (await fetch(`${origin}/app.js`)).text(), /chatgpt|openai|codex/i);
  assert.equal((await fetch(`${origin}/server.ts`)).status, 404);
  assert.equal((await fetch(`${origin}/api/chat`)).status, 405);
  const response = await post({ prompt: 'What is my name?', history });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { reply: 'Ada' });
});

test('uses the selected language for code analysis and preserves direct chat prompts', async (t) => {
  const run = t.mock.fn(async (prompt: string) => prompt);
  const { post } = await start(t, run);
  const history: Exchange[] = [];
  for (const [language, name, prompt] of [['sage', 'Sage', 'factor(12)'], ['html', 'HTML', '<p>Hello</p>']]) {
    const response = await post({ language, prompt, history });
    assert.equal(response.status, 200);
    const { reply } = await response.json();
    assert.ok(reply.startsWith(`The selected language is ${name}.`));
    assert.ok(reply.endsWith(prompt));
  }
  const direct = await post({ language: 'chat', prompt: 'Hello', history });
  assert.deepEqual(await direct.json(), { reply: 'Hello' });
  assert.equal((await post({ language: 'unsupported', prompt: 'Hello', history })).status, 400);
  assert.equal(run.mock.callCount(), 3);
});

test('rejects foreign origins, invalid Host, invalid inputs, and oversized bodies', async (t) => {
  const run = t.mock.fn(async () => 'Unexpected reply');
  const { origin, post } = await start(t, run);
  const valid = { prompt: 'Hello', history: [] };
  assert.equal((await post(valid, { Origin: 'https://example.com' })).status, 403);
  const badHost = await new Promise<number | undefined>((resolve, reject) => {
    get(origin, { headers: { Host: 'example.com' } }, (response) => {
      response.resume();
      resolve(response.statusCode);
    }).on('error', reject);
  });
  assert.equal(badHost, 403);
  assert.equal((await post(valid, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await post(valid, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await post({ ...valid, prompt: '   ' })).status, 400);
  assert.equal((await post({ ...valid, history: [null] })).status, 400);
  assert.equal((await post({ ...valid, prompt: 'x'.repeat(420_000) })).status, 413);
  assert.equal(run.mock.callCount(), 0);
});

test('serializes CLI requests and aborts work on disconnect', async (t) => {
  const entered = Promise.withResolvers<void>();
  const cancelled = Promise.withResolvers<void>();
  const run = t.mock.fn<typeof askCodex>(async (prompt, _history, _cwd, signal) => {
    if (prompt === 'Next') return 'Ready';
    entered.resolve();
    return new Promise((_, reject) => {
      signal.addEventListener('abort', () => {
        reject(signal.reason);
        cancelled.resolve();
      }, { once: true });
    });
  });
  const { origin, post } = await start(t, run);
  const client = new AbortController();
  const first = fetch(`${origin}/api/chat`, {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: 'First', history: [] }),
    signal: client.signal,
  });
  await entered.promise;
  const busy = await post({ prompt: 'Second', history: [] });
  assert.equal(busy.status, 429);
  assert.deepEqual(await busy.json(), { error: 'An evaluation is already in progress. Try again shortly.' });
  client.abort();
  await assert.rejects(first, { name: 'AbortError' });
  await cancelled.promise;
  assert.equal((await post({ prompt: 'Next', history: [] })).status, 200);
  assert.equal(run.mock.callCount(), 2);
});

test('accepts a same-origin photo, validates the format, and removes temporary files', async (t) => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aUyQAAAAASUVORK5CYII=', 'base64');
  let uploadedPath = '';
  const run = t.mock.fn<typeof askCodex>(async (prompt, history, _cwd, _signal, image) => {
    assert.match(prompt, /questions visible in the attached photo/);
    assert.deepEqual(history, []);
    assert.ok(image);
    uploadedPath = image;
    assert.deepEqual(await readFile(image), png);
    return JSON.stringify({ status: 'no_question', language: null, message: 'No se ve una pregunta.' });
  });
  const { origin } = await start(t, run);
  const upload = (body: Uint8Array<ArrayBuffer>, source = origin, type = 'image/png') =>
    fetch(`${origin}/api/photo`, {
      method: 'POST',
      headers: { Origin: source, 'Content-Type': type },
      body,
    });

  assert.equal((await upload(Uint8Array.from(png), 'https://example.com')).status, 403);
  assert.equal((await upload(Uint8Array.from(png), origin, 'image/svg+xml')).status, 415);
  assert.equal((await upload(Uint8Array.of(1, 2, 3))).status, 400);
  assert.equal((await upload(new Uint8Array(12 * 1024 * 1024 + 1))).status, 413);
  assert.equal(run.mock.callCount(), 0);

  const response = await upload(Uint8Array.from(png));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { reply: 'No se ve una pregunta.' });
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      await access(uploadedPath);
    } catch (error) {
      assert.equal((error as NodeJS.ErrnoException).code, 'ENOENT');
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail('Temporary photo still exists');
});
