# API, `.env` & Google OAuth Setup Guide

LarpTube ships with:
1. **LarpTube Public Developer REST API (`/api/v1`)** with scoped Bearer / `x-api-key` auth, OpenAPI 3.0.3 schema, and rate limiting.
2. **Google OAuth 2.0 Sign-In (`/api/auth/google`)** to sign in with Google and auto-link a LarpTube creator channel.
3. **Optional YouTube Data API v3 Lookup (`/api/v1/external/youtube`)** powered by `YOUTUBE_API_KEY`.

---

## 1. Quick `.env` Setup

Copy `.env.example` to `.env` (or double-click `start.bat`, which creates `.env` automatically if missing):

```bash
cp .env.example .env
```

Key environment variables inside `.env`:

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `SITE_NAME`, `SITE_SHORT_NAME` | `LarpTube`, `LT` | Customize platform branding across UI and portals |
| `PORT_MAIN`, `PORT_KIDS`, `PORT_MUSIC`, `PORT_STUDIO` | `3000`–`3003` | Standalone ports for the 4 apps |
| `COOKIE_DOMAIN` | *(empty)* | Set `.example.com` when hosting the 4 apps on subdomains behind HTTPS |
| `YTDLP_PATH` | *(auto)* | Optional path to `yt-dlp` binary for Studio URL imports |
| `LARPTUBE_API_ENABLED` | `true` | Enable or disable `/api/v1/*` routes globally |
| `LARPTUBE_API_REQUIRE_KEY` | `false` | If `true`, even `GET` reads under `/api/v1` require an API key (`POST` writes always require a key) |
| `LARPTUBE_API_KEYS` | *(empty)* | Optional comma-separated static keys for scripts/CI (e.g., `lt_env_secret1,lt_env_secret2`) |
| `LARPTUBE_API_RATE_LIMIT` | `120` | Default max requests per minute per API key or IP |
| `LARPTUBE_WEBHOOK_URL`, `LARPTUBE_WEBHOOK_SECRET` | *(empty)* | Optional HMAC-SHA256 webhook destination for uploads, comments & strikes |
| `OFFICIAL_CHANNEL_PAGE_LINK` | *(empty)* | Secret admin path (e.g. `/admin-portal`) enabling the 5-step Official Channel gate |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` | *(empty)* | Optional SMTP credentials for emailing 6-digit Official Channel OTP codes |
| `GOOGLE_AUTH_ENABLED` | `true` | Enables `/api/auth/google` when Client ID & Secret are set |
| `GOOGLE_CLIENT_ID` | *(empty)* | Google Cloud OAuth 2.0 Client ID |
| `GOOGLE_CLIENT_SECRET` | *(empty)* | Google Cloud OAuth 2.0 Client Secret |
| `GOOGLE_REDIRECT_URI` | `http://localhost:3000/api/auth/google/callback` | Must match Google Cloud Console Authorized redirect URI |
| `AUTH_SESSION_SECRET` | *(persisted file)* | Strong random hex string signing session cookies in production |
| `YOUTUBE_API_KEY` | *(empty)* | Optional Google YouTube Data API v3 key for `/api/v1/external/youtube` |

Restart `node server.js` after editing `.env` so changes take effect.

---

## 2. Creating & Using LarpTube Developer API Keys (`/api/v1`)

### Create a Key in LarpTube Studio (UI)
1. Open **LarpTube Studio** (`http://localhost:3003/?open=api`, or click **Settings** -> **API & Integrations** in the bottom-left sidebar).
2. Inspect live status badges for `/api/v1`, Google Auth, YouTube Data API, and FFmpeg.
3. Under **Generate New API Key**:
   - Enter a name (e.g. `My Dashboard Bot`)
   - Choose scopes (`read` and/or `write`)
   - Click **+ Generate Key**
4. Copy the generated `lt_live_...` secret immediately (only the prefix + SHA-256 hash are stored in SQLite; the full key is shown once).

### Available `/api/v1` Endpoints

Pass keys via **`x-api-key: lt_live_...`** or **`Authorization: Bearer lt_live_...`**:

| Method & Endpoint | Scope | Description |
| :--- | :--- | :--- |
| `GET /api/v1` | `read` | Discovery index & auth status |
| `GET /api/v1/openapi.json` | `read` | OpenAPI 3.0.3 JSON specification |
| `GET /api/v1/videos?limit=24&sort=trending` | `read` | Ranked public videos (`recommended`, `trending`, `latest`, `top`) |
| `GET /api/v1/videos/:id` | `read` | Video metadata + SEO score breakdown |
| `GET /api/v1/channels` | `read` | All channels ordered by subscribers |
| `GET /api/v1/channels/:id` | `read` | Channel profile by ID or `@handle` + public videos |
| `GET /api/v1/search?q=tutorial` | `read` | Ranked tokenized search across videos & channels |
| `POST /api/v1/videos/:id/view` | `read` | Watch-heartbeat ledger supporting 3% threshold views |
| `POST /api/v1/comments` | `write` *(key required)* | Post a comment to a public video (`{ videoId, content }`) |
| `GET /api/v1/external/youtube?q=lofi` | `read` | Query Google YouTube Data API v3 (requires `YOUTUBE_API_KEY`) |

