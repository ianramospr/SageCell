import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { askCodex, resetCodexCapabilities } from '../codex.ts';

/** A fake CLI that echoes its exec arguments and advertises a fixed set of features and flags. */
async function fakeCodex(t: TestContext, rejectModels = '') {
  const cwd = await mkdtemp(join(tmpdir(), 'sagecell-codex-test-'));
  const executable = join(cwd, 'fake-codex');
  const originalModel = process.env.SAGECELL_MODEL;
  const originalExecutable = process.env.SAGECELL_CODEX;
  t.after(async () => {
    if (originalModel === undefined) delete process.env.SAGECELL_MODEL;
    else process.env.SAGECELL_MODEL = originalModel;
    if (originalExecutable === undefined) delete process.env.SAGECELL_CODEX;
    else process.env.SAGECELL_CODEX = originalExecutable;
    resetCodexCapabilities();
    await rm(cwd, { recursive: true, force: true });
  });
  await writeFile(executable, `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] === 'features') { console.log('shell_tool  stable  true\\nhooks  stable  true'); process.exit(0); }
if (args.includes('--help')) { console.log('--ignore-user-config --ephemeral --image'); process.exit(0); }
process.stdin.resume();
process.stdin.on('end', () => {
  const model = args.find(arg => arg.startsWith('--model='));
  if (model && ${JSON.stringify(rejectModels)}.split(',').includes(model.slice(8))) {
    console.log(JSON.stringify({ type: 'turn.failed', error: { message: \`The '\${model.slice(8)}' model is not supported when using Codex with a ChatGPT account.\` } }));
    process.exit(1);
  }
  console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(args) } }));
});
`, { mode: 0o700 });
  process.env.SAGECELL_CODEX = executable;
  delete process.env.SAGECELL_MODEL;
  resetCodexCapabilities();
  return cwd;
}

test('uses Luna for chat and transcription, Terra for grounded answers, and honors a model override', async (t) => {
  const cwd = await fakeCodex(t);
  const signal = AbortSignal.timeout(10_000);
  const defaultArgs: string[] = JSON.parse(await askCodex('Validate model selection.', [], cwd, signal));
  assert.ok(defaultArgs.includes('--model=gpt-6-luna'));
  assert.ok(defaultArgs.includes('service_tier="default"'));
  assert.ok(defaultArgs.includes('--ignore-user-config'));
  assert.ok(!defaultArgs.includes('--ignore-rules'), 'flags missing from this CLI version are omitted');
  assert.deepEqual(defaultArgs.slice(defaultArgs.indexOf('--disable'), defaultArgs.indexOf('--disable') + 2), ['--disable', 'shell_tool']);
  assert.ok(!defaultArgs.includes('apps'), 'features missing from this CLI version are omitted');
  assert.equal(defaultArgs[defaultArgs.indexOf('--sandbox') + 1], 'read-only');

  const photo = join(cwd, 'photo.jpg');
  const page = join(cwd, 'page.jpg');
  const transcriptionArgs: string[] = JSON.parse(await askCodex('Validate transcription arguments.', [], cwd, signal, photo));
  assert.ok(transcriptionArgs.includes('--model=gpt-6-luna'));
  const answerArgs: string[] = JSON.parse(await askCodex('Validate answer arguments.', [], cwd, signal, photo, [page]));
  assert.ok(answerArgs.includes('--model=gpt-6.1-terra'));
  assert.deepEqual(answerArgs.filter(argument => argument.startsWith('--image=')), [`--image=${photo}`, `--image=${page}`]);
  const noPagesArgs: string[] = JSON.parse(await askCodex('Answer with a coverage gap.', [], cwd, signal, photo, []));
  assert.ok(noPagesArgs.includes('--model=gpt-6.1-terra'));

  const shellArgs: string[] = JSON.parse(await askCodex('Navigate the course.', [], cwd, signal, undefined, [page], { shell: true }));
  assert.equal(shellArgs[shellArgs.indexOf('--sandbox') + 1], 'workspace-write');
  assert.ok(!shellArgs.includes('shell_tool'));

  process.env.SAGECELL_MODEL = 'gpt-6-luna';
  const overriddenArgs: string[] = JSON.parse(await askCodex('Validate photo arguments.', [], cwd, signal, photo, [page]));
  assert.ok(overriddenArgs.includes('--model=gpt-6-luna'));
});

test('falls back to the CLI default model when the account cannot use the default one', async (t) => {
  const cwd = await fakeCodex(t, 'gpt-6-luna');
  const signal = AbortSignal.timeout(10_000);
  t.mock.method(console, 'warn', () => {});
  const args: string[] = JSON.parse(await askCodex('Hello', [], cwd, signal));
  assert.ok(!args.some(argument => argument.startsWith('--model=')));

  process.env.SAGECELL_MODEL = 'gpt-6-luna';
  await assert.rejects(askCodex('Hello', [], cwd, signal), /not supported/);
});
