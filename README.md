# SageCell Local

A local adaptation of the [SageMathCell](https://sagecell.sagemath.org/) interface backed by the Codex CLI signed in to ChatGPT.

## Run

Install Node.js 24.2 or newer and the [Codex CLI](https://developers.openai.com/codex/cli). Confirm your ChatGPT sign-in with `codex login status`, or run `codex login` to sign in.

```sh
npm start
```

Open [http://127.0.0.1:8888/](http://127.0.0.1:8888/). Choose **ChatGPT** in the language menu for direct chat, or select a programming language for analysis by the assistant. Enter your input and click **Evaluate** or press **Shift+Enter**. **Stop** cancels the current request. The editor's expand button and **F11** toggle its full-screen view. **Escape** closes the expanded editor.

Follow-ups include up to eight recent exchanges, within a 48,000-character context limit. **New conversation** or a page reload clears the tab's conversation. Responses appear as plain text when the CLI finishes. Codex runs an ephemeral turn in a temporary directory with the shell and web search disabled. The server listens only on IPv4 loopback and handles one CLI request at a time.

Set `PORT` to change the listening port or `SAGECELL_CODEX` to specify the CLI executable. There are no runtime npm dependencies.

SageCell uses GPT-6 Luna for typed chat and photo transcription, and GPT-6.1 Terra for the grounded photo answer. Both run at Standard speed. To use one model for every call, set `SAGECELL_MODEL` when starting SageCell. For example, `SAGECELL_MODEL=gpt-6-luna npm start` uses Luna for the entire workflow. Model availability and usage depend on the signed-in ChatGPT account.

## HTTP interface

`GET /` serves the editor. `POST /api/chat` accepts a same-origin JSON request with a `prompt` string and a `history` array of objects with `prompt` and `reply` strings. The optional `language` field accepts `chat`, `sage`, `gap`, `gp`, `html`, `macaulay2`, `maxima`, `octave`, `python`, `r`, or `singular`. Programming languages provide context for analysis and do not run code. The endpoint returns `{ "reply": "..." }` on success and `{ "error": "..." }` on failure. Prompt length is limited to 16,000 characters.

## Verify

```sh
npm ci
npm run typecheck
npm test
```

The visual layout and branding assets come from the public [SageMathCell project](https://github.com/sagemath/sagecell). See [the upstream license notice](LICENSE-SAGEMATHCELL.txt).

## Ray-Ban Meta photos on the Mac

SageCell receives photos from a Mac folder. Meta's [official Wearables Device Access Toolkit](https://developers.meta.com/wearables/device-access-toolkit/) targets iOS and Android. The independent [rayban-meta-mac](https://github.com/yass-dev/rayban-meta-mac#status) importer documents direct Mac imports on Gen 2. A direct import from the paired Ray-Ban Meta glasses on this Mac was also verified. Start the import in Glasses or with its CLI. Automatic transfer from the capture button is not configured.

1. Open SageCell in Chrome or Edge, expand **Photo tools** below the page information, and click **Watch glasses folder…**.
2. Select a dedicated folder where the Mac importer writes photos. Keep the tab open. SageCell submits new JPEG, PNG and HEIC/HEIF files after their size and modification time stabilize. Existing files and extra assets named `unknown_*` by the Mac importer are ignored.
3. When the importer saves a photo, SageCell sends it to ChatGPT and shows the answer in the conversation. MATE4145 photo answers default to Spanish unless the question explicitly requests another language. Use **Choose photo…** to submit a photo manually or retry a photo whose upload failed.

The folder watch is opt-in and stops when the tab closes. SageCell sends selected photos to ChatGPT through the signed-in Codex CLI. HEIC conversion runs on the Mac, and the server removes temporary image files after each request.

`POST /api/photo` accepts a same-origin request containing raw image bytes, up to 12 MiB, with `Content-Type` set to `image/jpeg`, `image/png`, `image/heic` or `image/heif`. It returns the same JSON response format as `POST /api/chat`. HEIC/HEIF conversion uses macOS `sips`.

## MATE4145 course materials

Install Poppler (`brew install poppler` on macOS) and make sure `pdftoppm` is on the SageCell server’s `PATH`. The photo integration tests also use it to verify real rendered pages.

SageCell reads `MATE4145/00_INDICE.md` and `MATE4145/07_TEXTO_EXTRAIDO.md` locally to match photographed questions to physical PDF pages. It sends the original question photo (converted locally for HEIC/HEIF) and up to three retrieved page images to ChatGPT. Each page image is limited to 1,600 pixels on its longest edge and 512 KiB. The answer cites rendered pages by source ID, original source page, and merged PDF page, and labels derived work separately. For unreadable notation, SageCell asks for clarification and skips the answer call.

The active course directory currently lacks `01_Fundamentos.pdf` and `02_Sistemas_y_dependencia.pdf`. Their 169 indexed pages are coverage gaps until the PDFs are placed alongside the Markdown. SageCell reads the active directory on photo requests. Keep both Markdown files and the corresponding PDFs in sync when updating the course. SageCell reads only files extracted into that directory.

Successful photo responses include a `Server-Timing` header with durations in milliseconds for photo preparation (`photo`), question identification (`identify`), local retrieval and rendering (`retrieve`), and the final model call (`answer`). An unreadable photo may return after identification. Both model calls share the existing 180-second request deadline and cancel when the client disconnects.
