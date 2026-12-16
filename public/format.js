/**
 * Safely renders Markdown and LaTeX math into a DOM element without innerHTML.
 * Preserves LaTeX delimiters for KaTeX auto-render.
 */

const INLINE_TOKEN_SOURCE = String.raw`(\\\([\s\S]*?\\\)|\$[^$\n]+?\$|` + '`[^`\\n]+?`' + String.raw`|\*\*[^*\n]+?\*\*|\*[^*\n]+?\*)`;

/**
 * Appends inline-formatted nodes (math, code, bold, italic, plain text) to a parent element.
 * @param {HTMLElement} parent
 * @param {string} text
 */
function appendInline(parent, text) {
    const tokenRe = new RegExp(INLINE_TOKEN_SOURCE, 'g');
    let lastIndex = 0;
    let match;
    while ((match = tokenRe.exec(text)) !== null) {
        if (match.index > lastIndex) {
            parent.append(document.createTextNode(text.slice(lastIndex, match.index)));
        }
        const token = match[0];
        if (token.startsWith('\\(') || token.startsWith('$')) {
            // Keep math delimiters intact for KaTeX auto-render
            parent.append(document.createTextNode(token));
        } else if (token.startsWith('`')) {
            const code = document.createElement('code');
            code.textContent = token.slice(1, -1);
            parent.append(code);
        } else if (token.startsWith('**')) {
            const strong = document.createElement('strong');
            appendInline(strong, token.slice(2, -2));
            parent.append(strong);
        } else if (token.startsWith('*')) {
            const em = document.createElement('em');
            appendInline(em, token.slice(1, -1));
            parent.append(em);
        }
        lastIndex = tokenRe.lastIndex;
    }
    if (lastIndex < text.length) {
        parent.append(document.createTextNode(text.slice(lastIndex)));
    }
}

/**
 * Renders a Markdown + LaTeX string into a container element.
 * @param {string} text
 * @returns {HTMLDivElement}
 */
