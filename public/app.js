// @ts-check
import { renderFormattedMessage, renderSageOutputs } from './format.js';

const cell = /** @type {HTMLFormElement} */ (document.querySelector('#cell'));
const prompt = /** @type {HTMLTextAreaElement} */ (document.querySelector('#prompt'));
const promptLabel = /** @type {HTMLLabelElement} */ (document.querySelector('#prompt-label'));
const language = /** @type {HTMLSelectElement} */ (document.querySelector('#language'));
const editor = /** @type {HTMLDivElement} */ (document.querySelector('#editor'));
const fullscreen = /** @type {HTMLButtonElement} */ (document.querySelector('#fullscreen'));
const evaluate = /** @type {HTMLButtonElement} */ (document.querySelector('#evaluate'));
const reset = /** @type {HTMLButtonElement} */ (document.querySelector('#reset'));
const output = /** @type {HTMLElement} */ (document.querySelector('#output'));
const conversation = /** @type {HTMLDivElement} */ (document.querySelector('#conversation'));
const status = /** @type {HTMLParagraphElement} */ (document.querySelector('#status'));
const lineNumbers = /** @type {HTMLPreElement} */ (document.querySelector('#line-numbers'));

const watchPhotos = /** @type {HTMLButtonElement} */ (document.querySelector('#watch-photos'));
const choosePhoto = /** @type {HTMLButtonElement} */ (document.querySelector('#choose-photo'));
const photoFile = /** @type {HTMLInputElement} */ (document.querySelector('#photo-file'));
const photoStatus = /** @type {HTMLElement} */ (document.querySelector('#photo-status'));
const photoTypes = new Map([
    ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'], ['png', 'image/png'],
    ['heic', 'image/heic'], ['heif', 'image/heif'],
]);

/** @typedef {FileSystemDirectoryHandle & { values(): AsyncIterable<FileSystemHandle> }} PhotoDirectory */
/** @type {AbortController | undefined} */
let watcher;

/** @type {{prompt: string, reply: string}[]} */
const history = [];
/** @type {AbortController | undefined} */
let request;
let visibleLineCount = 1;

function syncScroll() {
    lineNumbers.parentElement?.scrollTo(0, prompt.scrollTop);
}

function updateGutter() {
    const count = prompt.value.split('\n').length;
    if (visibleLineCount !== count) {
        lineNumbers.textContent = Array.from({ length: count }, (_, index) => index + 1).join('\n');
        visibleLineCount = count;
    }
    syncScroll();
}

function toggleEditor() {
    const expanded = editor.classList.toggle('expanded');
    fullscreen.setAttribute('aria-pressed', String(expanded));
    prompt.focus({ preventScroll: true });
}

prompt.addEventListener('input', updateGutter);
prompt.addEventListener('scroll', syncScroll);
fullscreen.addEventListener('click', toggleEditor);
try {
    const saved = localStorage.getItem('sagecell-language');
    if (saved && [...language.options].some(option => option.value === saved)) language.value = saved;
} catch {
    // Storage may be unavailable; keep the default language.
}
language.addEventListener('change', () => {
    updatePromptLabel();
    try { localStorage.setItem('sagecell-language', language.value); } catch { /* optional */ }
});
updatePromptLabel();

function updatePromptLabel() {
    promptLabel.textContent = language.value === 'chat'
        ? 'Ask the MATE4145 tutor a question below and press Evaluate. Answers follow the course material.'
        : `Type some ${language.selectedOptions[0].text} code below and press Evaluate.`;
}

window.addEventListener('pagehide', () => {
    watcher?.abort();
    request?.abort();
});

document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && editor.classList.contains('expanded')) {
        event.preventDefault();
        toggleEditor();
    } else if (event.key === 'F11' && editor.contains(document.activeElement)) {
        event.preventDefault();
        toggleEditor();
    } else if (event.key === 'Enter' && event.shiftKey && !event.isComposing && event.target === prompt) {
        event.preventDefault();
        if (!request) cell.requestSubmit();
    }
});

reset.addEventListener('click', () => {
    history.length = 0;
    conversation.replaceChildren();
    status.textContent = '';
    output.hidden = true;
    reset.hidden = true;
    prompt.focus();
});

