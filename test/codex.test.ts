import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { askCodex } from '../codex.ts';

test('uses Luna for chat and transcription, Terra for grounded answers, and honors a model override', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'sagecell-codex-test-'));
  const executable = join(cwd, 'fake-codex');
  const originalModel = process.env.SAGECELL_MODEL;
  const originalExecutable = process.env.SAGECELL_CODEX;
  t.after(async () => {
    if (originalModel === undefined) delete process.env.SAGECELL_MODEL;
    else process.env.SAGECELL_MODEL = originalModel;
    if (originalExecutable === undefined) delete process.env.SAGECELL_CODEX;
    else process.env.SAGECELL_CODEX = originalExecutable;
    await rm(cwd, { recursive: true, force: true });
  });
  await writeFile(executable, `#!/usr/bin/env node
process.stdin.resume();
process.stdin.on('end', () => console.log(JSON.stringify({
  type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(process.argv.slice(2)) },
})));
`, { mode: 0o700 });
  process.env.SAGECELL_CODEX = executable;
  delete process.env.SAGECELL_MODEL;

  const signal = AbortSignal.timeout(5_000);
  const defaultArgs = JSON.parse(await askCodex('Validate model selection.', [], cwd, signal));
  assert.ok(defaultArgs.includes('--model=gpt-6-luna'));
  assert.ok(defaultArgs.includes('service_tier="default"'));

  const photo = join(cwd, 'photo.jpg');
  const page = join(cwd, 'page.jpg');
  const transcriptionArgs: string[] = JSON.parse(await askCodex('Validate transcription arguments.', [], cwd, signal, photo));
  assert.ok(transcriptionArgs.includes('--model=gpt-6-luna'));
  const answerArgs: string[] = JSON.parse(await askCodex('Validate answer arguments.', [], cwd, signal, photo, [page]));
  assert.ok(answerArgs.includes('--model=gpt-6.1-terra'));
  assert.deepEqual(answerArgs.filter(argument => argument.startsWith('--image=')), [`--image=${photo}`, `--image=${page}`]);
  const noPagesArgs: string[] = JSON.parse(await askCodex('Answer with a coverage gap.', [], cwd, signal, photo, []));
  assert.ok(noPagesArgs.includes('--model=gpt-6.1-terra'));

  process.env.SAGECELL_MODEL = 'gpt-6-luna';
  const overriddenArgs: string[] = JSON.parse(await askCodex('Validate photo arguments.', [], cwd, signal, photo, [page]));
  assert.ok(overriddenArgs.includes('--model=gpt-6-luna'));
});