export function renderFormattedMessage(text) {
    const container = document.createElement('div');
    container.className = 'message-body';

    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    let i = 0;

    while (i < lines.length) {
        const line = lines[i];

        // Skip blank lines
        if (!line.trim()) {
            i++;
            continue;
        }

        // Fenced code block
        if (line.trimStart().startsWith('```')) {
            const fenceLanguage = line.trim().slice(3).trim().toLowerCase();
            const codeLines = [];
            i++;
            while (i < lines.length && !lines[i].trimStart().startsWith('```')) {
                codeLines.push(lines[i]);
                i++;
            }
            if (i < lines.length) i++;
            const pre = document.createElement('pre');
            const code = document.createElement('code');
            code.textContent = codeLines.join('\n');
            if (/^[a-z0-9]+$/.test(fenceLanguage)) pre.dataset.language = fenceLanguage;
            pre.append(code);
            container.append(pre);
            continue;
        }

        // Multi-line display math: \[ ... \] or $$ ... $$
        const trimmed = line.trim();
        if (trimmed.startsWith('\\[') || trimmed.startsWith('$$')) {
            const closeDelim = trimmed.startsWith('\\[') ? '\\]' : '$$';
            const mathLines = [line];
            if (!trimmed.endsWith(closeDelim) || trimmed === (trimmed.startsWith('\\[') ? '\\[' : '$$')) {
                i++;
                while (i < lines.length) {
                    mathLines.push(lines[i]);
                    if (lines[i].includes(closeDelim)) {
                        i++;
                        break;
                    }
                    i++;
                }
            } else {
                i++;
            }
            const div = document.createElement('div');
            div.className = 'math-block';
            div.textContent = mathLines.join('\n');
            container.append(div);
            continue;
        }

        // Headings (#, ##, ###)
        const headingMatch = /^(#{1,3})\s+(.*)$/.exec(line);
        if (headingMatch) {
            const tag = `h${Math.min(headingMatch[1].length + 2, 5)}`;
            const h = document.createElement(tag);
            appendInline(h, headingMatch[2]);
            container.append(h);
            i++;
            continue;
        }

        // Blockquote
        if (line.startsWith('> ')) {
            const quoteLines = [];
            while (i < lines.length && lines[i].startsWith('> ')) {
                quoteLines.push(lines[i].slice(2));
                i++;
            }
            const bq = document.createElement('blockquote');
            appendInline(bq, quoteLines.join(' '));
            container.append(bq);
            continue;
        }

        // Unordered list
        if (/^[-*]\s+/.test(line)) {
            const ul = document.createElement('ul');
            while (i < lines.length && /^[-*]\s+/.test(lines[i])) {
                const li = document.createElement('li');
                appendInline(li, lines[i].replace(/^[-*]\s+/, ''));
                ul.append(li);
                i++;
            }
            container.append(ul);
            continue;
        }

        // Ordered list
        if (/^\d+\.\s+/.test(line)) {
            const ol = document.createElement('ol');
            ol.start = Number(/^(\d+)/.exec(line)?.[1] ?? 1);
            while (i < lines.length && /^\d+\.\s+/.test(lines[i])) {
                const li = document.createElement('li');
                appendInline(li, lines[i].replace(/^\d+\.\s+/, ''));
                ol.append(li);
                i++;
            }
            container.append(ol);
            continue;
        }

        // Paragraph: collect contiguous non-blank, non-block lines
        const paraLines = [];
        while (
            i < lines.length &&
            lines[i].trim() &&
            !lines[i].trimStart().startsWith('```') &&
            !lines[i].trim().startsWith('\\[') &&
            !lines[i].trim().startsWith('$$') &&
            !/^#{1,3}\s+/.test(lines[i]) &&
            !lines[i].startsWith('> ') &&
            !/^[-*]\s+/.test(lines[i]) &&
            !/^\d+\.\s+/.test(lines[i])
        ) {
            paraLines.push(lines[i]);
            i++;
        }
        if (paraLines.length === 0) {
            i++;
            continue;
        }
        const p = document.createElement('p');
        appendInline(p, paraLines.join(' '));
        container.append(p);
    }

    renderMath(container);
    return container;
}

/** Renders LaTeX math in an element if KaTeX auto-render is loaded. */
function renderMath(/** @type {HTMLElement} */ element) {
    const render = /** @type {any} */ (window).renderMathInElement;
    if (typeof render === 'function') {
        render(element, {
            delimiters: [
                { left: '$$', right: '$$', display: true },
                { left: '\\[', right: '\\]', display: true },
                { left: '\\(', right: '\\)', display: false },
                { left: '$', right: '$', display: false },
            ],
            throwOnError: false,
        });
    }
}

const SAFE_TAGS = new Set(['b', 'i', 'em', 'strong', 'u', 'p', 'div', 'span', 'br', 'hr', 'table', 'thead', 'tbody',
    'tr', 'td', 'th', 'ul', 'ol', 'li', 'pre', 'code', 'sub', 'sup', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'a']);

/** Copies only allow-listed elements and text from untrusted HTML; drops scripts, styles, events and other attributes. */
function appendSafeHtml(/** @type {Node} */ parent, /** @type {Node} */ source) {
    for (const node of source.childNodes) {
        if (node.nodeType === Node.TEXT_NODE) {
            parent.appendChild(document.createTextNode(node.textContent ?? ''));
        } else if (node instanceof Element) {
            const tag = node.tagName.toLowerCase();
            if (tag === 'script' || tag === 'style') continue;
            if (!SAFE_TAGS.has(tag)) {
                appendSafeHtml(parent, node);
                continue;
            }
            const copy = document.createElement(tag);
            const href = node.getAttribute('href');
            if (copy instanceof HTMLAnchorElement && href && /^https?:\/\//i.test(href)) {
                copy.href = href;
                copy.target = '_blank';
                copy.rel = 'noopener noreferrer';
            }
            appendSafeHtml(copy, node);
            parent.appendChild(copy);
        }
    }
}

/**
 * Renders the outputs of a SageMathCell computation.
 * @param {{type: string, text?: string, html?: string, src?: string}[]} outputs
 * @returns {HTMLDivElement}
 */
export function renderSageOutputs(outputs) {
    const container = document.createElement('div');
    container.className = 'sage-output';
    for (const output of outputs) {
        if (output.type === 'image' && typeof output.src === 'string' && /^data:image\/(png|jpeg|gif|svg\+xml);base64,/.test(output.src)) {
            const image = document.createElement('img');
            image.src = output.src;
            image.alt = 'Sage graphics output';
            container.append(image);
        } else if (output.type === 'html' && typeof output.html === 'string') {
            const div = document.createElement('div');
            div.className = 'sage-html';
            appendSafeHtml(div, new DOMParser().parseFromString(output.html, 'text/html').body);
            container.append(div);
        } else if (typeof output.text === 'string') {
            const pre = document.createElement('pre');
            pre.className = output.type === 'error' || output.type === 'stderr' ? 'sage-error' : '';
            pre.textContent = output.text.replace(/\n$/, '');
            container.append(pre);
        }
    }
    if (!outputs.length) {
        const empty = document.createElement('p');
        empty.className = 'sage-empty';
        empty.textContent = 'The code ran without output. Use print() or end with an expression to see a result.';
        container.append(empty);
    }
    renderMath(container);
    return container;
}