const runnable = new Set(['sage', 'python', 'gap', 'gp', 'maxima', 'singular', 'octave', 'r', 'macaulay2']);

/** Appends a user prompt as plain text or a model reply with Markdown and LaTeX math formatting. */
function appendMessage(/** @type {string} */ label, /** @type {string} */ text) {
    const heading = document.createElement('strong');
    heading.textContent = label;
    if (label === 'Result') {
        const body = renderFormattedMessage(text);
        for (const block of body.querySelectorAll('pre[data-language]')) {
            const blockLanguage = /** @type {HTMLElement} */ (block).dataset.language ?? '';
            if (!runnable.has(blockLanguage)) continue;
            const run = document.createElement('button');
            run.type = 'button';
            run.className = 'run-code';
            run.textContent = `Run in ${blockLanguage === 'sage' ? 'Sage' : [...language.options].find(option => option.value === blockLanguage)?.text ?? blockLanguage}`;
            run.addEventListener('click', () => {
                if (request) return;
                language.value = blockLanguage;
                updatePromptLabel();
                prompt.value = block.textContent ?? '';
                updateGutter();
                cell.requestSubmit();
            });
            block.after(run);
        }
        conversation.append(heading, body);
    } else {
        const message = document.createElement('pre');
        message.textContent = text;
        conversation.append(heading, message);
    }
}

/** Summarizes Sage outputs as text so the tutor can discuss the computation in later questions. */
function outputsAsText(/** @type {{type: string, text?: string}[]} */ outputs) {
    return outputs.map(output => output.type === 'image' ? '[graphics]' : output.type === 'html' ? '[formatted output]' : output.text ?? '')
        .join('\n').trim() || '[no output]';
}

cell.addEventListener('submit', (event) => {
    event.preventDefault();
    if (request) {
        request.abort();
        return;
    }

    const text = prompt.value.trim();
    if (!text) {
        prompt.focus();
        return;
    }

    if (editor.classList.contains('expanded')) toggleEditor();
    void send(text);
});

choosePhoto.addEventListener('click', () => photoFile.click());
photoFile.addEventListener('change', () => {
    const file = photoFile.files?.[0];
    photoFile.value = '';
    if (file && !request) void send(`Photo: ${file.name}`, file);
});

/** Determines the photo type even when macOS omits the MIME type. */
function photoType(/** @type {string} */ name) {
    return photoTypes.get(name.split('.').pop()?.toLowerCase() || '');
}

/** Watches for finished photo exports while the tab is open. */
async function monitorPhotos(/** @type {PhotoDirectory} */ directory, /** @type {AbortSignal} */ signal) {
    const seen = new Set();
    for await (const entry of directory.values()) seen.add(entry.name);
    if (signal.aborted) return;
    photoStatus.textContent = `Watching ${directory.name}. New photos will be uploaded for analysis.`;

    /** @type {Map<string, string>} */
    let previous = new Map();
    while (!signal.aborted) {
        await new Promise(resolve => setTimeout(resolve, 2000));
        if (signal.aborted) return;
        const current = new Map();
        for await (const entry of directory.values()) {
            if (signal.aborted) return;
            // The Mac importer labels unsolicited assets with this prefix.
            if (entry.kind !== 'file' || entry.name.startsWith('unknown_') ||
                seen.has(entry.name) || !photoType(entry.name)) continue;
            let file;
            try {
                file = await (/** @type {FileSystemFileHandle} */ (entry)).getFile();
            } catch (error) {
                if (error instanceof DOMException && error.name === 'NotFoundError') continue;
                throw error;
            }
            if (signal.aborted) return;
            const stamp = `${file.size}:${file.lastModified}`;
            current.set(file.name, stamp);
            if (file.size > 0 && previous.get(file.name) === stamp && !request) {
                const accepted = await send(`Photo: ${file.name}`, file);
                if (accepted) seen.add(file.name);
                break;
            }
        }
        previous = current;
    }
}

