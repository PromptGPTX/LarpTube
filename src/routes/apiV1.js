const express = require('express');
const crypto = require('node:crypto');
const { db, DB_PATH, UPLOADS_DIR, safeParseJson } = require('../db');
const { getRuntimeConfig } = require('../env');
const { HAS_FFMPEG, HAS_YTDLP } = require('../mediaTools');
const { formatChannel, formatVideo, timeAgo, mergeStudioSettings } = require('../serializers');
const { analyzeVideoSeo, loadRankingContext, scoreFeedVideo, scoreSearchMatch } = require('../algorithm');
const { emitWebhook } = require('../notifier');
const { hasBlockedWord, handleList } = require('./comments');

const router = express.Router();

// Sliding-window in-memory rate limit buckets keyed by keyHash or IP
const rateBuckets = new Map();

function hashKey(rawKey) {
  return crypto.createHash('sha256').update(String(rawKey || '')).digest('hex');
}

function safeEqualStr(a, b) {
  const ba = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

function extractPresentedApiKey(req) {
  const headerKey = String(req.headers['x-api-key'] || '').trim();
  if (headerKey) return headerKey;
  const auth = String(req.headers.authorization || '').trim();
  if (auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim();
  const qKey = String(req.query.api_key || '').trim();
  if (qKey) return qKey;
  return '';
}

function checkRateLimit(bucketId, limitPerMin) {
  const now = Date.now();
  const winStart = now - 60 * 1000;
  const arr = (rateBuckets.get(bucketId) || []).filter((ts) => ts > winStart);
  if (arr.length >= limitPerMin) {
    rateBuckets.set(bucketId, arr);
    return { allowed: false, limit: limitPerMin, remaining: 0 };
  }
  arr.push(now);
  rateBuckets.set(bucketId, arr);
  if (rateBuckets.size > 5000) {
    for (const [k, v] of rateBuckets.entries()) {
      if (!v.length || v[v.length - 1] < winStart) rateBuckets.delete(k);
    }
  }
  return { allowed: true, limit: limitPerMin, remaining: Math.max(0, limitPerMin - arr.length) };
}

function resolveApiKeyRecord(rawKey, cfg) {
  if (!rawKey) return null;

  // Check static keys from .env (LARPTUBE_API_KEYS)
  for (let i = 0; i < cfg.developerApi.envKeys.length; i++) {
    if (safeEqualStr(rawKey, cfg.developerApi.envKeys[i])) {
      return {
        id: `env_key_${i + 1}`,
        source: 'env',
        name: `.env Key #${i + 1}`,
        channelId: '',
        scopes: ['read', 'write'],
        rateLimitPerMin: cfg.developerApi.rateLimitPerMin
      };
    }
  }

  // Check DB-issued keys (hashed with SHA-256)
  const kh = hashKey(rawKey);
  const row = db.prepare('SELECT * FROM api_keys WHERE key_hash = ? AND revoked = 0').get(kh);
  if (!row) return null;

  return {
    id: row.id,
    source: 'db',
    name: row.name,
    channelId: row.channel_id || '',
    scopes: safeParseJson(row.scopes_json, ['read']),
    rateLimitPerMin: Number(row.rate_limit_per_min || cfg.developerApi.rateLimitPerMin)
  };
}

function devApiAuth(requiredScope = 'read', { alwaysRequireKey = false } = {}) {
  return (req, res, next) => {
    const cfg = getRuntimeConfig();
    if (!cfg.developerApi.enabled) {
      return res.status(503).json({
        error: 'LarpTube Developer API is currently disabled (LARPTUBE_API_ENABLED=false).'
      });
    }

    const rawKey = extractPresentedApiKey(req);
    const keyRec = rawKey ? resolveApiKeyRecord(rawKey, cfg) : null;

    if (rawKey && !keyRec) {
      return res.status(401).json({
        error: 'Invalid or revoked API key.',
        hint: 'Pass your key in Authorization: Bearer <key> or x-api-key: <key>.'
      });
    }

    if (!keyRec && (alwaysRequireKey || cfg.developerApi.requireKey)) {
      return res.status(401).json({
        error: 'API key required for this endpoint.',
        hint: 'Create an API key in LT Studio -> Settings -> API & Integrations, or configure LARPTUBE_API_KEYS in .env.'
      });
    }

    if (keyRec && !keyRec.scopes.includes(requiredScope)) {
      return res.status(403).json({
        error: `API key "${keyRec.name}" lacks required "${requiredScope}" scope.`,
        keyScopes: keyRec.scopes
      });
    }

    const limit = keyRec ? keyRec.rateLimitPerMin : cfg.developerApi.rateLimitPerMin;
    const rl = checkRateLimit(keyRec ? keyRec.id : `ip:${req.ip || 'anon'}`, limit);
    res.setHeader('X-RateLimit-Limit', String(rl.limit));
    res.setHeader('X-RateLimit-Remaining', String(rl.remaining));
    if (!rl.allowed) {
      return res.status(429).json({
        error: 'API rate limit exceeded (requests/minute). Please retry shortly.'
      });
    }

    if (keyRec && keyRec.source === 'db') {
      db.prepare('UPDATE api_keys SET requests_count = requests_count + 1, last_used_at = ? WHERE id = ?')
        .run(Date.now(), keyRec.id);
    }

    req.apiKey = keyRec;
    next();
  };
}

// ---------- Studio API Key Management & Integration Health ----------

router.get('/studio/integrations', (_req, res) => {
  const cfg = getRuntimeConfig();
  const activeKeyCount = db.prepare('SELECT COUNT(*) AS c FROM api_keys WHERE revoked = 0').get()?.c || 0;
  res.json({
    developerApi: {
      enabled: cfg.developerApi.enabled,
      requireKey: cfg.developerApi.requireKey,
      rateLimitPerMin: cfg.developerApi.rateLimitPerMin,
      envKeyCount: cfg.developerApi.envKeys.length,
      dbActiveKeyCount: Number(activeKeyCount),
      basePath: '/api/v1',
      openApiPath: '/api/v1/openapi.json'
    },
    googleAuth: {
      enabled: cfg.googleAuth.enabled,
      configured: Boolean(cfg.googleAuth.clientId && cfg.googleAuth.clientSecret),
      redirectUri: cfg.googleAuth.redirectUri,
      scopes: cfg.googleAuth.scopes
    },
    youtubeApi: {
      configured: cfg.youtubeApi.enabled
    },
    storage: {
      dbPath: DB_PATH,
      uploadsDir: UPLOADS_DIR,
      maxUploadMb: cfg.maxUploadMb
    },
    mediaTools: {
      ffmpegAvailable: HAS_FFMPEG,
      ytdlpAvailable: HAS_YTDLP
    }
  });
});

router.get('/studio/api-keys', (req, res) => {
  const channelId = String(req.query.channelId || '').trim();
  const rows = channelId
    ? db.prepare('SELECT id, name, channel_id, key_prefix, scopes_json, rate_limit_per_min, requests_count, last_used_at, revoked, created_at FROM api_keys WHERE channel_id = ? OR channel_id = \'\' ORDER BY created_at DESC').all(channelId)
    : db.prepare('SELECT id, name, channel_id, key_prefix, scopes_json, rate_limit_per_min, requests_count, last_used_at, revoked, created_at FROM api_keys ORDER BY created_at DESC').all();

  res.json({
    apiKeys: rows.map((r) => ({
      id: r.id,
      name: r.name,
      channelId: r.channel_id,
      keyPrefix: r.key_prefix,
      scopes: safeParseJson(r.scopes_json, ['read']),
      rateLimitPerMin: r.rate_limit_per_min,
      requestsCount: r.requests_count,
      lastUsedAt: r.last_used_at,
      revoked: Boolean(r.revoked),
      createdAt: r.created_at
    }))
  });
});

router.post('/studio/api-keys', (req, res) => {
  const name = String(req.body.name || '').trim();
  if (!name) return res.status(400).json({ error: 'API key name is required' });

  const channelId = String(req.body.channelId || '').trim();
  const rawScopes = Array.isArray(req.body.scopes) ? req.body.scopes : ['read'];
  const scopes = [...new Set(rawScopes.filter((s) => ['read', 'write'].includes(s)))];
  if (!scopes.length) scopes.push('read');

  const rateLimitPerMin = Math.min(2000, Math.max(10, Number(req.body.rateLimitPerMin) || getRuntimeConfig().developerApi.rateLimitPerMin));
  const rawKey = `lt_live_${crypto.randomBytes(20).toString('hex')}`;
  const keyPrefix = `${rawKey.slice(0, 14)}...${rawKey.slice(-4)}`;
  const id = `key_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
  const now = Date.now();

  db.prepare(`
    INSERT INTO api_keys (id, name, channel_id, key_prefix, key_hash, scopes_json, rate_limit_per_min, requests_count, last_used_at, revoked, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?)
  `).run(id, name.slice(0, 80), channelId, keyPrefix, hashKey(rawKey), JSON.stringify(scopes), rateLimitPerMin, now);

  res.status(201).json({
    apiKey: {
      id,
      name: name.slice(0, 80),
      channelId,
      keyPrefix,
      rawKey,
      scopes,
      rateLimitPerMin,
      requestsCount: 0,
      revoked: false,
      createdAt: now
    }
  });
});

router.delete('/studio/api-keys/:id', (req, res) => {
  const existing = db.prepare('SELECT id FROM api_keys WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'API key not found' });
  if (req.query.purge === '1') {
    db.prepare('DELETE FROM api_keys WHERE id = ?').run(req.params.id);
    return res.json({ ok: true, id: req.params.id, deleted: true });
  }
  db.prepare('UPDATE api_keys SET revoked = 1 WHERE id = ?').run(req.params.id);
  res.json({ ok: true, id: req.params.id, revoked: true });
});

// ---------- Public Versioned Developer API (/api/v1) ----------

router.get('/v1', devApiAuth('read'), (req, res) => {
  const cfg = getRuntimeConfig();
  res.json({
    name: 'LarpTube Developer API',
    version: '1.0.0',
    requireKeyForReads: cfg.developerApi.requireKey,
    authenticatedKey: req.apiKey ? { name: req.apiKey.name, scopes: req.apiKey.scopes } : null,
    endpoints: {
      openApiSpec: 'GET /api/v1/openapi.json',
      listVideos: 'GET /api/v1/videos?limit=20&sort=trending&category=All',
      getVideo: 'GET /api/v1/videos/:id',
      recordView: 'POST /api/v1/videos/:id/view (requires write API key)',
      listChannels: 'GET /api/v1/channels',
      getChannel: 'GET /api/v1/channels/:id',
      search: 'GET /api/v1/search?q=tutorial',
      postComment: 'POST /api/v1/comments (requires write API key)',
      youtubeExternal: 'GET /api/v1/external/youtube?q=lofi (requires YOUTUBE_API_KEY in .env)'
    }
  });
});

router.get('/v1/openapi.json', devApiAuth('read'), (_req, res) => {
  res.json({
    openapi: '3.0.3',
    info: {
      title: 'LarpTube Developer API',
      version: '1.0.0',
      description: 'Standalone REST API for accessing channels, videos, search, SEO scores, comments, and optional YouTube Data API v3 enrichment.'
    },
    components: {
      securitySchemes: {
        ApiKeyHeader: { type: 'apiKey', in: 'header', name: 'x-api-key' },
        BearerAuth: { type: 'http', scheme: 'bearer' }
      }
    },
    paths: {
      '/api/v1/videos': { get: { summary: 'List public videos', parameters: [{ name: 'limit', in: 'query', schema: { type: 'integer' } }, { name: 'sort', in: 'query', schema: { type: 'string' } }] } },
      '/api/v1/videos/{id}': { get: { summary: 'Get video metadata & SEO report' } },
      '/api/v1/channels': { get: { summary: 'List channels ordered by subscribers' } },
      '/api/v1/channels/{id}': { get: { summary: 'Get channel profile and public videos' } },
      '/api/v1/search': { get: { summary: 'Search public videos and channels', parameters: [{ name: 'q', in: 'query', required: true, schema: { type: 'string' } }] } },
      '/api/v1/comments': { post: { summary: 'Post a comment using a write-scoped API key', security: [{ ApiKeyHeader: [] }, { BearerAuth: [] }] } },
      '/api/v1/external/youtube': { get: { summary: 'Query official YouTube Data API v3 when YOUTUBE_API_KEY is configured' } }
    }
  });
});

router.get('/v1/videos', devApiAuth('read'), (req, res) => {
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 24));
  const offset = Math.max(0, Number(req.query.offset) || 0);
  const sort = ['recommended', 'trending', 'latest', 'top'].includes(req.query.sort) ? req.query.sort : 'recommended';
  const category = String(req.query.category || 'All');
  const channelId = String(req.query.channelId || '').trim();

  const chMap = new Map(db.prepare('SELECT * FROM channels').all().map((c) => [c.id, c]));
  const ctx = loadRankingContext('');
  let sql = `SELECT * FROM videos WHERE visibility = 'public' AND COALESCE(copyright_status, 'none') != 'strike'`;
  const params = [];
  if (category && category !== 'All') {
    sql += ` AND LOWER(category) = LOWER(?)`;
    params.push(category);
  }
  if (channelId) {
    sql += ` AND channel_id = ?`;
    params.push(channelId);
  }
  const rows = db.prepare(sql).all(...params);
  rows.sort((a, b) => scoreFeedVideo(b, chMap.get(b.channel_id), ctx, sort) - scoreFeedVideo(a, chMap.get(a.channel_id), ctx, sort));

  res.json({
    total: rows.length,
    limit,
    offset,
    videos: rows.slice(offset, offset + limit).map((r) => formatVideo(r, chMap.get(r.channel_id)))
  });
});

router.get('/v1/videos/:id', devApiAuth('read'), (req, res) => {
  const row = db.prepare(`SELECT * FROM videos WHERE id = ? AND visibility = 'public' AND COALESCE(copyright_status, 'none') != 'strike'`).get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Public video not found' });
  const ch = db.prepare('SELECT * FROM channels WHERE id = ?').get(row.channel_id);
  const v = formatVideo(row, ch);
  v.seo = analyzeVideoSeo({
    title: row.title,
    description: row.description,
    tags: safeParseJson(row.tags_json, []),
    seoKeywords: row.seo_keywords || '',
    thumbnail: row.thumbnail_url || '',
    subtitles: safeParseJson(row.subtitles_json, [])
  }, ch ? { studioSettings: mergeStudioSettings(ch.studio_settings_json) } : null);
  res.json({ video: v });
});

router.post('/v1/videos/:id/view', devApiAuth('write', { alwaysRequireKey: true }), (req, res) => {
  const row = db.prepare(`SELECT * FROM videos WHERE id = ? AND visibility = 'public' AND COALESCE(copyright_status, 'none') != 'strike'`).get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Public video not found' });
  const viewerKey = String(req.body?.viewerKey || `api:${req.apiKey?.id || req.ip || 'anon'}`).slice(0, 80);
  const delta = Math.max(0, Math.min(30, Number(req.body?.deltaSeconds || 5)));
  const effDur = Number(row.duration_seconds || 0);
  const reqSec = effDur > 0 ? Number((effDur * 0.03).toFixed(3)) : 3;
  const now = Date.now();
  db.prepare(`
    INSERT INTO video_views (video_id, viewer_id, watched_seconds, counted, counted_at, updated_at)
    VALUES (?, ?, ?, 0, 0, ?)
    ON CONFLICT(video_id, viewer_id) DO UPDATE SET
      watched_seconds = video_views.watched_seconds + excluded.watched_seconds,
      updated_at = excluded.updated_at
  `).run(row.id, viewerKey, delta, now);
  const vv = db.prepare('SELECT watched_seconds, counted FROM video_views WHERE video_id = ? AND viewer_id = ?').get(row.id, viewerKey);
  if (vv && !vv.counted && Number(vv.watched_seconds) >= reqSec) {
    const upd = db.prepare('UPDATE video_views SET counted = 1, counted_at = ? WHERE video_id = ? AND viewer_id = ? AND counted = 0').run(now, row.id, viewerKey);
    if (upd.changes > 0) db.prepare('UPDATE videos SET views = views + 1 WHERE id = ?').run(row.id);
  }
  const fresh = db.prepare('SELECT views FROM videos WHERE id = ?').get(row.id);
  const freshVv = db.prepare('SELECT watched_seconds, counted FROM video_views WHERE video_id = ? AND viewer_id = ?').get(row.id, viewerKey);
  res.json({ ok: true, views: Number(fresh?.views || 0), counted: Boolean(freshVv?.counted), watchedSeconds: Number(freshVv?.watched_seconds || 0), requiredSeconds: reqSec });
});

router.get('/v1/channels', devApiAuth('read'), (req, res) => {
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
  const rows = db.prepare('SELECT * FROM channels ORDER BY subscribers_count DESC LIMIT ?').all(limit);
  res.json({ channels: rows.map((c) => formatChannel(c)) });
});

router.get('/v1/channels/:id', devApiAuth('read'), (req, res) => {
  const key = decodeURIComponent(req.params.id);
  const row = key.startsWith('@')
    ? db.prepare('SELECT * FROM channels WHERE LOWER(handle) = LOWER(?)').get(key)
    : db.prepare('SELECT * FROM channels WHERE id = ?').get(key);
  if (!row) return res.status(404).json({ error: 'Channel not found' });
  const vids = db.prepare(`SELECT * FROM videos WHERE channel_id = ? AND visibility = 'public' ORDER BY created_at DESC LIMIT 50`).all(row.id);
  res.json({
    channel: formatChannel(row),
    videos: vids.map((v) => formatVideo(v, row))
  });
});

router.get('/v1/search', devApiAuth('read'), (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  if (!q) return res.status(400).json({ error: 'Query parameter "q" is required' });
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
  const chMap = new Map(db.prepare('SELECT * FROM channels').all().map((c) => [c.id, c]));
  const ctx = loadRankingContext('');
  const allPublic = db.prepare(`SELECT * FROM videos WHERE visibility = 'public' AND COALESCE(copyright_status, 'none') != 'strike' LIMIT 400`).all();
  const videos = allPublic
    .map((r) => ({ r, score: scoreSearchMatch(q, r, chMap.get(r.channel_id), ctx) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => formatVideo(x.r, chMap.get(x.r.channel_id)));

  const pat = `%${q}%`;
  const channels = db.prepare('SELECT * FROM channels WHERE LOWER(name) LIKE ? OR LOWER(handle) LIKE ? LIMIT 10').all(pat, pat).map(formatChannel);
  res.json({ query: q, videos, channels });
});

router.post('/v1/comments', devApiAuth('write', { alwaysRequireKey: true }), (req, res) => {
  const targetId = String(req.body.videoId || req.body.targetId || '').trim();
  const content = String(req.body.content || '').trim();
  if (!targetId || !content) return res.status(400).json({ error: 'videoId and content are required' });
  const vid = db.prepare(`SELECT * FROM videos WHERE id = ? AND visibility = 'public' AND COALESCE(copyright_status, 'none') != 'strike'`).get(targetId);
  if (!vid) return res.status(404).json({ error: 'Target public video not found' });

  if (vid.made_for_kids) return res.status(403).json({ error: 'Comments are turned off for Made for Kids videos.' });
  if (vid.comments_mode === 'off' || vid.comments_mode === 'pause') {
    return res.status(403).json({ error: 'Comments are disabled on this video by the creator.' });
  }
  const authorChannelId = String(req.body.channelId || req.apiKey?.channelId || '').trim();
  if (vid.comments_who === 'members' && authorChannelId !== vid.channel_id) {
    const mem = authorChannelId ? db.prepare('SELECT 1 FROM memberships WHERE member_channel_id = ? AND channel_id = ?').get(authorChannelId, vid.channel_id) : null;
    if (!mem) return res.status(403).json({ error: 'Only VIP channel members can comment on this video.' });
  }

  const ownerCh = db.prepare('SELECT studio_settings_json FROM channels WHERE id = ?').get(vid.channel_id);
  const ch = authorChannelId ? db.prepare('SELECT name, handle, avatar FROM channels WHERE id = ?').get(authorChannelId) : null;
  if (ownerCh) {
    const st = mergeStudioSettings(ownerCh.studio_settings_json);
    const cm = st.communityModeration || {};
    const hidden = handleList(cm.hiddenUsers);
    if (ch?.handle && hidden.includes(ch.handle.toLowerCase())) {
      return res.status(403).json({ error: 'Channel is hidden by the video creator.' });
    }
    if (hasBlockedWord(content, cm.blockedWords)) {
      return res.status(400).json({ error: 'Comment blocked by Studio moderation word filters.' });
    }
  }

  const authorName = String(req.body.authorName || ch?.name || req.apiKey?.name || 'API Bot').slice(0, 60);
  const now = Date.now();
  const id = `cmt_${now}_${crypto.randomBytes(3).toString('hex')}`;

  db.prepare(`
    INSERT INTO comments (id, target_type, target_id, parent_id, author_channel_id, author_name, author_handle, author_avatar, author_badge, content, attachments_json, likes, status, created_at)
    VALUES (?, 'video', ?, '', ?, ?, ?, ?, '', ?, '[]', 0, 'published', ?)
  `).run(id, targetId, authorChannelId, authorName, ch?.handle || '@api', ch?.avatar || '', content.slice(0, 2000), now);

  emitWebhook('comment.created', { commentId: id, targetType: 'video', targetId, source: 'api_v1' }).catch(() => {});
  res.status(201).json({
    comment: { id, videoId: targetId, authorName, content: content.slice(0, 2000), createdAt: now, publishedText: timeAgo(now) }
  });
});

router.get('/v1/external/youtube', devApiAuth('read'), async (req, res, next) => {
  try {
    const cfg = getRuntimeConfig();
    if (!cfg.youtubeApi.enabled) {
      return res.status(501).json({
        configured: false,
        error: 'YOUTUBE_API_KEY is not configured in .env.',
        setupGuide: 'Set YOUTUBE_API_KEY=... in your .env file (see docs/API_SETUP.md#youtube-data-api-v3).'
      });
    }

    const videoId = String(req.query.videoId || '').trim();
    const q = String(req.query.q || '').trim();
    const maxResults = Math.min(25, Math.max(1, Number(req.query.maxResults) || 10));

    if (videoId) {
      const apiUrl = new URL('https://www.googleapis.com/youtube/v3/videos');
      apiUrl.searchParams.set('part', 'snippet,statistics,contentDetails');
      apiUrl.searchParams.set('id', videoId);
      apiUrl.searchParams.set('key', cfg.youtubeApi.apiKey);
      const r = await fetch(apiUrl.toString());
      const data = await r.json();
      if (!r.ok) return res.status(r.status).json({ error: data.error?.message || 'YouTube API error' });
      return res.json({ source: 'youtube_data_api_v3', items: data.items || [] });
    }

    if (!q) return res.status(400).json({ error: 'Provide ?q=<search> or ?videoId=<id>' });
    const searchUrl = new URL('https://www.googleapis.com/youtube/v3/search');
    searchUrl.searchParams.set('part', 'snippet');
    searchUrl.searchParams.set('type', 'video');
    searchUrl.searchParams.set('maxResults', String(maxResults));
    searchUrl.searchParams.set('q', q);
    searchUrl.searchParams.set('key', cfg.youtubeApi.apiKey);
    const r = await fetch(searchUrl.toString());
    const data = await r.json();
    if (!r.ok) return res.status(r.status).json({ error: data.error?.message || 'YouTube API error' });
    return res.json({ source: 'youtube_data_api_v3', query: q, items: data.items || [] });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
