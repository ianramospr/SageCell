# SageCell Local

Una adaptación local de [SageMathCell](https://sagecell.sagemath.org/) con dos funciones:

- **Sage de verdad**: el código Sage (y GAP, GP, Maxima, Singular, Macaulay2, Octave, R, Python, HTML) se ejecuta en el servidor público de SageMathCell. Se muestran texto, LaTeX y gráficos.
- **Tutor de MATE4145 (ChatGPT)**: responde siempre usando las definiciones, la notación y los procedimientos del material de clase en `MATE4145/`, con citas `[ID, p. original N; módulo.pdf, p. M]`. Si el tutor propone un bloque de código Sage, el botón **Run in Sage** lo ejecuta.

## Instalación (para cada persona, con su propia cuenta)

1. Instala [Node.js](https://nodejs.org/) 24.2 o más reciente.
2. Instala Poppler, para que el tutor pueda ver las páginas de los PDF: `brew install poppler`.
3. Instala el [Codex CLI](https://developers.openai.com/codex/cli) (`npm install -g @openai/codex` o `brew install codex`) e inicia sesión con **tu** cuenta de ChatGPT: `codex login`. Compruébalo con `codex login status`.
4. En la carpeta del proyecto:

```sh
npm start
```

Abre [http://127.0.0.1:8888/](http://127.0.0.1:8888/). Al arrancar, el servidor avisa si falta Codex, la sesión de ChatGPT o Poppler. Cada persona usa su propia sesión de Codex (`~/.codex`); el proyecto no contiene credenciales. No hacen falta dependencias npm para ejecutarlo (`npm ci` solo es necesario para `npm run typecheck`).

## Uso

- **Sage**: elige un lenguaje (Sage por defecto), escribe el código y pulsa **Evaluate** o **Shift+Enter**. Cada evaluación usa un kernel nuevo, así que incluye todas las definiciones en la misma celda. Hace falta conexión a internet. `@interact` y los gráficos 3D interactivos no están disponibles.
- **Tutor**: elige **ChatGPT (MATE4145 tutor)** y escribe tu pregunta. Una respuesta tarda unos 30 segundos o más. El tutor recibe las instrucciones de `MATE4145/PROJECT_INSTRUCTIONS.txt`, el mapa del curso, las páginas candidatas (texto e imágenes) y puede buscar y abrir más páginas por su cuenta. Los resultados de Sage de la misma conversación se le pasan como contexto.
- **New conversation** o recargar la página borra la conversación. **Stop** cancela la petición.

El tutor usa GPT-6.1 Terra y la lectura de fotos usa GPT-6 Luna. Si tu cuenta no tiene acceso a esos modelos, SageCell reintenta con el modelo por defecto de tu Codex CLI. Para fijar un modelo: `SAGECELL_MODEL=<modelo> npm start`. Otras variables: `PORT` (puerto), `SAGECELL_CODEX` (ruta del CLI), `SAGECELL_SERVER` (otro servidor de SageMathCell).

Codex se ejecuta en un directorio temporal, en sandbox, sin red ni búsqueda web y sin la configuración personal del usuario. El servidor solo escucha en `127.0.0.1` y atiende una petición al tutor a la vez.

## Material del curso

Todo el material está en `MATE4145/`:

| Archivo | Contenido |
| --- | --- |
| `MAPA_DEL_CURSO.md` | Mapa de navegación: cada fuente con su rango de páginas, temas y páginas clave (definiciones, proposiciones, ejemplos, actividades con SAGE). Generado con `npm run index`. |
| `00_INDICE.md` | Una línea por página: `- ID p. N = módulo.pdf p. M: resumen`. |
| `07_TEXTO_EXTRAIDO.md` | Texto aproximado de cada página, para buscar. |
| `01_…` a `05_….pdf` | Las diapositivas del profesor (la autoridad), 556 páginas. |
| `PROJECT_INSTRUCTIONS.txt` | Reglas del tutor (citas, texto literal, método del profesor). |

Al actualizar el material, reemplaza el índice, el texto extraído y los PDF juntos, y ejecuta `npm run index`. `npm test` comprueba que cada PDF existe, que su número de páginas coincide con el índice y que el mapa está al día.

## HTTP interface

`POST /api/chat` accepts same-origin JSON `{ "prompt": string, "history": [{ "prompt", "reply" }] }` and returns `{ "reply" }` or `{ "error" }`. `POST /api/sage` accepts `{ "code": string, "language"?: "sage" | "gap" | "gp" | "html" | "macaulay2" | "maxima" | "octave" | "python" | "r" | "singular" }` and returns `{ "outputs": [{ "type": "stdout" | "stderr" | "text" | "error", "text" } | { "type": "html", "html" } | { "type": "image", "src" }] }`. Prompts and code are limited to 16,000 characters.

## Verify

```sh
npm ci
npm run typecheck
npm test
npm run test:live   # also runs code on sagecell.sagemath.org
```

The visual layout and branding assets come from the public [SageMathCell project](https://github.com/sagemath/sagecell). See [the upstream license notice](LICENSE-SAGEMATHCELL.txt).

## Ray-Ban Meta photos on the Mac

SageCell receives photos from a Mac folder. Meta's [official Wearables Device Access Toolkit](https://developers.meta.com/wearables/device-access-toolkit/) targets iOS and Android. The independent [rayban-meta-mac](https://github.com/yass-dev/rayban-meta-mac#status) importer documents direct Mac imports on Gen 2. A direct import from the paired Ray-Ban Meta glasses on this Mac was also verified. Start the import in Glasses or with its CLI. Automatic transfer from the capture button is not configured.

1. Open SageCell in Chrome or Edge, expand **Photo tools** below the page information, and click **Watch glasses folder…**.
2. Select a dedicated folder where the Mac importer writes photos. Keep the tab open. SageCell submits new JPEG, PNG and HEIC/HEIF files after their size and modification time stabilize. Existing files and extra assets named `unknown_*` by the Mac importer are ignored.
3. When the importer saves a photo, SageCell sends it to ChatGPT and shows the answer in the conversation. MATE4145 photo answers default to Spanish unless the question explicitly requests another language. Use **Choose photo…** to submit a photo manually or retry a photo whose upload failed.

The folder watch is opt-in and stops when the tab closes. SageCell sends selected photos to ChatGPT through the signed-in Codex CLI. HEIC conversion runs on the Mac, and the server removes temporary image files after each request.

`POST /api/photo` accepts a same-origin request containing raw image bytes, up to 12 MiB, with `Content-Type` set to `image/jpeg`, `image/png`, `image/heic` or `image/heif`. It returns the same JSON response format as `POST /api/chat`. HEIC/HEIF conversion uses macOS `sips`.

Photo answers use the same course material and need `pdftoppm` (Poppler). Each photo answer sends the question photo and up to three retrieved page images (each at most 1,600 pixels and 512 KiB) and cites the rendered pages.

Successful photo responses include a `Server-Timing` header with durations in milliseconds for photo preparation (`photo`), question identification (`identify`), local retrieval and rendering (`retrieve`), and the final model call (`answer`). An unreadable photo may return after identification. Both model calls share the existing 180-second request deadline and cancel when the client disconnects.