watchPhotos.addEventListener('click', async () => {
    if (watcher) {
        watcher.abort();
        watcher = undefined;
        watchPhotos.textContent = 'Watch glasses folder…';
        photoStatus.textContent = 'Folder watch stopped.';
        return;
    }

    const picker = /** @type {Window & {showDirectoryPicker?: () => Promise<PhotoDirectory>}} */ (window).showDirectoryPicker;
    if (!picker) {
        photoStatus.textContent = 'Open SageCell in Chrome or Edge to watch a folder.';
        return;
    }
    watchPhotos.disabled = true;
    let directory;
    try {
        directory = await picker.call(window);
    } catch (error) {
        if (!(error instanceof DOMException && error.name === 'AbortError')) {
            photoStatus.textContent = 'SageCell could not open that folder.';
        }
        return;
    } finally {
        watchPhotos.disabled = false;
    }
    const controller = new AbortController();
    watcher = controller;
    watchPhotos.textContent = 'Stop watching';
    try {
        await monitorPhotos(directory, controller.signal);
    } catch {
        if (!controller.signal.aborted) photoStatus.textContent = 'SageCell lost access to the folder. Select it again.';
    } finally {
        if (watcher === controller) {
            watcher = undefined;
            watchPhotos.textContent = 'Watch glasses folder…';
        }
    }
});

/** Sends a prompt or photo through the same conversation view. */
async function send(/** @type {string} */ text, /** @type {File | undefined} */ file = undefined) {
    const contentType = file ? photoType(file.name) : 'application/json';
    if (!contentType || (file && file.size > 12 * 1024 * 1024)) {
        output.hidden = false;
        status.classList.add('error');
        status.textContent = `${text} — Use a JPEG, PNG or HEIC photo up to 12 MB.`;
        return true;
    }
    const controller = new AbortController();
    request = controller;
    output.hidden = false;
    reset.disabled = true;
    choosePhoto.disabled = true;
    evaluate.textContent = 'Stop';
    status.classList.remove('error');
    const code = !file && language.value !== 'chat' ? language.value : undefined;
    status.textContent = file ? `Reading ${file.name}…` : code ? 'Running on SageMathCell…' : 'The tutor is consulting the course material… (this can take a minute or two)';

    try {
        const response = await fetch(file ? '/api/photo' : code ? '/api/sage' : '/api/chat', {
            method: 'POST',
            headers: { 'Content-Type': contentType },
            body: file ?? JSON.stringify(code ? { code: text, language: code } : { prompt: text, history }),
            signal: controller.signal,
        });
        const data = await response.json();
        if (file && response.status === 429) {
            status.textContent = 'An evaluation is in progress. If you selected the photo manually, choose it again in a moment.';
            return false;
        }
        if (!response.ok) throw new Error(data.error || 'The local server could not answer.');

        if (code) {
            const name = language.selectedOptions[0].text;
            appendMessage(`${name} code`, text);
            const heading = document.createElement('strong');
            heading.textContent = 'Output';
            conversation.append(heading, renderSageOutputs(data.outputs));
            history.push({
                prompt: `I ran this ${name} code on SageMathCell:\n${text}`.slice(0, 16_000),
                reply: `Output:\n${outputsAsText(data.outputs)}`.slice(0, 8_000),
            });
        } else {
            appendMessage('You', text);
            appendMessage('Result', data.reply);
            history.push({ prompt: text, reply: data.reply.slice(0, 32_000) });
        }
        while (history.length > 8 || history.reduce((size, turn) => size + turn.prompt.length + turn.reply.length, 0) > 48_000) {
            history.shift();
        }

        if (!file && prompt.value.trim() === text) {
            prompt.value = '';
            updateGutter();
        }
        reset.hidden = false;
        status.textContent = 'Response received.';
    } catch (error) {
        status.classList.toggle('error', !controller.signal.aborted);
        status.textContent = controller.signal.aborted
            ? 'Request stopped.'
            : error instanceof TypeError
                ? 'Could not reach the local server. Check that it is running and try again.'
                : error instanceof Error ? error.message : 'The request failed.';
    } finally {
        request = undefined;
        evaluate.textContent = 'Evaluate';
        reset.disabled = false;
        choosePhoto.disabled = false;
        if (document.activeElement === evaluate) prompt.focus({ preventScroll: true });
    }
    return true;
}
