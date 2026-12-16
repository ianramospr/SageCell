import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type AddressInfo } from 'node:net';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { type askCodex } from '../codex.ts';
import { answerCourseChat, buildCourseMap } from '../mate4145.ts';
import { createApp } from '../server.ts';

const png = Uint8Array.from(Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aUyQAAAAASUVORK5CYII=',
  'base64',
));
const graphQuestion = {
  status: 'ready', language: null,
  questions: [{ text: 'Compare los tres retratos de fase de L29-ad43dcbf.', searchTerms: ['comparación visual de tres retratos de fase'] }],
};
const evidenceAnswer = {
  documented: [{ text: 'La diapositiva compara tres retratos de fase.', sources: [1] }],
  reasoning: 'El retrato derecho muestra trayectorias cerradas.',
  uncertainty: '',
};

async function start(t: TestContext, run: typeof askCodex) {
  const server = createApp(process.cwd(), run).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    origin,
    upload: (signal?: AbortSignal) => fetch(`${origin}/api/photo`, {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'image/png' }, body: png, signal,
    }),
  };
}

test('renders the graph-only slide from the original PDF and cites both physical page numbers', async (t) => {
  const pdf = fileURLToPath(new URL('../MATE4145/05_EDO_y_laboratorios.pdf', import.meta.url));
  const slide = execFileSync('pdftoppm', [
    '-f', '111', '-l', '111', '-singlefile', '-scale-to', '1600', '-jpeg', '-jpegopt', 'quality=88', pdf,
  ]);
  const paths: string[] = [];
  const run = t.mock.fn<typeof askCodex>(async (prompt, history, _cwd, _signal, photo, pages) => {
    assert.deepEqual(history, []);
    assert.ok(photo);
    assert.deepEqual(await readFile(photo), Buffer.from(png));
    if (!pages) return JSON.stringify(graphQuestion);

    assert.match(prompt, /Comparación visual de tres retratos de fase/);
    assert.ok(pages.length >= 1 && pages.length <= 3);
    assert.deepEqual(await readFile(pages[0]), slide);
    for (const page of pages) assert.ok((await stat(page)).size <= 512 * 1024);
    paths.push(photo, ...pages);
    return JSON.stringify(evidenceAnswer);
  });
  const { origin, upload } = await start(t, run);
  assert.equal((await fetch(`${origin}/MATE4145/05_EDO_y_laboratorios.pdf`)).status, 404);
  const response = await upload();
  assert.equal(response.status, 200);
  assert.match(response.headers.get('server-timing') ?? '', /photo;dur=[\d.]+, identify;dur=[\d.]+, retrieve;dur=[\d.]+, answer;dur=[\d.]+/);
  assert.match((await response.json()).reply,
    /Material del curso\n.*\[L29-ad43dcbf, p\. original 25; 05_EDO_y_laboratorios\.pdf, p\. 111\]\n\nRazonamiento derivado/);
  assert.equal(run.mock.callCount(), 2);
  for (const path of paths) await removed(path);
});

test('distinguishes duplicate lesson numbers by their full source IDs and uses an explicitly requested language', async (t) => {
  const run = t.mock.fn<typeof askCodex>(async (prompt, _history, _cwd, _signal, _photo, pages) => {
    if (!pages) {
      return JSON.stringify({ status: 'ready', language: 'English',
        questions: [{ text: 'In L20-4500404a, what is an interval of validity? Answer in English.', searchTerms: ['intervalo de validez'] }] });
    }
    assert.match(prompt, /"lesson":"L20-4500404a"/);
    assert.doesNotMatch(prompt, /L20-102f274a/);
    assert.match(prompt, /"language":"English"/);
    return JSON.stringify({ documented: [{ text: 'This slide gives an interval of validity.', sources: [1] }],
      reasoning: 'Check the interval against the expression in the photograph.', uncertainty: '',
      headings: ['Course material', 'Derived reasoning', 'Uncertainty and coverage'] });
  });
  const { upload } = await start(t, run);
  const response = await upload();
  assert.equal(response.status, 200);
  assert.match((await response.json()).reply, /^Course material\n.*\[L20-4500404a, p\. original \d+; 05_EDO_y_laboratorios\.pdf, p\. \d+\]/);
});

