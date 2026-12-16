import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { askCodex, checkCodex, type Exchange } from './codex.ts';
import { answerCourseChat, answerCoursePhoto } from './mate4145.ts';
import { runSage, sageLanguages } from './sage.ts';

const HOST = '127.0.0.1';
const MAX_BODY_BYTES = 400 * 1024;
const MAX_PHOTO_BYTES = 12 * 1024 * 1024;
const convertImage = promisify(execFile);
const photoTypes = new Set(['image/jpeg', 'image/png', 'image/heic', 'image/heif']);

function matchesPhotoType(bytes: Buffer, type: string): boolean {
  if (type === 'image/jpeg') return bytes.length >= 4 && bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
  if (type === 'image/png') return bytes.length > 8 && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
  return bytes.length >= 16 && bytes.toString('ascii', 4, 8) === 'ftyp' &&
    ['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1'].includes(bytes.toString('ascii', 8, 12));
}
const MAX_HISTORY = 8;
const MAX_PROMPT = 16_000;
const MAX_REPLY = 32_000;
const MAX_CONTEXT = 48_000;
const MAX_SAGE_RUNS = 3;
const CHAT_TIMEOUT = 300_000;
const PHOTO_TIMEOUT = 180_000;
const SAGE_TIMEOUT = 90_000;
const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/format.js', ['format.js', 'text/javascript; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/favicon.ico', ['favicon.ico', 'image/x-icon']],
  ['/sagemathcell-logo.png', ['sagemathcell-logo.png', 'image/png']],
  ['/cocalc-logo-horizontal.png', ['cocalc-logo-horizontal.png', 'image/png']],
]);

function json(res: ServerResponse, status: number, value: object) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

function validChat(value: unknown): value is { prompt: string; history: Exchange[]; language?: unknown } {
  if (!value || typeof value !== 'object' || !('prompt' in value) ||
      !('history' in value) || typeof value.prompt !== 'string' ||
      !value.prompt.trim() || value.prompt.length > MAX_PROMPT ||
      !Array.isArray(value.history) || value.history.length > MAX_HISTORY) return false;
  let contextLength = 0;
  return value.history.every((turn: unknown) => {
    if (!turn || typeof turn !== 'object' || !('prompt' in turn) || !('reply' in turn) ||
        typeof turn.prompt !== 'string' || typeof turn.reply !== 'string' ||
        turn.prompt.length > MAX_PROMPT || turn.reply.length > MAX_REPLY) return false;
    contextLength += turn.prompt.length + turn.reply.length;
    return contextLength <= MAX_CONTEXT;
  });
}

export interface Services {
  chat: typeof answerCourseChat;
  sage: typeof runSage;
}

