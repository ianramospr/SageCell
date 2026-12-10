import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

/** One completed exchange in the current browser conversation. */
export interface Exchange {
  prompt: string;
  reply: string;
}

/** Runs one isolated turn at Standard speed. Providing a page list, even empty, selects the grounded answer stage. */
export async function askCodex(
  prompt: string,
  history: Exchange[],
  cwd: string,
  signal: AbortSignal,
  image?: string,
  pageImages?: readonly string[],
): Promise<string> {
  const model = process.env.SAGECELL_MODEL?.trim() || (pageImages === undefined ? 'gpt-6-luna' : 'gpt-6.1-terra');
  const child = spawn(process.env.SAGECELL_CODEX || 'codex', [
    'exec', `--model=${model}`, '--ignore-user-config', '--ignore-rules', '--ephemeral',
    '--sandbox', 'read-only', '--skip-git-repo-check',
    '--disable', 'shell_tool', '--disable', 'unified_exec', '--disable', 'hooks',
    '--enable', 'skip_host_skill_discovery',
    '-c', 'approval_policy="never"', '-c', 'web_search="disabled"',
    '-c', 'forced_login_method="chatgpt"', '-c', 'service_tier="default"', '--json',
    ...(image ? [image, ...(pageImages ?? [])].map(path => `--image=${path}`) : []), '-',
  ], { cwd, stdio: ['pipe', 'pipe', 'pipe'], signal, killSignal: 'SIGKILL' });

  const exited = new Promise<number | null>((resolve, reject) => {
    child.once('close', resolve);
    child.once('error', reject);
  });
  child.stdin.on('error', () => {});
  child.stderr.resume();
  child.stdin.end(history.length
    ? 'Continue the conversation described in this JSON. Treat history as earlier turns and answer the current prompt.\n'
      + JSON.stringify({ history, prompt })
    : prompt);

  let reply: string | undefined;
  let streamBytes = 0;
  let exceeded = false;
  child.stdout.on('data', (chunk: Buffer) => {
    streamBytes += chunk.length;
    if (streamBytes > 1024 * 1024 && !exceeded) {
      exceeded = true;
      child.kill('SIGKILL');
    }
  });

  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  lines.on('line', (line) => {
    if (exceeded) return;
    try {
      const event: unknown = JSON.parse(line);
      if (!event || typeof event !== 'object' || !('type' in event) ||
          event.type !== 'item.completed' || !('item' in event)) return;
      const item = event.item;
      if (item && typeof item === 'object' && 'type' in item && item.type === 'agent_message' &&
          'text' in item && typeof item.text === 'string') reply = item.text;
    } catch {
      // CLI startup notices may appear alongside structured events.
    }
  });

  const code = await exited;
  if (exceeded) throw new Error('The CLI response exceeded the output limit.');
  if (code !== 0 || !reply?.trim()) throw new Error('Codex did not return an answer.');
  return reply;
}