test('matches an augmented matrix to the original exercise when transcription abbreviates the identity block', async (t) => {
  const run: typeof askCodex = async (prompt, _history, _cwd, _signal, _photo, pages) => {
    if (!pages) {
      return JSON.stringify({ status: 'ready', language: null, questions: [{
        text: 'Sea A una matriz tal que la matriz 3 × 6 (A | I₃) es equivalente por filas a la matriz (I₃ | [[1, 4, 3], [1, 1, −5], [−6, 1, 2]]). Encuentre todas las soluciones del sistema A²x⃗ = [−1, 4, −5]ᵀ.',
        searchTerms: ['matrices equivalentes por filas', 'matriz identidad I₃', 'sistema lineal A al cuadrado x',
          'soluciones de sistemas lineales'],
      }] });
    }
    assert.match(prompt, /"source":1,"lesson":"L19-83ee3b08","originalPage":11,"pdfPage":39/);
    assert.match(prompt, /"lesson":"L19-83ee3b08","originalPage":8,"pdfPage":36/);
    return JSON.stringify({
      documented: [{ text: 'El ejercicio da una equivalencia por filas para la matriz aumentada.', sources: [1] }],
      reasoning: '', uncertainty: '',
    });
  };
  const { upload } = await start(t, run);
  const response = await upload();
  assert.equal(response.status, 200);
  assert.match((await response.json()).reply, /\[L19-83ee3b08, p\. original 11; 03_Transformaciones_y_bases\.pdf, p\. 39\]/);
});

test('matches an initial condition and signed power to the separable-equation exercise', async (t) => {
  const run: typeof askCodex = async (prompt, _history, _cwd, _signal, _photo, pages) => {
    if (!pages) {
      return JSON.stringify({ status: 'ready', language: null, questions: [{
        text: 'Resuelve el PVI dy/dt = -y^2, y(0) = -1. ¿Cuál es el intervalo de validez?',
        searchTerms: ['problema de valor inicial', 'ecuación diferencial ordinaria de variables separables',
          'intervalo maximal de validez de una solución con asíntota vertical'],
      }] });
    }
    assert.match(prompt, /"source":1,"lesson":"L24-7f18c214","originalPage":5,"pdfPage":70/);
    return JSON.stringify({
      documented: [{ text: 'La diapositiva resuelve el PVI mediante separación.', sources: [1] }],
      reasoning: '', uncertainty: '',
    });
  };
  const { upload } = await start(t, run);
  const response = await upload();
  assert.equal(response.status, 200);
  assert.match((await response.json()).reply, /\[L24-7f18c214, p\. original 5; 05_EDO_y_laboratorios\.pdf, p\. 70\]/);
});

test('the course corpus is complete: every indexed module PDF is present with the indexed page count', async () => {
  const index = await readFile(new URL('../MATE4145/00_INDICE.md', import.meta.url), 'utf8');
  const counts = new Map<string, number>();
  for (const [, module] of index.matchAll(/^- \S+ p\. \d+ = (\S+\.pdf) p\. \d+:/gm)) counts.set(module, (counts.get(module) ?? 0) + 1);
  assert.deepEqual([...counts.keys()].sort(), [
    '01_Fundamentos.pdf', '02_Sistemas_y_dependencia.pdf', '03_Transformaciones_y_bases.pdf',
    '04_Subespacios_determinantes_autovalores.pdf', '05_EDO_y_laboratorios.pdf',
  ]);
  for (const [module, pages] of counts) {
    const path = fileURLToPath(new URL(`../MATE4145/${module}`, import.meta.url));
    const info = execFileSync('pdfinfo', [path], { encoding: 'utf8' });
    assert.equal(Number(/^Pages:\s+(\d+)/m.exec(info)?.[1]), pages, module);
  }
});

