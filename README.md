# LarpTube — Standalone 4-App Video, Kids, Music & Creator Studio Suite

[![Node.js 22+](https://img.shields.io/badge/Node.js-22.5%2B-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![SQLite WAL](https://img.shields.io/badge/Database-node%3Asqlite%20WAL-003B57?logo=sqlite&logoColor=white)](./docs/DATABASE.md)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Developer API v1](https://img.shields.io/badge/API-%2Fapi%2Fv1%20OpenAPI%203.0-ff0033)](./docs/API_SETUP.md)

A **100% self-hosted, ad-free** YouTube ecosystem rebuild running **4 dedicated standalone web applications** from one unified Node.js & SQLite backend — complete with Creator Studio uploads, interactive channel image cropper, 3%-watch-threshold view deduplication, SEO/OpenGraph SSR, a versioned **`/api/v1` Developer REST API**, and optional **Google OAuth 2.0 Sign-In**.

---

## 4 Standalone Applications

| Application | Port | Highlights |
| :--- | :--- | :--- |
| **LarpTube (Main)** | `:3000` | Responsive Home & Explore hubs, Pro video player + chapters + interactive info cards/end screens + watermark timing + keyboard hotkeys (`j/k/l/f/m/t/i`), Shorts vertical swipe feed, Notification Bell, Super Thanks, Channel Switcher, Memberships, Dark/Light themes, Google OAuth & Official 5-Step Gate |
| **LarpTube Kids** | `:3001` | Playful child-safe portal, `Preschool / Younger / Older / Approved-only` age levels, Parent PIN + profile editor + approved/blocked video & channel manager, Kid search toggle, live screen-time countdown, Dark/Light theme |
| **LarpTube Music** | `:3002` | Standalone music streaming portal, 17 moods/genres, synchronized lyrics drawer, interactive Up Next queue reordering, Song/Video aspect switch, Artist/Playlist views, Dark/Light theme, instant MP3 audio extraction |
| **LarpTube Studio** | `:3003` | 4-step Upload Wizard (`Details -> Elements -> Checks -> Visibility`), `yt-dlp` URL import, adaptive qualities, WebVTT subtitles, SHA-256 content detection & copyright strikes/disputes, 14-day SVG Analytics chart, Bulk video actions, Comment moderation queue, Channel Branding Cropper (`Picture`, `Banner`, `Watermark`), Dark/Light theme, Earn & **API Key Manager** |

---

## Screenshots

### LarpTube Home (`:3000`)
![LarpTube Home](./docs/screenshots/larptube-home.png)

### LarpTube Studio & API Integrations (`:3003`)
| Studio Creator Dashboard | Studio Developer API & Key Manager |
| :---: | :---: |
| ![LarpTube Studio](./docs/screenshots/larptube-studio.png) | ![LarpTube API Settings](./docs/screenshots/larptube-api-settings.png) |

### LarpTube Kids (`:3001`) & LarpTube Music (`:3002`)
| LarpTube Kids | LarpTube Music |
| :---: | :---: |
| ![LarpTube Kids](./docs/screenshots/larptube-kids.png) | ![LarpTube Music](./docs/screenshots/larptube-music.png) |

---

## Quick Start

### Prerequisites
- **Node.js `>= 22.5.0`** (uses built-in `node:sqlite` — no C++ compiler needed)
- **FFmpeg** (optional but recommended for automatic video thumbnails, duration probing, and MP3 export)

### Option A: Windows One-Click (`start.bat`)
Double-click [`start.bat`](./start.bat) (or run from Command Prompt / PowerShell):
- Automatically copies `.env.example` to `.env` on first run
- Installs `npm` dependencies if missing
- Boots all 4 servers (`:3000`–`:3003`), waits for `/api/health`, and opens `http://localhost:3000`
- Pass `start.bat test` (or select `[3]` in the menu) to run the full end-to-end automated test suite!

### Option B: Manual CLI (Windows / Linux / macOS)
```bash
git clone https://github.com/PromptGPTX/LarpTube.git
cd LarpTube
cp .env.example .env
npm install
npm start
```
Then open:
- Main: http://localhost:3000
- Kids: http://localhost:3001
- Music: http://localhost:3002
- Studio: http://localhost:3003
- Developer API: http://localhost:3000/api/v1

Run the automated test suite anytime (while `npm start` is running, or via `start.bat test` / `./start.sh test`):
```bash
npm test
```

### Option C: Docker Compose
```bash
cp .env.example .env
docker compose up -d --build
```

---

## Developer API, Google Auth & Configuration (`.env`)

Copy [`.env.example`](./.env.example) to `.env` to configure:
- **Public REST API (`/api/v1`)** — Bearer / `x-api-key` auth, sliding-window rate limits, OpenAPI 3.0.3 schema at `/api/v1/openapi.json`, and in-Studio key generation (`LT Studio -> Settings -> API & Integrations`).
- **Google OAuth 2.0 Sign-In (`/api/auth/google`)** — Optional `Sign in with Google` flow (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`).
- **YouTube Data API v3 (`YOUTUBE_API_KEY`)** — Optional external search/metadata endpoint at `/api/v1/external/youtube`.
- **Database & Storage Paths** — Override `DATA_DIR`, `DB_PATH`, `UPLOADS_DIR`, `FFMPEG_PATH`, and `PUBLIC_URL_*` cleanly for reverse-proxied servers.

---

## Documentation Guides

- **[Server Hosting Guide](./docs/HOSTING.md)** — Ubuntu/Debian VPS setup, Docker Compose, Nginx & Caddy reverse proxies (subdomains + HTTPS), `systemd`, PM2, and production security checklist.
- **[Database & Storage Guide](./docs/DATABASE.md)** — `node:sqlite` WAL schema breakdown, custom storage paths, zero-downtime hot backups (`npm run db:backup`), and reset instructions.
- **[API & Google OAuth Setup Guide](./docs/API_SETUP.md)** — Step-by-step `.env` setup, creating scoped Developer API keys, Google Cloud Console OAuth 2.0 & YouTube Data API v3 instructions, and `curl`/JS code examples.

---

## Key Architecture Highlights

- **Integrity & Multi-User Isolation**: Per-session/visitor isolation across history, reactions, Watch Later, polls, notifications, and Studio ownership; creators cannot subscribe to, join VIP on, or inflate views on their own channels; page refreshes never increment counts; real views credit only **once per viewer** after watching **>= 3%** of the video (`>= 180s` on a 100-minute video).
- **Rich Ranking & Discovery**: Feed/search scoring across `For You`, `Trending`, `Latest`, `Top`, chapter timestamp parsing, SEO checklist scoring, SSR OpenGraph/Twitter meta + `VideoObject` JSON-LD, `/robots.txt`, and `/sitemap.xml`.
- **Upload & Media Security**: Magic-byte verification in `src/uploadGuard.js` blocks spoofed containers and active `.svg`/`.html` scripts; private, copyright-striked, and members-only videos/streams are server-gated end-to-end.
- **Official Channel 5-Step Verification Gate**: Optional `.env`-configured admin route guiding through sequential Email -> Username -> Password -> 6-digit OTP (SMTP/local dev) -> Secret Word verification.
- **Minimal Dependency Footprint**: Only `express` and `multer` in `dependencies`, keeping installs fast and auditable (`0` known vulnerabilities).

---

## License

Released under the [MIT License](./LICENSE).
