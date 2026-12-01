const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { getRuntimeConfig } = require('./env');

const runtimeCfg = getRuntimeConfig();
const DATA_DIR = runtimeCfg.dataDir;
const UPLOADS_DIR = runtimeCfg.uploadsDir;
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(path.join(DATA_DIR, 'cache'), { recursive: true });
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

const DB_PATH = runtimeCfg.dbPath;
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS channels (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    handle TEXT UNIQUE NOT NULL,
    avatar TEXT DEFAULT '',
    banner TEXT DEFAULT '',
    watermark TEXT DEFAULT '',
    bio TEXT DEFAULT '',
    country TEXT DEFAULT 'Global',
    links_json TEXT DEFAULT '[]',
    featured_video_id TEXT DEFAULT '',
    layout_json TEXT DEFAULT '{}',
    membership_tiers_json TEXT DEFAULT '[]',
    custom_emojis_json TEXT DEFAULT '[]',
    studio_settings_json TEXT DEFAULT '{}',
    subscribers_count INTEGER DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS videos (
    id TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT DEFAULT '',
    filename TEXT DEFAULT '',
    media_url TEXT NOT NULL,
    audio_url TEXT DEFAULT '',
    thumbnail_url TEXT DEFAULT '',
    thumbnail_candidates_json TEXT DEFAULT '[]',
    thumbnail_ab_json TEXT DEFAULT '[]',
    duration TEXT DEFAULT '0:00',
    duration_seconds INTEGER DEFAULT 0,
    category TEXT DEFAULT 'People & Blogs',
    content_kind TEXT NOT NULL DEFAULT 'video',
    visibility TEXT NOT NULL DEFAULT 'private',
    made_for_kids INTEGER DEFAULT 0,
    age_restricted INTEGER DEFAULT 0,
    paid_promotion INTEGER DEFAULT 0,
    ai_altered INTEGER DEFAULT 0,
    allow_auto_chapters INTEGER DEFAULT 1,
    allow_embedding INTEGER DEFAULT 1,
    notify_subscribers INTEGER DEFAULT 1,
    shorts_remixing TEXT DEFAULT 'all',
    language TEXT DEFAULT 'English',
    caption_cert TEXT DEFAULT 'None',
    recording_date TEXT DEFAULT '',
    recording_location TEXT DEFAULT '',
    license TEXT DEFAULT 'Standard LarpTube License',
    comments_mode TEXT DEFAULT 'on',
    comments_moderation TEXT DEFAULT 'basic',
    comments_who TEXT DEFAULT 'anyone',
    comments_sort TEXT DEFAULT 'top',
    show_likes INTEGER DEFAULT 1,
    premiere INTEGER DEFAULT 0,
    scheduled_at TEXT DEFAULT '',
    subtitles_json TEXT DEFAULT '[]',
    end_screen_json TEXT DEFAULT '[]',
    cards_json TEXT DEFAULT '[]',
    checks_json TEXT DEFAULT '{}',
    kids_age_group TEXT DEFAULT '',
    kids_category TEXT DEFAULT '',
    music_artist TEXT DEFAULT '',
    music_album TEXT DEFAULT '',
    music_genre TEXT DEFAULT '',
    lyrics TEXT DEFAULT '',
    tags_json TEXT DEFAULT '[]',
    members_only INTEGER DEFAULT 0,
    views INTEGER DEFAULT 0,
    watch_seconds REAL DEFAULT 0,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (channel_id) REFERENCES channels(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS watch_history (
    viewer_id TEXT NOT NULL DEFAULT 'DEFAULT_VIEWER',
    video_id TEXT NOT NULL,
    progress_seconds REAL DEFAULT 0,
    watched_at INTEGER NOT NULL,
    PRIMARY KEY (viewer_id, video_id),
    FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS video_reactions (
    viewer_id TEXT NOT NULL DEFAULT 'DEFAULT_VIEWER',
    video_id TEXT NOT NULL,
    reaction TEXT NOT NULL CHECK (reaction IN ('like', 'dislike')),
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (viewer_id, video_id),
    FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS watch_later (
    viewer_id TEXT NOT NULL DEFAULT 'DEFAULT_VIEWER',
    video_id TEXT NOT NULL,
    added_at INTEGER NOT NULL,
    PRIMARY KEY (viewer_id, video_id),
    FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS playlists (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT DEFAULT '',
    visibility TEXT DEFAULT 'public',
    is_music_playlist INTEGER DEFAULT 0,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS playlist_items (
    playlist_id INTEGER NOT NULL,
    video_id TEXT NOT NULL,
    position INTEGER DEFAULT 0,
    added_at INTEGER NOT NULL,
    PRIMARY KEY (playlist_id, video_id),
    FOREIGN KEY (playlist_id) REFERENCES playlists(id) ON DELETE CASCADE,
    FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS subscriptions (
    subscriber_channel_id TEXT NOT NULL DEFAULT 'DEFAULT_VIEWER',
    channel_id TEXT NOT NULL,
    bell_mode TEXT DEFAULT 'personalized',
    subscribed_at INTEGER NOT NULL,
    PRIMARY KEY (subscriber_channel_id, channel_id),
    FOREIGN KEY (channel_id) REFERENCES channels(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS memberships (
    member_channel_id TEXT NOT NULL DEFAULT 'DEFAULT_VIEWER',
    channel_id TEXT NOT NULL,
    tier_name TEXT NOT NULL,
    badge_label TEXT DEFAULT 'VIP',
    badge_color TEXT DEFAULT '#f5c518',
    joined_at INTEGER NOT NULL,
    PRIMARY KEY (member_channel_id, channel_id),
    FOREIGN KEY (channel_id) REFERENCES channels(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS community_posts (
    id TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL,
    post_type TEXT DEFAULT 'text',
    content TEXT DEFAULT '',
    images_json TEXT DEFAULT '[]',
    poll_options_json TEXT DEFAULT '[]',
    quiz_correct_index INTEGER DEFAULT -1,
    quiz_explanation TEXT DEFAULT '',
    attached_video_id TEXT DEFAULT '',
    members_only INTEGER DEFAULT 0,
    likes INTEGER DEFAULT 0,
    user_liked INTEGER DEFAULT 0,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (channel_id) REFERENCES channels(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS api_keys (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    channel_id TEXT DEFAULT '',
    key_prefix TEXT NOT NULL,
    key_hash TEXT UNIQUE NOT NULL,
    scopes_json TEXT DEFAULT '["read"]',
    rate_limit_per_min INTEGER DEFAULT 120,
    requests_count INTEGER DEFAULT 0,
    last_used_at INTEGER DEFAULT 0,
    revoked INTEGER DEFAULT 0,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS users_auth (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL DEFAULT 'google',
    provider_sub TEXT NOT NULL,
    email TEXT DEFAULT '',
    name TEXT DEFAULT '',
    avatar TEXT DEFAULT '',
    linked_channel_id TEXT DEFAULT '',
    created_at INTEGER NOT NULL,
    last_login_at INTEGER NOT NULL,
    UNIQUE(provider, provider_sub)
  );

  CREATE TABLE IF NOT EXISTS poll_votes (
    viewer_id TEXT NOT NULL DEFAULT 'DEFAULT_VIEWER',
    post_id TEXT NOT NULL,
    option_index INTEGER NOT NULL,
    voted_at INTEGER NOT NULL,
    PRIMARY KEY (viewer_id, post_id),
    FOREIGN KEY (post_id) REFERENCES community_posts(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS post_reactions (
    viewer_id TEXT NOT NULL DEFAULT 'DEFAULT_VIEWER',
    post_id TEXT NOT NULL,
    reaction TEXT NOT NULL CHECK (reaction IN ('like', 'dislike')),
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (viewer_id, post_id),
    FOREIGN KEY (post_id) REFERENCES community_posts(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS comment_reactions (
    viewer_id TEXT NOT NULL DEFAULT 'DEFAULT_VIEWER',
    comment_id TEXT NOT NULL,
    reaction TEXT NOT NULL CHECK (reaction IN ('like', 'dislike')),
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (viewer_id, comment_id),
    FOREIGN KEY (comment_id) REFERENCES comments(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS viewer_settings (
    viewer_id TEXT PRIMARY KEY,
    settings_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY,
    recipient_viewer_id TEXT NOT NULL DEFAULT '',
    actor_channel_id TEXT DEFAULT '',
    actor_name TEXT DEFAULT '',
    actor_avatar TEXT DEFAULT '',
    type TEXT NOT NULL DEFAULT 'upload',
    title TEXT NOT NULL,
    body TEXT DEFAULT '',
    link TEXT DEFAULT '/',
    is_read INTEGER DEFAULT 0,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS super_chats (
    id TEXT PRIMARY KEY,
    video_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    sender_viewer_id TEXT DEFAULT '',
    sender_name TEXT NOT NULL,
    amount_label TEXT NOT NULL,
    color TEXT DEFAULT '#1e88e5',
    message TEXT DEFAULT '',
    created_at INTEGER NOT NULL,
    FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS comments (
    id TEXT PRIMARY KEY,
    target_type TEXT NOT NULL,
    target_id TEXT NOT NULL,
    parent_id TEXT DEFAULT '',
    author_channel_id TEXT DEFAULT '',
    author_name TEXT NOT NULL,
    author_handle TEXT DEFAULT '',
    author_avatar TEXT DEFAULT '',
    author_badge TEXT DEFAULT '',
    content TEXT DEFAULT '',
    attachments_json TEXT DEFAULT '[]',
    likes INTEGER DEFAULT 0,
    user_reaction TEXT DEFAULT '',
    hearted INTEGER DEFAULT 0,
    pinned INTEGER DEFAULT 0,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS kids_profiles (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    avatar_emoji TEXT DEFAULT '🧸',
    avatar_color TEXT DEFAULT '#ff5722',
    age_group TEXT DEFAULT 'younger',
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS kids_controls (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    active_profile_id TEXT DEFAULT 'kid_default',
    search_enabled INTEGER DEFAULT 1,
    timer_minutes INTEGER DEFAULT 0,
    timer_started_at INTEGER DEFAULT 0,
    parent_pin TEXT DEFAULT '',
    approved_video_ids_json TEXT DEFAULT '[]',
    blocked_video_ids_json TEXT DEFAULT '[]',
    blocked_channel_ids_json TEXT DEFAULT '[]'
  );

  CREATE TABLE IF NOT EXISTS video_views (
    video_id TEXT NOT NULL,
    viewer_id TEXT NOT NULL,
    watched_seconds REAL DEFAULT 0,
    counted INTEGER DEFAULT 0,
    counted_at INTEGER DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (video_id, viewer_id),
    FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS copyright_events (
    id TEXT PRIMARY KEY,
    video_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    claimant_channel_id TEXT DEFAULT '',
    claimant_name TEXT DEFAULT 'LarpTube Content ID',
    matched_video_id TEXT DEFAULT '',
    event_type TEXT NOT NULL CHECK (event_type IN ('claim', 'strike')),
    match_kind TEXT DEFAULT 'audio_visual',
    reason TEXT DEFAULT '',
    asset_title TEXT DEFAULT '',
    timestamp_range TEXT DEFAULT '0:00 - Full video',
    impact TEXT DEFAULT 'No impact on visibility',
    status TEXT DEFAULT 'active' CHECK (status IN ('active', 'disputed', 'resolved', 'appealed', 'retracted')),
    dispute_note TEXT DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE,
    FOREIGN KEY (channel_id) REFERENCES channels(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS reports (
    id TEXT PRIMARY KEY,
    reporter_channel_id TEXT DEFAULT '',
    target_type TEXT NOT NULL,
    target_id TEXT NOT NULL,
    target_title TEXT DEFAULT '',
    reason TEXT NOT NULL,
    details TEXT DEFAULT '',
    status TEXT DEFAULT 'Reviewed - Active',
    created_at INTEGER NOT NULL
  );
`);

function ensureColumn(table, colDef) {
  const colName = colDef.split(/\s+/)[0];
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(colName)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${colDef}`);
  }
}

function runMigrations() {
  ensureColumn('channels', "studio_settings_json TEXT DEFAULT '{}'");
  const videoCols = [
    "filename TEXT DEFAULT ''",
    "seo_keywords TEXT DEFAULT ''",
    "thumbnail_candidates_json TEXT DEFAULT '[]'",
    "thumbnail_ab_json TEXT DEFAULT '[]'",
    'made_for_kids INTEGER DEFAULT 0',
    'age_restricted INTEGER DEFAULT 0',
    'paid_promotion INTEGER DEFAULT 0',
    'ai_altered INTEGER DEFAULT 0',
    'allow_auto_chapters INTEGER DEFAULT 1',
    'allow_embedding INTEGER DEFAULT 1',
    'notify_subscribers INTEGER DEFAULT 1',
    "shorts_remixing TEXT DEFAULT 'all'",
    "language TEXT DEFAULT 'English'",
    "caption_cert TEXT DEFAULT 'None'",
    "recording_date TEXT DEFAULT ''",
    "recording_location TEXT DEFAULT ''",
    "license TEXT DEFAULT 'Standard LarpTube License'",
    "comments_mode TEXT DEFAULT 'on'",
    "comments_moderation TEXT DEFAULT 'basic'",
    "comments_who TEXT DEFAULT 'anyone'",
    "comments_sort TEXT DEFAULT 'top'",
    'show_likes INTEGER DEFAULT 1',
    'premiere INTEGER DEFAULT 0',
    "scheduled_at TEXT DEFAULT ''",
    "subtitles_json TEXT DEFAULT '[]'",
    "end_screen_json TEXT DEFAULT '[]'",
    "cards_json TEXT DEFAULT '[]'",
    "checks_json TEXT DEFAULT '{}'",
    "file_hash TEXT DEFAULT ''",
    'promoted INTEGER DEFAULT 0',
    "promote_headline TEXT DEFAULT ''",
    'promoted_at INTEGER DEFAULT 0',
    "copyright_status TEXT DEFAULT 'none'",
    "restrictions_text TEXT DEFAULT 'None'"
  ];
  for (const col of videoCols) ensureColumn('videos', col);

  ensureColumn('channels', "contact_email TEXT DEFAULT ''");
  ensureColumn('channels', "returning_video_id TEXT DEFAULT ''");
  ensureColumn('channels', 'base_subscribers_count INTEGER DEFAULT 0');
  ensureColumn('channels', "watermark_timing TEXT DEFAULT 'entire'");
  ensureColumn('channels', 'watermark_start_seconds REAL DEFAULT 5');
  ensureColumn('channels', 'is_official INTEGER DEFAULT 0');
  ensureColumn('channels', "owner_user_id TEXT DEFAULT ''");
  ensureColumn('channels', "owner_visitor_id TEXT DEFAULT ''");
  ensureColumn('playlists', "channel_id TEXT DEFAULT ''");
  ensureColumn('playlists', "viewer_id TEXT DEFAULT 'DEFAULT_VIEWER'");
  ensureColumn('community_posts', "status TEXT DEFAULT 'published'");
  ensureColumn('community_posts', "scheduled_at TEXT DEFAULT ''");
  ensureColumn('community_posts', 'dislikes INTEGER DEFAULT 0');
  ensureColumn('community_posts', 'user_disliked INTEGER DEFAULT 0');
  ensureColumn('videos', "qualities_json TEXT DEFAULT '{}'");
  ensureColumn('videos', 'publish_notified INTEGER DEFAULT 0');
  ensureColumn('comments', "status TEXT DEFAULT 'published'");

  migratePerViewerTables();

  // Purge invalid self-subscriptions and self-memberships, then reconcile subscriber totals preserving base_subscribers_count
  db.exec(`
    DELETE FROM subscriptions WHERE subscriber_channel_id = channel_id;
    DELETE FROM memberships WHERE member_channel_id = channel_id;
    UPDATE channels SET subscribers_count = COALESCE(base_subscribers_count, 0) + (
      SELECT COUNT(*) FROM subscriptions s WHERE s.channel_id = channels.id
    );
    CREATE INDEX IF NOT EXISTS idx_videos_kind ON videos(content_kind, visibility, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_videos_channel ON videos(channel_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_videos_hash ON videos(file_hash);
    CREATE INDEX IF NOT EXISTS idx_comments_target ON comments(target_type, target_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_comments_status ON comments(status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_history_watched ON watch_history(viewer_id, watched_at DESC);
    CREATE INDEX IF NOT EXISTS idx_video_views_counted ON video_views(video_id, counted);
    CREATE INDEX IF NOT EXISTS idx_copyright_channel ON copyright_events(channel_id, status, event_type);
    CREATE INDEX IF NOT EXISTS idx_copyright_video ON copyright_events(video_id, status);
    CREATE INDEX IF NOT EXISTS idx_notifications_rec ON notifications(recipient_viewer_id, created_at DESC);
  `);
}

function migratePerViewerTables() {
  const migrations = [
    {
      name: 'watch_history',
      create: `CREATE TABLE watch_history (
        viewer_id TEXT NOT NULL DEFAULT 'DEFAULT_VIEWER',
        video_id TEXT NOT NULL,
        progress_seconds REAL DEFAULT 0,
        watched_at INTEGER NOT NULL,
        PRIMARY KEY (viewer_id, video_id),
        FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
      )`,
      copy: `INSERT OR IGNORE INTO watch_history (viewer_id, video_id, progress_seconds, watched_at)
             SELECT 'DEFAULT_VIEWER', video_id, progress_seconds, watched_at FROM watch_history_legacy`
    },
    {
      name: 'video_reactions',
      create: `CREATE TABLE video_reactions (
        viewer_id TEXT NOT NULL DEFAULT 'DEFAULT_VIEWER',
        video_id TEXT NOT NULL,
        reaction TEXT NOT NULL CHECK (reaction IN ('like', 'dislike')),
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (viewer_id, video_id),
        FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
      )`,
      copy: `INSERT OR IGNORE INTO video_reactions (viewer_id, video_id, reaction, updated_at)
             SELECT 'DEFAULT_VIEWER', video_id, reaction, updated_at FROM video_reactions_legacy`
    },
    {
      name: 'watch_later',
      create: `CREATE TABLE watch_later (
        viewer_id TEXT NOT NULL DEFAULT 'DEFAULT_VIEWER',
        video_id TEXT NOT NULL,
        added_at INTEGER NOT NULL,
        PRIMARY KEY (viewer_id, video_id),
        FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
      )`,
      copy: `INSERT OR IGNORE INTO watch_later (viewer_id, video_id, added_at)
             SELECT 'DEFAULT_VIEWER', video_id, added_at FROM watch_later_legacy`
    },
    {
      name: 'poll_votes',
      create: `CREATE TABLE poll_votes (
        viewer_id TEXT NOT NULL DEFAULT 'DEFAULT_VIEWER',
        post_id TEXT NOT NULL,
        option_index INTEGER NOT NULL,
        voted_at INTEGER NOT NULL,
        PRIMARY KEY (viewer_id, post_id),
        FOREIGN KEY (post_id) REFERENCES community_posts(id) ON DELETE CASCADE
      )`,
      copy: `INSERT OR IGNORE INTO poll_votes (viewer_id, post_id, option_index, voted_at)
             SELECT 'DEFAULT_VIEWER', post_id, option_index, voted_at FROM poll_votes_legacy`
    }
  ];

  for (const m of migrations) {
    const cols = db.prepare(`PRAGMA table_info(${m.name})`).all().map((c) => c.name);
    if (!cols.includes('viewer_id')) {
      db.exec('PRAGMA foreign_keys = OFF;');
      db.exec(`DROP TABLE IF EXISTS ${m.name}_legacy;`);
      db.exec(`ALTER TABLE ${m.name} RENAME TO ${m.name}_legacy;`);
      db.exec(m.create);
      db.exec(m.copy);
      db.exec(`DROP TABLE ${m.name}_legacy;`);
      db.exec('PRAGMA foreign_keys = ON;');
    }
  }
}

runMigrations();

const DEFAULT_SETTINGS = {
  ambient_mode: true,
  default_speed: 1,
  autoplay: true,
  theater_mode: false,
  loop_default: false,
  sleep_timer_minutes: 0,
  accent_color: '#ff0033',
  active_channel_id: '',
  appearance_theme: 'dark',
  restricted_mode: false,
  language: 'English',
  location: 'Global',
  inline_previews: true,
  always_show_captions: false,
  show_info_cards: true,
  av1_mode: 'auto',
  download_quality: '1080p'
};

const DEFAULT_STUDIO_SETTINGS = {
  general: {
    currency: 'USD — US Dollar',
    defaultSpeed: 1
  },
  channel: {
    country: 'Global',
    keywords: '',
    madeForKidsDefault: 'review', // 'yes' | 'no' | 'review'
    showSubscriberCount: true
  },
  uploadDefaults: {
    titlePrefix: '',
    description: '',
    visibility: 'public',
    tags: '',
    license: 'Standard LarpTube License',
    category: 'People & Blogs',
    language: 'English',
    commentsMode: 'on',
    commentsModeration: 'basic'
  },
  permissions: [
    { role: 'Owner', handle: '@channel_owner', access: 'Full permissions' }
  ],
  communityModeration: {
    moderators: '',
    approvedUsers: '',
    hiddenUsers: '',
    blockedWords: ''
  },
  agreements: {
    termsAccepted: true,
    vipMembershipAccepted: true
  },
  membershipGrowth: {
    highlightMembers: true,
    thankMembers: true,
    specialChats: true,
    setupCompleted: false
  },
  supporterPerks: {
    membershipsEnabled: true,
    superChatEnabled: true,
    superThanksEnabled: true,
    watchPageSupportEnabled: false
  }
};

function ensureDefaults() {
  const insertSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
    insertSetting.run(k, JSON.stringify(v));
  }

  const hasKid = db.prepare('SELECT id FROM kids_profiles LIMIT 1').get();
  if (!hasKid) {
    db.prepare('INSERT INTO kids_profiles (id, name, avatar_emoji, avatar_color, age_group, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
      'kid_default',
      'Explorer Kid',
      '🦊',
      '#ff7043',
      'younger',
      Date.now()
    );
  }
  db.prepare(`
    INSERT OR IGNORE INTO kids_controls (id, active_profile_id, search_enabled, timer_minutes, timer_started_at)
    VALUES (1, 'kid_default', 1, 0, 0)
  `).run();

  ensureOfficialChannel();
}

function ensureOfficialChannel() {
  const cfg = getRuntimeConfig();
  if (!cfg.officialChannel.enabled) return null;
  const officialId = 'LT_OFFICIAL_MAIN';
  const chName = cfg.site.name || 'LarpTube';
  const handle = `@${cfg.officialChannel.username || chName}`;
  const now = Date.now();

  const existing = db.prepare('SELECT id FROM channels WHERE id = ? OR is_official = 1').get(officialId);
  if (existing) {
    db.prepare('UPDATE channels SET is_official = 1 WHERE id = ?').run(existing.id);
    return existing.id;
  }

  const conflictingHandle = db.prepare('SELECT id FROM channels WHERE LOWER(handle) = LOWER(?)').get(handle);
  if (conflictingHandle) {
    db.prepare('UPDATE channels SET is_official = 1, contact_email = COALESCE(NULLIF(contact_email, \'\'), ?) WHERE id = ?')
      .run(cfg.officialChannel.email, conflictingHandle.id);
    return conflictingHandle.id;
  }

  db.prepare(`
    INSERT INTO channels (
      id, name, handle, bio, country, contact_email, links_json, layout_json,
      membership_tiers_json, custom_emojis_json, studio_settings_json,
      subscribers_count, base_subscribers_count, is_official, created_at, updated_at
    ) VALUES (?, ?, ?, ?, 'Global', ?, '[]', ?, ?, ?, ?, 0, 0, 1, ?, ?)
  `).run(
    officialId,
    chName,
    handle,
    `Official ${chName} Creator Channel`,
    cfg.officialChannel.email,
    JSON.stringify({
      show_uploads_shelf: true,
      show_shorts_shelf: true,
      show_music_shelf: true,
      show_posts_shelf: true,
      show_playlists_shelf: true,
      show_membership_tab: true
    }),
    JSON.stringify([
      {
        id: 'tier_member',
        name: `${chName} Member`,
        badge: 'Member',
        color: '#2ba640',
        perks: ['Loyalty badge next to your name in comments', 'Custom channel emojis unlocked', 'Members-only community posts & polls']
      },
      {
        id: 'tier_vip',
        name: 'VIP Insider',
        badge: 'VIP',
        color: '#f5c518',
        perks: ['All Member perks with Gold VIP badge', 'Early access & members-only videos/Shorts']
      }
    ]),
    JSON.stringify([
      { code: ':fire:', label: 'Fire', symbol: '🔥' },
      { code: ':star:', label: 'Star', symbol: '⭐' },
      { code: ':crown:', label: 'Crown', symbol: '👑' }
    ]),
    JSON.stringify(DEFAULT_STUDIO_SETTINGS),
    now,
    now
  );
  return officialId;
}

ensureDefaults();

function getSettings() {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const out = { ...DEFAULT_SETTINGS };
  for (const row of rows) {
    try {
      out[row.key] = JSON.parse(row.value);
    } catch {
      out[row.key] = row.value;
    }
  }
  return out;
}

function updateSettings(partial) {
  const stmt = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  for (const [k, v] of Object.entries(partial)) {
    if (k in DEFAULT_SETTINGS) {
      stmt.run(k, JSON.stringify(v));
    }
  }
  return getSettings();
}

function getViewerSettings(viewerId = '') {
  const base = getSettings();
  if (!viewerId) return base;
  const row = db.prepare('SELECT settings_json FROM viewer_settings WHERE viewer_id = ?').get(viewerId);
  if (!row) return base;
  const parsed = safeParseJson(row.settings_json, {});
  return { ...base, ...parsed };
}

function updateViewerSettings(viewerId = '', partial = {}) {
  if (!viewerId) return updateSettings(partial);
  const current = getViewerSettings(viewerId);
  const next = { ...current };
  for (const [k, v] of Object.entries(partial || {})) {
    if (k in DEFAULT_SETTINGS) next[k] = v;
  }
  const perViewer = {};
  for (const k of Object.keys(DEFAULT_SETTINGS)) {
    perViewer[k] = next[k];
  }
  db.prepare(`
    INSERT INTO viewer_settings (viewer_id, settings_json, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(viewer_id) DO UPDATE SET settings_json = excluded.settings_json, updated_at = excluded.updated_at
  `).run(viewerId, JSON.stringify(perViewer), Date.now());
  return next;
}

function safeParseJson(str, fallback) {
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

module.exports = {
  db,
  DB_PATH,
  DATA_DIR,
  UPLOADS_DIR,
  DEFAULT_STUDIO_SETTINGS,
  getSettings,
  updateSettings,
  getViewerSettings,
  updateViewerSettings,
  ensureOfficialChannel,
  safeParseJson
};
