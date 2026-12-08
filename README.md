# Postbox

**Postbox** (`postbox.scheuber.dev`) is an open-source, 100% client-side, zero-upload mail archive viewer built with React, TypeScript, and Vite. Inspect, search, and export emails and attachments from `.pst`, `.ost`, `.msg`, `.eml`, and `.mbox` files directly inside browser RAM without ever sending data to a server.

## Features

- **Strict Zero-Upload Architecture:** All parsing, indexing, HTML sanitization, and ZIP/EML generation run locally inside a browser Web Worker. Nothing leaves your machine.
- **Broad Format Support (40 GB+ Ready):**
  - `.pst` & `.ost` (Outlook Personal & Offline Data Files) via a 64-bit `BigInt` lazy B-tree engine backed by 64 KB `File.slice()` blocks and a bounded 2,048-block (~128 MB) LRU cache—capable of opening 40 GB+ archives with flat RAM usage.
  - `.msg` (Outlook Message items) via `@kenjiuno/msgreader` with full MAPI raw property extraction.
  - `.eml` & `.mbox` (RFC 5322 & Unix mailbox archives) via `postal-mime` with streaming 4 MB `.mbox` boundary scanning and lazy body loading.
- **XSS & Privacy Protection:**
  - Sanitizes HTML email bodies with `DOMPurify` and renders inside `<iframe sandbox="allow-same-origin">`.
  - Resolves inline `cid:` attachments locally via `Blob` URLs while blocking external `http://` / `https://` images and tracking pixels by default (with a user-togglable banner).
- **Three-Pane Mail Client & Power Tools:**
  - **Folder Tree:** Collapsible folder hierarchy with unread/total counts, folder search filter, and a virtual `Imported Messages` bucket for standalone `.msg`/`.eml` drops.
  - **Virtualized Message List & Conversation Threads:** Fixed-height DOM virtualization smoothly handles 100,000+ messages with streamed 500-header batching, chronological sort toggle, optional **Conversation Thread grouping** (RFC `Message-ID`/`References` + Outlook `ConversationTopic` / `Re:`/`AW:`/`WG:`/`Fwd:`), multi-select checkboxes (`Shift+Click` range select), and star bookmarks.
  - **Power Search Operators & Hit Highlighting:** Search across Current Folder or All Folders using `from:`, `to:`, `subject:`, `folder:`, `has:attachment`, `ext:pdf`, `filename:`, `type:mail|calendar|contact|task`, `after:YYYY-MM-DD`, `before:YYYY-MM-DD`, `is:unread|read|starred`, `"quoted phrases"`, and `-negation`, plus streaming full-body search with live progress & Cancel and live match highlighting in both list rows and the reading pane.
  - **Inline Attachment Preview & Global Attachment Browser:** Stream-scan all attachments across a folder or entire archive without holding binary payloads in RAM; preview PDFs locally on `<canvas>` via bundled `pdfjs-dist`, images (including SVG safely via `<img>`), CSV/TSV tables, JSON/text/code, and embedded `.eml`/`.msg` messages (with 1-click import into workspace).
  - **PST Calendar, Contacts & Tasks (`.ics` / `.vcf`):** Structured metadata cards for `IPM.Appointment`, `IPM.Contact`, and `IPM.Task` items with 1-click RFC 5545 `.ics` and vCard 3.0 `.vcf` export.
  - **Header & Phishing Analysis (`Security` Tab):** Local SPF/DKIM/DMARC verdict parsing, `Reply-To`/`Return-Path` domain mismatch alerts, chronological SMTP `Received` relay hops with transit delays, and extracted links auditing (display-text spoofing, numeric IP URLs, Punycode `xn--`).
  - **Audit / eDiscovery Export & Batch Print:** Export selected messages as `.zip` (with `.eml` files + `audit-manifest.csv`), UTF-8 BOM CSV, or JSON metadata reports with Web Crypto `SHA-256` hashes per message, or print/save selected messages as PDF.
  - **Command Palette (`⌘K` / `Ctrl+K`) & Keyboard Shortcuts:** Instant jump to folders, quick filters, and actions alongside Vim/Gmail-style navigation (`j`/`k`/`↑`/`↓`, `/`, `s`, `x`, `t`, `a`, `e`, `1`–`4`, `g`→`i`, `?`).
- **Offline PWA & Self-Contained Bundle:** Installable on desktop and mobile with an offline same-origin app-shell service worker, desktop OS file handler associations, and locally bundled fonts (`@fontsource-variable/inter`, `@fontsource-variable/jetbrains-mono`), icons (`lucide-react`), and PDF renderer (`pdfjs-dist`).

## Zero-Upload Security & CSP Architecture

Postbox enforces an air-gapped Content Security Policy both in `index.html` and as an HTTP response header in `nginx.conf`:

```text
default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'none'; font-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none';
```

Because `connect-src 'none'` is active, the browser engine physically blocks `fetch`, `XMLHttpRequest`, `WebSocket`, and `sendBeacon` requests—verifiable at any time via DevTools Network & Security panels or the **100% Local Processing — Zero Network Connections** badge in the top bar.

Clicking **Clear Session / Unload File** (or closing the tab) immediately terminates the Web Worker, clears all caches, and revokes every generated `Blob` URL.

## Local Development

```bash
npm install
npm run dev
```

Run tests and production build verification:

```bash
npm test
npm run build
```

## Self-Hosting with Docker

Run Postbox locally or on your own server with Docker Compose:

```bash
docker compose up -d --build
```

Then open [http://localhost:8080](http://localhost:8080).

Or build and run the container directly:

```bash
docker build -t postbox .
docker run -d --name postbox -p 8080:80 postbox
```

## License

[MIT](LICENSE)