### `curl` & JavaScript Examples

```bash
# 1. Fetch trending videos
curl -s -H "x-api-key: lt_live_YOUR_KEY" \
  "http://localhost:3000/api/v1/videos?sort=trending&limit=10"

# 2. Search videos & channels
curl -s -H "Authorization: Bearer lt_live_YOUR_KEY" \
  "http://localhost:3000/api/v1/search?q=music"

# 3. Post a comment via API
curl -s -X POST "http://localhost:3000/api/v1/comments" \
  -H "Content-Type: application/json" \
  -H "x-api-key: lt_live_YOUR_KEY" \
  -d '{"videoId":"lt_VIDEO_ID","content":"Great tutorial via API!"}'
```

```js
// Node.js 22+ fetch example
const res = await fetch('http://localhost:3000/api/v1/videos?limit=5', {
  headers: { 'x-api-key': process.env.LARPTUBE_KEY }
});
const { videos } = await res.json();
console.log(videos);
```

---

## 3. Setting Up Google OAuth 2.0 ("Sign in with Google")

1. Open [Google Cloud Console](https://console.cloud.google.com/) and create or select a project.
2. Go to **APIs & Services -> OAuth consent screen**:
   - Select **External** (or Internal for Workspace), enter app name (`LarpTube`), support email, and save.
   - Add scopes: `openid`, `email`, `profile`.
3. Go to **APIs & Services -> Credentials -> Create Credentials -> OAuth client ID**:
   - Application type: **Web application**
   - Authorized JavaScript origins:
     - `http://localhost:3000`
     - `http://localhost:3003`
     *(or your `https://` production domains)*
   - Authorized redirect URIs:
     - `http://localhost:3000/api/auth/google/callback`
     *(or `https://yourdomain.com/api/auth/google/callback` in production)*
4. Copy **Client ID** and **Client Secret** into `.env`:
   ```env
   GOOGLE_AUTH_ENABLED=true
   GOOGLE_CLIENT_ID=<your-client-id>.apps.googleusercontent.com
   GOOGLE_CLIENT_SECRET=<your-google-client-secret>
   GOOGLE_REDIRECT_URI=http://localhost:3000/api/auth/google/callback
   AUTH_SESSION_SECRET=replace-with-random-64-char-hex
   ```
5. Restart `node server.js`, open LarpTube -> top-right Avatar menu -> **Sign in with Google**. Signing in automatically links/creates a creator channel and stores a signed HTTP-only `lt_session` cookie across ports `3000–3003`.

---

## 4. Setting Up Google YouTube Data API v3 (`YOUTUBE_API_KEY`)

1. Inside the same Google Cloud Console project, open **APIs & Services -> Library**.
2. Search for **YouTube Data API v3** and click **Enable**.
3. Go to **Credentials -> Create Credentials -> API key**.
4. (Recommended) Restrict the key to **YouTube Data API v3**.
5. Put it in `.env`:
   ```env
   YOUTUBE_API_KEY=<your-youtube-api-key>
   ```
6. Restart the server and call:
   ```bash
   curl "http://localhost:3000/api/v1/external/youtube?q=nodejs"
   ```
   Or inspect a specific YouTube video ID:
   ```bash
   curl "http://localhost:3000/api/v1/external/youtube?videoId=dQw4w9WgXcQ"
   ```

---

## 5. Official Channel Secret 5-Step Admin Gate

To manage a verified platform-level **Official Channel** (`LT_OFFICIAL_MAIN`) securely from `.env`:

1. Set these variables in `.env` (never commit `.env`):
   ```env
   OFFICIAL_CHANNEL_PAGE_LINK=/secret-official-portal
   OFFICIAL_CHANNEL_EMAIL=admin@example.com
   OFFICIAL_CHANNEL_USERNAME=LarpTube
   OFFICIAL_CHANNEL_PASSWORD=<your-strong-password>
   OFFICIAL_CHANNEL_SECRET_WORD=<your-secret-word>
   ```
2. *(Optional)* Configure `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` so Step 4 emails your 6-digit OTP code. When SMTP is blank, the code is logged to the server console and written locally inside `data/.official_otp` (`chmod 600`, never exposed over HTTP).
3. Restart `node server.js` and visit `http://localhost:3000<OFFICIAL_CHANNEL_PAGE_LINK>`.
4. Complete the 5 sequential checks in order (**Email -> Username -> Password -> 6-digit Code -> Secret Word**) to receive an HTTP-only signed admin session cookie with full Official Channel & Studio access.
