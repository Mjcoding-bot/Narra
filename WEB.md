# Narra on the web

Run `npm ci` and `npm run build:web` with Node.js 22. The static site lives in `dist-web`. Use `node scripts/test-web.mjs` with desktop Chrome installed to exercise the production site locally.

## Cloudflare Pages

Create a Pages project linked to this Git repository, select the production branch, set the build command to `npm run build:web`, and set the build output directory to `dist-web`. Set `NODE_VERSION` to `22` if the project uses a different default. Cloudflare Pages provides HTTPS and its default single-page fallback. For a Direct Upload project, build locally and run `npx wrangler pages deploy dist-web --project-name narra`. Keep the same production origin for updates so Narra can open the existing IndexedDB library.

Only deploy `dist-web`. PDFs, extracted pages, notes and reading history stay in the browser. Publish updates with the same build command. The service worker installs a fresh asset cache and activates after old app windows close. It leaves IndexedDB intact.

## Install and use offline

Open the HTTPS site online once and let its service worker finish caching. On iPhone Safari use **Share → Add to Home Screen**. In Android Chrome or desktop Chrome use the browser’s install option when offered. In Settings, use **Data & Backup** for ZIP transfers. The browser controls where downloads are saved.

Browser storage is specific to the site origin and browser profile. Narra requests persistent storage after file selection where available, but the browser can deny the request or remove site data. Use ZIP export for a copy outside browser storage. The web adapter preserves Narra’s current filename and PDF fingerprint relationships, including when a restore renames an incoming duplicate. Extracted text is derived from the original PDFs and can be rebuilt after restoring.

## Device checks

On an iPhone and Android device, install the app, import a local PDF, save progress and a highlight, close the app, switch to airplane mode, and reopen it. Check PDF rendering and search, narration preview and playback, export and restore, and an update on the same origin. Compare Voice Studio in the browser with standalone mode.

Narra offers local voices reported by the browser. Voice availability, boundary events, playback after locking the screen, and speech in the background depend on the browser and device. Image-only PDFs can be viewed but require OCR for search or narration.


## Imported audiobooks

Open a book's details and choose **Attach Audiobook**. Narra saves the selected MP3, M4A, M4B or WAV locally. You can attach a matching VTT or SRT file to highlight passages against the PDF while audio plays. The transcript needs to match the PDF text and the recording timestamps. Word-level highlighting requires word-level cues; regular subtitle cues highlight whole passages. Files without a timed transcript can still play offline.
