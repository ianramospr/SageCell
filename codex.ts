import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';

/** One completed exchange in the current browser conversation. */
export interface Exchange {
  prompt: string;
  reply: string;
}

export interface CodexOptions {
  /** Lets the agent run sandboxed shell commands (workspace-write in cwd, no network) to navigate the course files. */
  shell?: boolean;
}

const executable = () => process.env.SAGECELL_CODEX || 'codex';
const execFileAsync = promisify(execFile);

/** Runs a short CLI query with stdin closed, so the CLI never waits for input. */
function run(file: string, args: string[], options: { timeout: number }) {
  const pending = execFileAsync(file, args, options);
  pending.child.stdin?.end();
  return pending;
}

/** Features and flags differ between Codex CLI versions; unknown ones make `codex exec` fail. */
let capabilities: Promise<{ features: Set<string>; flags: Set<string> }> | undefined;
function detectCapabilities() {
  capabilities ??= (async () => {
    const [features, help] = await Promise.all([
      run(executable(), ['features', 'list'], { timeout: 15_000 }).then(result => result.stdout, () => ''),
      run(executable(), ['exec', '--help'], { timeout: 15_000 }).then(result => result.stdout, () => ''),
    ]);
    return {
      features: new Set(features.split('\n').map(line => line.trim().split(/\s+/)[0]).filter(Boolean)),
      flags: new Set(help.match(/--[a-z][a-z-]+/g) ?? []),
    };
  })();
  return capabilities;
}

/** Resets cached CLI capabilities (used by tests that swap the executable). */
export function resetCodexCapabilities() {
  capabilities = undefined;
}

async function buildArgs(model: string | undefined, images: string[], options: CodexOptions) {
  const { features, flags } = await detectCapabilities();
  const feature = (mode: '--enable' | '--disable', name: string) => features.has(name) ? [mode, name] : [];
  const flag = (name: string) => flags.has(name) ? [name] : [];
  return [
    'exec', ...(model ? [`--model=${model}`] : []), ...flag('--ignore-user-config'), ...flag('--ignore-rules'),
    ...flag('--ephemeral'), '--sandbox', options.shell ? 'workspace-write' : 'read-only', '--skip-git-repo-check',
    ...(options.shell ? [] : [...feature('--disable', 'shell_tool'), ...feature('--disable', 'unified_exec')]),
    ...feature('--disable', 'hooks'), ...feature('--disable', 'apps'), ...feature('--enable', 'skip_host_skill_discovery'),
    ...feature('--disable', 'browser_use'), ...feature('--disable', 'browser_use_external'),
    '-c', 'approval_policy="never"', '-c', 'web_search="disabled"',
    '-c', 'forced_login_method="chatgpt"', '-c', 'service_tier="default"',
    '-c', 'suppress_unstable_features_warning=true', '--json',
    ...images.map(path => `--image=${path}`), '-',
  ];
}

class CodexError extends Error {
  readonly modelRejected: boolean;
  constructor(message: string, modelRejected = false) {
    super(message);
    this.modelRejected = modelRejected;
  }
}

async function exec(args: string[], input: string, cwd: string, signal: AbortSignal): Promise<string> {
  const child = spawn(executable(), args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], signal, killSignal: 'SIGKILL' });
  const exited = new Promise<number | null>((resolve, reject) => {
    child.once('close', resolve);
    child.once('error', reject);
  });
  child.stdin.on('error', () => {});
  let stderr = '';
  child.stderr.on('data', (chunk: Buffer) => { if (stderr.length < 8_000) stderr += chunk.toString(); });
  child.stdin.end(input);

  let reply: string | undefined;
  let failure: string | undefined;
  let streamBytes = 0;
  let exceeded = false;
  child.stdout.on('data', (chunk: Buffer) => {
    streamBytes += chunk.length;
    if (streamBytes > 8 * 1024 * 1024 && !exceeded) {
      exceeded = true;
      child.kill('SIGKILL');
    }
  });

  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  lines.on('line', (line) => {
    if (exceeded) return;
    try {
      const event = JSON.parse(line);
      if (event?.type === 'turn.failed' && typeof event.error?.message === 'string') failure = event.error.message;
      if (event?.type === 'error' && typeof event.message === 'string') failure = event.message;
      const item = event?.type === 'item.completed' ? event.item : undefined;
      if (item?.type === 'agent_message' && typeof item.text === 'string') reply = item.text;
    } catch {
      // CLI startup notices may appear alongside structured events.
    }
  });

  let code: number | null;
  try {
    code = await exited;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new CodexError('Codex CLI was not found. Install it (npm install -g @openai/codex) and run `codex login`.');
    }
    throw error;
  }
  if (exceeded) throw new CodexError('The CLI response exceeded the output limit.');
  if (code === 0 && reply?.trim()) return reply;
  const detail = failure ?? stderr.split('\n').map(line => line.trim()).filter(line => /error|login|auth/i.test(line)).at(-1);
  if (detail && /not logged in|login|unauthori[sz]ed|401/i.test(detail)) {
    throw new CodexError('Codex is not signed in. Run `codex login` in a terminal with your ChatGPT account.');
  }
  throw new CodexError(detail ? `Codex: ${detail}` : 'Codex did not return an answer.',
    !!detail && /model/i.test(detail) && /not (supported|found|available)|does not exist|access/i.test(detail));
}

/**
 * Runs one isolated turn at Standard speed. Providing a page list, even empty, selects the grounded answer model.
 * If the account cannot use the default model, the turn is retried with the CLI's own default model.
 */
export async function askCodex(
  prompt: string,
  history: Exchange[],
  cwd: string,
  signal: AbortSignal,
  image?: string,
  pageImages?: readonly string[],
  options: CodexOptions = {},
): Promise<string> {
  const override = process.env.SAGECELL_MODEL?.trim();
  const model = override || (pageImages === undefined ? 'gpt-6-luna' : 'gpt-6.1-terra');
  const images = [...(image ? [image] : []), ...(pageImages ?? [])];
  const input = history.length
    ? 'Continue the conversation described in this JSON. Treat history as earlier turns and answer the current prompt.\n'
      + JSON.stringify({ history, prompt })
    : prompt;
  try {
    return await exec(await buildArgs(model, images, options), input, cwd, signal);
  } catch (error) {
    if (override || !(error instanceof CodexError) || !error.modelRejected || signal.aborted) throw error;
    console.warn(`Model ${model} is not available for this account; using the Codex CLI default model.`);
    return exec(await buildArgs(undefined, images, options), input, cwd, signal);
  }
}

/** Reports problems that would stop the tutor from working, for the startup banner. */
export async function checkCodex(): Promise<string | undefined> {
  try {
    const { stdout, stderr } = await run(executable(), ['login', 'status'], { timeout: 15_000 });
    const status = stdout + stderr;
    if (!/logged in/i.test(status) || /not logged in/i.test(status)) {
      return 'Codex CLI is not signed in. Run `codex login` and choose "Sign in with ChatGPT".';
    }
    if (!/chatgpt/i.test(status)) return 'Codex CLI is signed in without ChatGPT. Run `codex logout`, then `codex login` with your ChatGPT account.';
    return undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return 'Codex CLI was not found. Install it with `npm install -g @openai/codex` (or `brew install codex`), then run `codex login`.';
    }
    return 'Codex CLI is not signed in. Run `codex login` and choose "Sign in with ChatGPT".';
  }
}