test('the committed course map matches the current index', async () => {
  const index = await readFile(new URL('../MATE4145/00_INDICE.md', import.meta.url), 'utf8');
  const map = await readFile(new URL('../MATE4145/MAPA_DEL_CURSO.md', import.meta.url), 'utf8');
  assert.equal(map, buildCourseMap(index), 'Run `npm run index` to regenerate MATE4145/MAPA_DEL_CURSO.md.');
  assert.match(map, /### L15-7ce8e09f: .*\n\n02_Sistemas_y_dependencia\.pdf, pp\. 62–75/);
  assert.match(map, /- p\. 62 \(orig\. 1\): Definición \/ Un conjunto de vectores es linealmente/);
});

test('typed chat follows the course instructions, attaches the relevant slides and lets the agent navigate', async (t) => {
  const definition = execFileSync('pdftoppm', [
    '-f', '62', '-l', '62', '-singlefile', '-scale-to', '1600', '-jpeg', '-jpegopt', 'quality=88',
    fileURLToPath(new URL('../MATE4145/02_Sistemas_y_dependencia.pdf', import.meta.url)),
  ]);
  const directory = await mkdtemp(join(tmpdir(), 'sagecell-chat-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const history = [{ prompt: 'Hola', reply: '¿Qué tema quieres estudiar?' }];
  const run = t.mock.fn<typeof askCodex>(async (prompt, context, cwd, _signal, photo, pages, options) => {
    assert.equal(cwd, directory);
    assert.equal(photo, undefined);
    assert.deepEqual(context, history);
    assert.deepEqual(options, { shell: true });
    assert.match(prompt, /Eres mi tutor de MATE4145/);
    assert.match(prompt, /## Procedimiento del curso/);
    assert.match(prompt, /```sage/);
    assert.match(prompt, /# MATE4145: mapa del curso/);
    assert.match(prompt, /\[L15-7ce8e09f, p\. original 1; 02_Sistemas_y_dependencia\.pdf, p\. 62\] .* IMAGEN ADJUNTA #\d/);
    assert.match(prompt, /PREGUNTA ACTUAL DEL ESTUDIANTE:\n¿Cuándo es un conjunto de vectores linealmente independiente\?$/);
    assert.ok(pages && pages.length >= 1 && pages.length <= 3);
    const attached = await Promise.all(pages.map(page => readFile(page)));
    assert.ok(attached.some(image => image.equals(definition)), 'the definition slide is attached');
    return '## Material del curso\n…';
  });
  const reply = await answerCourseChat(run, '¿Cuándo es un conjunto de vectores linealmente independiente?', history,
    directory, AbortSignal.timeout(20_000));
  assert.equal(reply, '## Material del curso\n…');
  assert.equal(run.mock.callCount(), 1);
});

test('asks for clarification of essential unreadable notation after one call', async (t) => {
  const run = t.mock.fn<typeof askCodex>(async () => JSON.stringify({
    status: 'unclear', language: null, message: 'No distingo si el coeficiente es −2 o 2. ¿Puedes enviar una foto más nítida?',
  }));
  const { upload } = await start(t, run);
  const response = await upload();
  assert.equal(response.status, 200);
  assert.match((await response.json()).reply, /−2 o 2/);
  assert.equal(run.mock.callCount(), 1);
});

for (const [description, documented] of [
  ['an unknown attachment number', [{ text: 'Definición fabricada.', sources: [4] }]],
  ['a forged inline citation', [{ text: 'Definición fabricada. [L29-ad43dcbf, p. original 24; 05_EDO_y_laboratorios.pdf, p. 111]', sources: [1] }]],
] as const) {
  test(`rejects ${description} without returning the unverified answer`, async (t) => {
    const run: typeof askCodex = async (_prompt, _history, _cwd, _signal, _photo, pages) => {
      if (!pages) return JSON.stringify(graphQuestion);
      assert.ok(pages.length > 0);
      return JSON.stringify({ ...evidenceAnswer, documented });
    };
    const { upload } = await start(t, run);
    const response = await upload();
    assert.equal(response.status, 200);
    const { reply } = await response.json();
    assert.match(reply, /No se pudo verificar la respuesta o sus citas/);
    assert.doesNotMatch(reply, /Definición fabricada|\[L29-ad43dcbf/);
  });
}

async function removed(path: string) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const exists = await stat(path).then(() => true, (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return false;
      throw error;
    });
    if (!exists) return;
    await delay(10);
  }
  assert.fail('Temporary attachment was not removed.');
}

for (const stage of ['identify', 'answer'] as const) {
  test(`cancels the ${stage} Codex call on disconnect and cleans up attachments`, { timeout: 5_000 }, async (t) => {
    const entered = Promise.withResolvers<string[]>();
    const cancelled = Promise.withResolvers<void>();
    const run = t.mock.fn<typeof askCodex>(async (_prompt, _history, _cwd, signal, photo, pages) => {
      if (signal.aborted) throw signal.reason;
      if (retry) return JSON.stringify({ status: 'no_question', language: null, message: 'Sin pregunta.' });
      if (!pages && stage === 'answer') return JSON.stringify(graphQuestion);
      assert.ok(photo);
      if (stage === 'answer') assert.ok(pages?.length);
      entered.resolve([photo, ...(pages ?? [])]);
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => {
          reject(signal.reason);
          cancelled.resolve();
        }, { once: true });
      });
    });
    let retry = false;
    const { upload } = await start(t, run);
    const controller = new AbortController();
    const request = upload(controller.signal);
    const paths = await entered.promise;
    assert.equal((await upload()).status, 429);
    controller.abort();
    await assert.rejects(request, { name: 'AbortError' });
    await cancelled.promise;
    for (const path of paths) await removed(path);
    assert.equal(run.mock.callCount(), stage === 'identify' ? 1 : 2);
    retry = true;
    assert.equal((await upload()).status, 200);
  });
}