/** Serves the static UI and same-origin chat, Sage and photo endpoints over IPv4 loopback. */
export function createApp(cwd: string, run: typeof askCodex = askCodex, services: Partial<Services> = {}): Server {
  const { chat: answerChat = answerCourseChat, sage = runSage } = services;
  let busy = false;
  let sageRuns = 0;
  const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, (req, res) => {
    res.setHeader('Content-Security-Policy',
      "default-src 'none'; script-src 'self' https://cdn.jsdelivr.net; style-src 'self' https://cdn.jsdelivr.net; font-src 'self' https://cdn.jsdelivr.net; img-src 'self' data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    void handle(req, res).catch((error: unknown) => {
      console.error('Request failed:', error instanceof Error ? error.message : 'unknown error');
      if (!res.headersSent && !res.destroyed) json(res, 500, { error: 'The local server could not complete the request.' });
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const address = server.address();
    const port = address && typeof address === 'object' ? address.port : null;
    const host = req.headers.host;
    if (port === null || (host !== `${HOST}:${port}` && host !== `localhost:${port}`)) {
      json(res, 403, { error: 'Use the local SageCell address.' });
      return;
    }

    const photo = req.url === '/api/photo';
    const sageRequest = req.url === '/api/sage';
    if (req.url !== '/api/chat' && !photo && !sageRequest) {
      const asset = assets.get(req.url?.split('?')[0] ?? '');
      if (asset && (req.method === 'GET' || req.method === 'HEAD')) {
        const [file, type] = asset;
        const body = await readFile(new URL(`./public/${file}`, import.meta.url));
        res.writeHead(200, { 'Content-Type': type, 'Content-Length': body.length });
        res.end(req.method === 'HEAD' ? undefined : body);
      } else {
        json(res, 404, { error: 'Page not found.' });
      }
      return;
    }

    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      json(res, 405, { error: 'Use POST to send a prompt.' });
      return;
    }
    if (req.headers.origin !== `http://${host}` ||
        (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')) {
      json(res, 403, { error: 'Send prompts from the local SageCell page.' });
      return;
    }
    const type = req.headers['content-type']?.split(';')[0].trim().toLowerCase() ?? '';
    if (photo ? !photoTypes.has(type) : type !== 'application/json') {
      json(res, 415, { error: photo ? 'Use a JPEG, PNG or HEIC photo.' : 'Send a JSON request.' });
      return;
    }
    if (sageRequest ? sageRuns >= MAX_SAGE_RUNS : busy) {
      json(res, 429, { error: 'An evaluation is already in progress. Try again shortly.' });
      return;
    }

    const limit = photo ? MAX_PHOTO_BYTES : MAX_BODY_BYTES;
    let bytes = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      bytes += chunk.length;
      if (bytes > limit) {
        res.setHeader('Connection', 'close');
        json(res, 413, { error: photo ? 'The photo is larger than 12 MB.' : 'The prompt and conversation are too large.' });
        return;
      }
      chunks.push(chunk);
    }

    const body = Buffer.concat(chunks, bytes);
    if (sageRequest) {
      await handleSage(body, res);
      return;
    }
    let chat: { prompt: string; history: Exchange[] } | undefined;
    if (photo) {
      if (!matchesPhotoType(body, type)) {
        json(res, 400, { error: 'The file does not match its photo format.' });
        return;
      }
    } else {
      let data: unknown;
      try {
        data = JSON.parse(body.toString('utf8'));
      } catch {
        json(res, 400, { error: 'Invalid JSON request.' });
        return;
      }
      if (!validChat(data)) {
        json(res, 400, { error: 'Enter a prompt of up to 16,000 characters and keep the conversation within the size limit.' });
        return;
      }
      const { prompt, history, language } = data;
      if (language !== undefined && language !== 'chat') {
        json(res, 400, { error: 'Choose a supported language.' });
        return;
      }
      chat = { prompt, history };
    }
    // Another upload may have finished while this request was reading its body.
    if (busy) {
      json(res, 429, { error: 'An evaluation is already in progress. Try again shortly.' });
      return;
    }

    busy = true;
    const disconnect = new AbortController();
    res.once('close', () => disconnect.abort());
    const timeout = AbortSignal.timeout(chat ? CHAT_TIMEOUT : PHOTO_TIMEOUT);
    const signal = AbortSignal.any([disconnect.signal, timeout]);
    let photoDirectory: string | undefined;
    try {
      if (chat) {
        photoDirectory = await mkdtemp(join(tmpdir(), 'sagecell-chat-'));
        json(res, 200, { reply: await answerChat(run, chat.prompt, chat.history, photoDirectory, signal) });
        return;
      }
      const prepStarted = performance.now();
      photoDirectory = await mkdtemp(join(tmpdir(), 'sagecell-photo-'));
      const image = join(photoDirectory, type === 'image/png' ? 'photo.png' : 'photo.jpg');
      if (type === 'image/heic' || type === 'image/heif') {
        const original = join(photoDirectory, 'photo.heic');
        await writeFile(original, body, { mode: 0o600, signal });
        try {
          await convertImage('/usr/bin/sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '80', original, '--out', image], {
            signal, timeout: 15_000, killSignal: 'SIGKILL',
          });
        } catch (error) {
          if (signal.aborted) throw error;
          json(res, 422, { error: 'The Mac could not convert this HEIC photo. Try exporting it as JPEG.' });
          return;
        }
      } else {
        await writeFile(image, body, { mode: 0o600, signal });
      }
      const prep = (performance.now() - prepStarted).toFixed(1);
      const { reply, timing } = await answerCoursePhoto(run, cwd, image, photoDirectory, signal);
      res.setHeader('Server-Timing', `photo;dur=${prep}, ${timing}`);
      json(res, 200, { reply });
    } catch (error) {
      if (disconnect.signal.aborted) return;
      if (timeout.aborted) {
        json(res, 504, { error: 'Evaluation timed out. Try again.' });
      } else {
        const message = error instanceof Error ? error.message : 'unknown error';
        console.error('Codex request failed:', message);
        json(res, 502, { error: message.startsWith('Codex')
          ? message
          : 'The local server could not complete the evaluation. Check its terminal output, then try again.' });
      }
    } finally {
      busy = false;
      if (photoDirectory) await rm(photoDirectory, { recursive: true, force: true });
    }
  }
  async function handleSage(body: Buffer, res: ServerResponse) {
    let data: unknown;
    try {
      data = JSON.parse(body.toString('utf8'));
    } catch {
      json(res, 400, { error: 'Invalid JSON request.' });
      return;
    }
    if (!data || typeof data !== 'object' || !('code' in data) || typeof data.code !== 'string' ||
        !data.code.trim() || data.code.length > MAX_PROMPT) {
      json(res, 400, { error: 'Enter code of up to 16,000 characters.' });
      return;
    }
    const language = 'language' in data && data.language !== undefined ? data.language : 'sage';
    if (typeof language !== 'string' || !sageLanguages.has(language)) {
      json(res, 400, { error: 'Choose a supported language.' });
      return;
    }
    if (sageRuns >= MAX_SAGE_RUNS) {
      json(res, 429, { error: 'An evaluation is already in progress. Try again shortly.' });
      return;
    }
    sageRuns++;
    const disconnect = new AbortController();
    res.once('close', () => disconnect.abort());
    const timeout = AbortSignal.timeout(SAGE_TIMEOUT);
    try {
      json(res, 200, { outputs: await sage(data.code, language, AbortSignal.any([disconnect.signal, timeout])) });
    } catch (error) {
      if (disconnect.signal.aborted) return;
      if (timeout.aborted) {
        json(res, 504, { error: 'The Sage computation timed out.' });
      } else {
        console.error('Sage request failed:', error instanceof Error ? error.message : 'unknown error');
        json(res, 502, { error: 'Could not run the code on SageMathCell (sagecell.sagemath.org). Check your internet connection and try again.' });
      }
    } finally {
      sageRuns--;
    }
  }
  return server;
}

/** Prints setup problems that would stop the tutor, Sage or page rendering from working. */
async function checkSetup() {
  const problems = [await checkCodex()];
  try {
    await convertImage('pdftoppm', ['-v'], { timeout: 10_000 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      problems.push('pdftoppm (Poppler) was not found, so the tutor cannot view the course PDF pages. Install it with `brew install poppler`.');
    }
  }
  for (const problem of problems.filter(Boolean)) console.warn(`⚠️  ${problem}`);
}

if (import.meta.main) {
  const port = Number(process.env.PORT ?? '8888');
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error('PORT must be between 1 and 65535.');
  const cwd = await mkdtemp(join(tmpdir(), 'sagecell-chat-'));
  const server = createApp(cwd);
  server.once('error', async (error) => {
    console.error(error.message);
    await rmdir(cwd).catch(() => {});
    process.exitCode = 1;
  });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      server.close(async () => { await rmdir(cwd).catch(() => {}); });
      server.closeAllConnections();
    });
  }
  server.listen(port, HOST, () => console.log(`SageCell is running at http://${HOST}:${port}/`));
  void checkSetup();
}
