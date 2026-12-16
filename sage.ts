/** Runs code on the public SageMathCell service through its Jupyter kernel API. */

export type SageOutput =
  | { type: 'stdout' | 'stderr' | 'text' | 'error'; text: string }
  | { type: 'html'; html: string }
  | { type: 'image'; src: string };

export const sageLanguages = new Map([
  ['sage', 'Sage'], ['gap', 'GAP'], ['gp', 'GP'], ['html', 'HTML'], ['macaulay2', 'Macaulay2'],
  ['maxima', 'Maxima'], ['octave', 'Octave'], ['python', 'Python'], ['r', 'R'], ['singular', 'Singular'],
]);

const server = (process.env.SAGECELL_SERVER || 'https://sagecell.sagemath.org').replace(/\/+$/, '');
const maxImageBytes = 4 * 1024 * 1024;
const maxOutputChars = 200_000;
const imageTypes = new Map([['png', 'image/png'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'], ['gif', 'image/gif'], ['svg', 'image/svg+xml']]);

/** Wraps non-Sage input the same way the SageMathCell page does, using Sage's interfaces. */
export function wrapCode(code: string, language: string): string {
  const literal = JSON.stringify(code);
  if (language === 'sage') return code;
  if (language === 'python') return `exec(${literal}, {'__name__': '__main__'})`;
  if (language === 'html') return `html(${literal})`;
  if (sageLanguages.has(language)) return `print(${language}.eval(${literal}))`;
  throw new Error('Unsupported language.');
}

const stripAnsi = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, '');

async function fetchImage(base: string, name: string, signal: AbortSignal): Promise<SageOutput | undefined> {
  const extension = name.split('?')[0].split('.').pop()?.toLowerCase() ?? '';
  const type = imageTypes.get(extension);
  if (!type || !/^[\w.-]+(\?[\w.=&-]*)?$/.test(name)) return undefined;
  const response = await fetch(`${base}/files/${name}`, { signal });
  if (!response.ok) return undefined;
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > maxImageBytes) return { type: 'error', text: 'The image is too large to display.' };
  return { type: 'image', src: `data:${type};base64,${bytes.toString('base64')}` };
}

/** Executes one cell in a fresh kernel and collects its outputs in order. */
export async function runSage(code: string, language: string, signal: AbortSignal): Promise<SageOutput[]> {
  const source = wrapCode(code, language);
  const created = await fetch(`${server}/kernel`, {
    method: 'POST', body: new URLSearchParams({ accepted_tos: 'true' }), signal,
  });
  if (!created.ok) throw new Error(`SageMathCell returned HTTP ${created.status}.`);
  const kernel: unknown = await created.json();
  if (!kernel || typeof kernel !== 'object' || !('ws_url' in kernel) || !('id' in kernel) ||
      typeof kernel.ws_url !== 'string' || typeof kernel.id !== 'string' || !/^[\w-]+$/.test(kernel.id)) {
    throw new Error('SageMathCell returned an invalid kernel.');
  }
  const wsBase = new URL(kernel.ws_url, server);
  if (wsBase.protocol !== 'wss:' && wsBase.protocol !== 'ws:') throw new Error('SageMathCell returned an invalid kernel.');
  const channels = new URL(`kernel/${kernel.id}/channels`, wsBase);
  const files = `${channels.href.replace(/^ws/, 'http').replace(/\/channels$/, '')}`;

  const outputs: SageOutput[] = [];
  const pending: Promise<void>[] = [];
  let size = 0;
  const push = (output: SageOutput) => {
    size += 'text' in output ? output.text.length : 'html' in output ? output.html.length : output.src.length;
    if (size > maxOutputChars + maxImageBytes * 2) return;
    const last = outputs.at(-1);
    if (last && last.type === output.type && (output.type === 'stdout' || output.type === 'stderr') && 'text' in last) {
      last.text += output.text;
    } else {
      outputs.push(output);
    }
  };
  const msgId = crypto.randomUUID();

  await new Promise<void>((resolve, reject) => {
    const socket = new WebSocket(channels);
    const abort = () => { socket.close(); reject(signal.reason ?? new Error('Aborted.')); };
    if (signal.aborted) return abort();
    signal.addEventListener('abort', abort, { once: true });
    const finish = (error?: Error) => {
      signal.removeEventListener('abort', abort);
      socket.close();
      if (error) reject(error);
      else resolve();
    };
    socket.addEventListener('open', () => socket.send(JSON.stringify({
      header: { msg_id: msgId, username: '', session: crypto.randomUUID(), msg_type: 'execute_request', version: '5.2' },
      parent_header: {}, metadata: {}, channel: 'shell',
      content: { code: source, silent: false, user_expressions: {}, allow_stdin: false },
    })));
    socket.addEventListener('error', () => finish(new Error('Could not connect to SageMathCell.')));
    socket.addEventListener('close', () => finish(new Error('SageMathCell closed the connection before finishing.')));
    socket.addEventListener('message', (event) => {
      let message;
      try {
        message = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (message?.parent_header?.msg_id !== msgId) return;
      const content = message.content ?? {};
      switch (message.msg_type) {
        case 'stream':
          if (typeof content.text === 'string') push({ type: content.name === 'stderr' ? 'stderr' : 'stdout', text: content.text });
          break;
        case 'display_data':
        case 'execute_result': {
          const data = content.data ?? {};
          if (typeof data['text/image-filename'] === 'string') {
            const index = outputs.length;
            outputs.push({ type: 'text', text: '' });
            pending.push(fetchImage(files, data['text/image-filename'], signal).then(image => {
              outputs[index] = image ?? { type: 'text', text: '' };
            }));
          } else if (typeof data['image/png'] === 'string') {
            push({ type: 'image', src: `data:image/png;base64,${data['image/png']}` });
          } else if (typeof data['text/html'] === 'string') {
            push({ type: 'html', html: data['text/html'] });
          } else if (typeof data['text/plain'] === 'string') {
            push({ type: 'text', text: data['text/plain'] });
          }
          break;
        }
        case 'error':
          push({ type: 'error', text: stripAnsi(Array.isArray(content.traceback) && content.traceback.length
            ? content.traceback.join('\n') : `${content.ename}: ${content.evalue}`) });
          break;
        case 'execute_reply':
          if (content.status === 'error' && !outputs.some(output => output.type === 'error' || output.type === 'stderr')) {
            push({ type: 'error', text: `${content.ename}: ${content.evalue}` });
          }
          break;
        case 'status':
          if (content.execution_state === 'idle') {
            Promise.all(pending).then(() => finish(), (error: Error) => finish(error));
          }
          break;
      }
    });
  });
  return outputs.filter(output => !('text' in output) || output.text !== '');
}
