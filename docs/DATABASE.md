# Database & Media Storage Guide

LarpTube uses **Node.js built-in SQLite (`node:sqlite`)** running in **WAL (`Write-Ahead Logging`) mode** with foreign keys enforced (`PRAGMA foreign_keys = ON`).

No external database server (MySQL/Postgres/MongoDB) or native C++ `node-gyp` compilation is required — Node.js **v22.5+** creates, migrates, and indexes the entire database automatically on first launch.

---

## Configuration in `.env`

```env
# Directory containing larptube.db and transcoded cache
DATA_DIR=./data

# Full path to SQLite database file (defaults to <DATA_DIR>/larptube.db)
DB_PATH=./data/larptube.db

# Directory where videos, avatars, banners, watermarks, subtitles, and comment images are stored
UPLOADS_DIR=./uploads

# Upload ceiling in MB
MAX_UPLOAD_MB=2048
```

When hosting on a server with a separate persistent disk (e.g. `/mnt/storage`), point `DATA_DIR=/mnt/storage/data` and `UPLOADS_DIR=/mnt/storage/uploads` cleanly in `.env`.

---

## Automatic Schema & Tables (`src/db.js`)

On startup, `src/db.js` automatically creates tables and runs non-destructive column migrations (`runMigrations()`):

| Table | Purpose |
| :--- | :--- |
| `settings` | Platform preferences (`active_channel_id`, `appearance_theme`, `restricted_mode`, `language`, playback & download defaults) |
| `channels` | Creator channels, handles, avatar/banner/watermark paths, watermark timing, layout shelves, Studio settings, subscriber counts |
| `videos` | Videos, Shorts, Live streams, Music tracks & Kids content, chapters/SEO metadata, visibility, copyright SHA-256 fingerprint & strike status |
| `view_ledger` | Per-viewer watch seconds & deduplicated 3%-threshold view credit ledger |
| `watch_history`, `watch_later`, `video_reactions` | Per-viewer playback resume timestamps, Watch Later queue, likes/dislikes |
| `post_reactions`, `comment_reactions`, `viewer_settings` | Per-viewer post/comment reactions and session/visitor active channel preferences |
| `notifications`, `super_chats` | Upload/comment/Super Thanks notifications & highlighted viewer supporter tips |
| `playlists`, `playlist_items` | Ordered video and Music playlists |
| `subscriptions`, `memberships` | Channel subscriptions and VIP/Member perk badges |
| `community_posts` | Community posts, image/GIF attachments, polls (including poll images), quizzes, and scheduled publish timestamps |
| `comments` | Threaded comments supporting verified Image/GIF uploads (`uploadGuard.js` magic-byte verified) & member loyalty badges |
| `kids_profiles`, `kids_controls` | LarpTube Kids child age profiles (`preschool`/`younger`/`older`/`approved_only`), PIN, search lock, and screen timer |
| `reports` | User content moderation & copyright claim/report queue |
| `api_keys` | Hashed (`SHA-256`) Developer API keys (`lt_live_...`), scopes, per-minute rate limits, and call counters |
| `users_auth` | Google OAuth 2.0 linked accounts and associated LarpTube channel IDs |

---

## Storage Layout (`./uploads` & `./data`)

```text
data/
  larptube.db          # Primary SQLite database
  larptube.db-wal      # Active WAL journal (do not delete while running!)
  larptube.db-shm      # Shared memory index
  cache/               # Cached MP3 downloads (dl_<videoId>.mp3)

uploads/
  channels/            # Channel avatars, banners, watermarks, extracted video thumbnails
  videos/              # Uploaded MP4/WebM/MKV & audio tracks
  subtitles/           # Uploaded/converted WebVTT caption tracks (.vtt)
  posts/               # Community post & poll images/GIFs
  comments/            # Comment image & GIF attachments
```

---

## Zero-Downtime Backups (WAL-Safe)

Because SQLite runs in WAL mode, copying `larptube.db` alone while the server is writing can miss uncommitted `-wal` frames. Always use SQLite's online backup API or pause writes cleanly:

### Option A: `sqlite3` CLI Online Backup
```bash
mkdir -p backups
sqlite3 ./data/larptube.db ".backup './backups/larptube-$(date +%F-%H%M).db'"
tar -czf ./backups/uploads-$(date +%F-%H%M).tar.gz ./uploads
```

### Option B: Node.js Online Snapshot (Works anywhere Node 22+ is installed)
```bash
node -e "const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync('./data/larptube.db'); db.exec(\"VACUUM INTO './backups/larptube-backup.db'\"); console.log('Backup created!');"
```

---

## Resetting to a Fresh Database

To wipe all local test data and re-initialize an empty schema:
1. Stop `node server.js`.
2. Delete `data/larptube.db*` and `uploads/*`.
3. Start `node server.js` — `src/db.js` recreates the fresh database and default `Explorer Kid` profile immediately.
