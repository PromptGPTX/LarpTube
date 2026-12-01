const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const { db, DATA_DIR, UPLOADS_DIR, safeParseJson } = require('../db');
const { getRuntimeConfig } = require('../env');
const { formatChannel, formatVideo } = require('../serializers');
const { convertToMp3, formatSecondsToDuration } = require('../mediaTools');
const { resolveViewerContext, canViewerAccessVideo, hasChannelMembership, resolveUploadFile } = require('../viewer');
const { sanitizeExternalHttpUrl } = require('../uploadGuard');
const {
  analyzeVideoSeo,
  loadRankingContext,
  scoreFeedVideo,
  scoreSearchMatch,
  scoreRelatedVideo
} = require('../algorithm');
const { getBaseUrl, buildSeoPayload } = require('../seo');

const router = express.Router();
const CACHE_DIR = path.join(DATA_DIR, 'cache');

function getChannelMap() {
  return new Map(db.prepare('SELECT * FROM channels').all().map((c) => [c.id, c]));
}

router.get('/ports', (req, res) => {
  const host = String(req.headers.host || 'localhost:3000').split(':')[0].replace(/[^\w.-]/g, '');
  const fwdProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  const proto = req.secure || fwdProto === 'https' ? 'https' : 'http';
  const cfg = getRuntimeConfig();
  res.json({
    mainUrl: cfg.publicUrls.main || `${proto}://${host}:${cfg.ports.main}`,
    kidsUrl: cfg.publicUrls.kids || `${proto}://${host}:${cfg.ports.kids}`,
    musicUrl: cfg.publicUrls.music || `${proto}://${host}:${cfg.ports.music}`,
    studioUrl: cfg.publicUrls.studio || `${proto}://${host}:${cfg.ports.studio}`
  });
});

router.get('/seo', (req, res) => {
  const appName = String(req.query.app || 'LarpTube');
  const reqPath = String(req.query.path || '/');
  const urlObj = new URL(reqPath, `http://${req.headers.host || 'localhost:3000'}`);
  const fakeReq = {
    path: urlObj.pathname,
    originalUrl: urlObj.pathname + urlObj.search,
    query: Object.fromEntries(urlObj.searchParams.entries()),
    headers: req.headers,
    secure: req.secure
  };
  res.json(buildSeoPayload(fakeReq, appName, getBaseUrl(req, undefined, appName)));
});

router.post('/seo/analyze', (req, res) => {
  res.json({ seo: analyzeVideoSeo(req.body || {}) });
});

router.get('/feed', (req, res) => {
  const category = String(req.query.category || 'All');
  const sort = ['recommended', 'trending', 'latest', 'top'].includes(req.query.sort) ? req.query.sort : 'recommended';
  const viewer = resolveViewerContext(req);
  const chMap = getChannelMap();
  const ctx = loadRankingContext(viewer.activeChannelId || viewer.viewerIdForActions);

  let sql = `SELECT * FROM videos WHERE visibility = 'public' AND COALESCE(copyright_status, 'none') != 'strike' AND content_kind != 'short'`;
  if (viewer.settings.restricted_mode) sql += ` AND COALESCE(age_restricted, 0) = 0`;
  const params = [];
  if (category && category !== 'All') {
    if (category === 'Live') {
      sql += ` AND content_kind = 'live'`;
    } else {
      sql += ` AND (LOWER(category) = LOWER(?) OR LOWER(music_genre) = LOWER(?))`;
      params.push(category, category);
    }
  }

  const videoRows = db.prepare(sql).all(...params);
  videoRows.sort((a, b) => scoreFeedVideo(b, chMap.get(b.channel_id), ctx, sort) - scoreFeedVideo(a, chMap.get(a.channel_id), ctx, sort));
  const videos = videoRows.slice(0, 120).map((v) => formatVideo(v, chMap.get(v.channel_id)));

  let shortSql = `SELECT * FROM videos WHERE visibility = 'public' AND COALESCE(copyright_status, 'none') != 'strike' AND content_kind = 'short'`;
  if (viewer.settings.restricted_mode) shortSql += ` AND COALESCE(age_restricted, 0) = 0`;
  const shortRows = db.prepare(shortSql).all();
  shortRows.sort((a, b) => scoreFeedVideo(b, chMap.get(b.channel_id), ctx, sort) - scoreFeedVideo(a, chMap.get(a.channel_id), ctx, sort));
  const shorts = shortRows.slice(0, 30).map((v) => formatVideo(v, chMap.get(v.channel_id)));

  res.json({ category, sort, videos, shorts });
});

router.get('/shorts', (req, res) => {
  const chMap = getChannelMap();
  const viewer = resolveViewerContext(req);
  const ctx = loadRankingContext(viewer.activeChannelId || viewer.viewerIdForActions);
  let sql = `SELECT * FROM videos WHERE visibility = 'public' AND COALESCE(copyright_status, 'none') != 'strike' AND content_kind = 'short'`;
  if (viewer.settings.restricted_mode) sql += ` AND COALESCE(age_restricted, 0) = 0`;
  const rows = db.prepare(sql).all();
  rows.sort((a, b) => scoreFeedVideo(b, chMap.get(b.channel_id), ctx, 'recommended') - scoreFeedVideo(a, chMap.get(a.channel_id), ctx, 'recommended'));
  const shorts = rows.slice(0, 100).map((v) => formatVideo(v, chMap.get(v.channel_id)));
  res.json({ shorts });
});

router.get('/search', (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const filter = String(req.query.filter || 'all');
  const durationFilter = String(req.query.duration || 'all'); // all | short (<4m) | medium (4-20m) | long (>20m)
  const dateFilter = String(req.query.date || 'all'); // all | today | week | month
  const sort = String(req.query.sort || 'relevance'); // relevance | date | views
  const hasSubtitles = req.query.subtitles === '1' || req.query.subtitles === 'true';

  if (!q) return res.json({ query: '', videos: [], shorts: [], channels: [], playlists: [] });

  const chMap = getChannelMap();
  const viewer = resolveViewerContext(req);
  const ctx = loadRankingContext(viewer.activeChannelId || viewer.viewerIdForActions);
  const pat = `%${q}%`;

  let sql = `SELECT * FROM videos WHERE visibility = 'public' AND COALESCE(copyright_status, 'none') != 'strike'`;
  if (viewer.settings.restricted_mode) sql += ` AND COALESCE(age_restricted, 0) = 0`;

  const allPublic = db.prepare(sql).all();
  const now = Date.now();
  const cutoffMs = { today: 86400000, week: 7 * 86400000, month: 30 * 86400000 }[dateFilter] || 0;

  let scored = allPublic
    .map((v) => ({ row: v, score: scoreSearchMatch(q, v, chMap.get(v.channel_id), ctx) }))
    .filter((item) => item.score > 0);

  if (cutoffMs) {
    scored = scored.filter((item) => (now - Number(item.row.created_at || 0)) <= cutoffMs);
  }
  if (durationFilter === 'short') {
    scored = scored.filter((item) => Number(item.row.duration_seconds || 0) < 240);
  } else if (durationFilter === 'medium') {
    scored = scored.filter((item) => {
      const s = Number(item.row.duration_seconds || 0);
      return s >= 240 && s <= 1200;
    });
  } else if (durationFilter === 'long') {
    scored = scored.filter((item) => Number(item.row.duration_seconds || 0) > 1200);
  }
  if (hasSubtitles) {
    scored = scored.filter((item) => safeParseJson(item.row.subtitles_json, []).length > 0);
  }

  if (sort === 'date') {
    scored.sort((a, b) => Number(b.row.created_at || 0) - Number(a.row.created_at || 0));
  } else if (sort === 'views') {
    scored.sort((a, b) => Number(b.row.views || 0) - Number(a.row.views || 0));
  } else {
    scored.sort((a, b) => b.score - a.score);
  }

  const formatted = scored.slice(0, 80).map((item) => formatVideo(item.row, chMap.get(item.row.channel_id)));
  const videos = formatted.filter((v) => {
    if (filter === 'live') return v.isLive;
    if (filter === 'music') return v.isMusic;
    return !v.isShort;
  });
  const shorts = formatted.filter((v) => v.isShort);

  const channels = db.prepare(`
    SELECT * FROM channels
    WHERE LOWER(name) LIKE ? OR LOWER(handle) LIKE ? OR LOWER(bio) LIKE ?
    ORDER BY subscribers_count DESC LIMIT 20
  `).all(pat, pat, pat).map((c) => ({ ...formatChannel(c), channelId: c.id }));

  const playlists = db.prepare(`
    SELECT * FROM playlists
    WHERE visibility = 'public' AND (LOWER(name) LIKE ? OR LOWER(description) LIKE ?)
    ORDER BY created_at DESC LIMIT 20
  `).all(pat, pat).map((pl) => {
    const firstItem = db.prepare('SELECT v.thumbnail_url FROM playlist_items pi JOIN videos v ON v.id = pi.video_id WHERE pi.playlist_id = ? LIMIT 1').get(pl.id);
    const cnt = db.prepare('SELECT COUNT(*) AS c FROM playlist_items WHERE playlist_id = ?').get(pl.id);
    return {
      playlistId: pl.id,
      title: pl.name,
      thumbnail: firstItem?.thumbnail_url || '',
      countText: `${cnt?.c || 0} videos`
    };
  });

  res.json({ query: q, videos, shorts, channels, playlists });
});

router.get('/suggestions', (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  if (!q) return res.json({ suggestions: [] });
  const pat = `%${q}%`;
  const viewer = resolveViewerContext(req);
  const restClause = viewer.settings.restricted_mode ? 'AND COALESCE(age_restricted, 0) = 0' : '';
  const vidTitles = db.prepare(`SELECT title FROM videos WHERE visibility = 'public' AND COALESCE(copyright_status, 'none') != 'strike' ${restClause} AND (LOWER(title) LIKE ? OR LOWER(tags_json) LIKE ? OR LOWER(seo_keywords) LIKE ?) ORDER BY views DESC LIMIT 8`).all(pat, pat, pat).map((r) => r.title);
  const chNames = db.prepare(`SELECT name FROM channels WHERE LOWER(name) LIKE ? OR LOWER(handle) LIKE ? LIMIT 5`).all(pat, pat).map((r) => r.name);
  const suggestions = [...new Set([...vidTitles, ...chNames])].slice(0, 10);
  res.json({ suggestions });
});

// Enforces visibility (private owner-only), strike block, and VIP membership gate; never counts views on load
router.get('/video/:id', (req, res) => {
  const id = req.params.id;
  const row = db.prepare('SELECT * FROM videos WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: 'Video not found on LarpTube' });

  const chRow = db.prepare('SELECT * FROM channels WHERE id = ?').get(row.channel_id);
  const access = canViewerAccessVideo(row, req);
  const viewerCtx = access.viewer;

  if (!access.allowed && (access.reason === 'private' || access.reason === 'copyright_strike')) {
    return res.status(access.status).json({ error: access.error, reason: access.reason });
  }

  const video = formatVideo(row, chRow);
  const chMap = getChannelMap();
  const rankCtx = loadRankingContext(viewerCtx.activeChannelId || viewerCtx.viewerIdForActions);

  let relSql = `SELECT * FROM videos WHERE id != ? AND visibility = 'public' AND COALESCE(copyright_status, 'none') != 'strike'`;
  if (viewerCtx.settings.restricted_mode) relSql += ` AND COALESCE(age_restricted, 0) = 0`;
  const candRows = db.prepare(relSql).all(id);
  candRows.sort((a, b) => scoreRelatedVideo(row, b, chMap.get(b.channel_id), rankCtx) - scoreRelatedVideo(row, a, chMap.get(a.channel_id), rankCtx));
  const related = candRows.slice(0, 18).map((r) => formatVideo(r, chMap.get(r.channel_id)));

  const activeStrike = row.copyright_status === 'strike'
    ? db.prepare("SELECT * FROM copyright_events WHERE video_id = ? AND event_type = 'strike' AND status IN ('active','appealed') ORDER BY created_at DESC LIMIT 1").get(id)
    : null;

  const viewerId = viewerCtx.viewerIdForActions;
  const reactionRow = db.prepare('SELECT reaction FROM video_reactions WHERE viewer_id = ? AND video_id = ?').get(viewerId, id);
  const wlRow = db.prepare('SELECT video_id FROM watch_later WHERE viewer_id = ? AND video_id = ?').get(viewerId, id);
  const subRow = db.prepare('SELECT * FROM subscriptions WHERE subscriber_channel_id = ? AND channel_id = ?').get(viewerId, row.channel_id);
  const memRow = db.prepare('SELECT * FROM memberships WHERE member_channel_id = ? AND channel_id = ?').get(viewerId, row.channel_id);
  const plRows = db.prepare('SELECT playlist_id FROM playlist_items WHERE video_id = ?').all(id);
  const likeCountRow = db.prepare("SELECT COUNT(*) AS c FROM video_reactions WHERE video_id = ? AND reaction = 'like'").get(id);
  const viewRow = viewerCtx.viewerKey
    ? db.prepare('SELECT watched_seconds, counted FROM video_views WHERE video_id = ? AND viewer_id = ?').get(id, viewerCtx.viewerKey)
    : null;

  const effectiveDuration = Number(row.duration_seconds || 0);
  const requiredViewSeconds = effectiveDuration > 0 ? Number((effectiveDuration * 0.03).toFixed(3)) : 3;

  const membersBlocked = !access.allowed && access.reason === 'members_only';

  res.json({
    ...video,
    // Strip protected media URLs when viewer has not joined channel membership
    mediaUrl: membersBlocked ? '' : video.mediaUrl,
    audioUrl: membersBlocked ? '' : video.audioUrl,
    qualities: membersBlocked ? {} : video.qualities,
    membershipRequired: membersBlocked,
    likeCount: Number(likeCountRow?.c || 0),
    likeCountText: video.showLikes ? (likeCountRow?.c ? String(likeCountRow.c) : 'Like') : 'Hidden',
    channel: formatChannel(chRow),
    related,
    userReaction: reactionRow?.reaction || null,
    inWatchLater: Boolean(wlRow),
    isOwner: viewerCtx.isOwner,
    isSubscribed: viewerCtx.isOwner ? false : Boolean(subRow),
    bellMode: subRow?.bell_mode || 'personalized',
    membership: viewerCtx.isOwner ? null : (memRow || null),
    playlistIds: plRows.map((p) => p.playlist_id),
    viewCounted: Boolean(viewRow?.counted),
    watchedSeconds: Number(viewRow?.watched_seconds || 0),
    requiredViewSeconds,
    strikeBlocked: Boolean(activeStrike && !viewerCtx.isOwner),
    activeStrike: activeStrike || null
  });
});

// Counts AT MOST 1 view per unique viewer after watching >= 3% of video duration; never counts owner
router.post('/video/:id/view', (req, res) => {
  const id = req.params.id;
  const row = db.prepare('SELECT * FROM videos WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: 'Video not found' });

  const access = canViewerAccessVideo(row, req);
  if (!access.allowed) return res.status(access.status).json({ error: access.error });
  const viewerCtx = access.viewer;

  const durationHint = Number(req.body?.durationSeconds || 0);
  let effectiveDuration = Number(row.duration_seconds || 0);
  if (effectiveDuration <= 0 && Number.isFinite(durationHint) && durationHint > 0) {
    effectiveDuration = Math.round(durationHint);
    db.prepare('UPDATE videos SET duration_seconds = ?, duration = ? WHERE id = ?')
      .run(effectiveDuration, formatSecondsToDuration(effectiveDuration), id);
  }

  const requiredSeconds = effectiveDuration > 0 ? Number((effectiveDuration * 0.03).toFixed(3)) : 3;

  if (viewerCtx.isOwner) {
    return res.json({
      ok: true,
      isOwner: true,
      counted: false,
      reason: 'owner_excluded',
      views: Number(row.views || 0),
      viewsText: `${Number(row.views || 0).toLocaleString()} view${Number(row.views || 0) === 1 ? '' : 's'}`,
      watchedSeconds: 0,
      requiredSeconds,
      percentWatched: 0
    });
  }

  const delta = Math.max(0, Math.min(30, Number(req.body?.deltaSeconds || 0)));
  const now = Date.now();
  const prevRow = db.prepare('SELECT watched_seconds FROM video_views WHERE video_id = ? AND viewer_id = ?').get(id, viewerCtx.viewerKey);
  const prevWatched = Number(prevRow?.watched_seconds || 0);
  const maxTrackableSeconds = effectiveDuration > 0 ? Math.max(effectiveDuration * 1.5, 60) : 3600;
  const effectiveDelta = prevWatched >= maxTrackableSeconds ? 0 : Math.min(delta, maxTrackableSeconds - prevWatched);

  db.prepare(`
    INSERT INTO video_views (video_id, viewer_id, watched_seconds, counted, counted_at, updated_at)
    VALUES (?, ?, ?, 0, 0, ?)
    ON CONFLICT(video_id, viewer_id) DO UPDATE SET
      watched_seconds = video_views.watched_seconds + excluded.watched_seconds,
      updated_at = excluded.updated_at
  `).run(id, viewerCtx.viewerKey, effectiveDelta, now);

  if (effectiveDelta > 0) {
    db.prepare('UPDATE videos SET watch_seconds = watch_seconds + ? WHERE id = ?').run(effectiveDelta, id);
  }

  const vv = db.prepare('SELECT * FROM video_views WHERE video_id = ? AND viewer_id = ?').get(id, viewerCtx.viewerKey);
  if (vv && !vv.counted && Number(vv.watched_seconds) >= requiredSeconds) {
    const upd = db.prepare('UPDATE video_views SET counted = 1, counted_at = ? WHERE video_id = ? AND viewer_id = ? AND counted = 0').run(now, id, viewerCtx.viewerKey);
    if (upd.changes > 0) {
      db.prepare('UPDATE videos SET views = views + 1 WHERE id = ?').run(id);
    }
  }

  const freshVideo = db.prepare('SELECT views FROM videos WHERE id = ?').get(id);
  const freshView = db.prepare('SELECT watched_seconds, counted FROM video_views WHERE video_id = ? AND viewer_id = ?').get(id, viewerCtx.viewerKey);
  const views = Number(freshVideo?.views || 0);
  const watchedSeconds = Number(freshView?.watched_seconds || 0);

  res.json({
    ok: true,
    isOwner: false,
    counted: Boolean(freshView?.counted),
    views,
    viewsText: `${views.toLocaleString()} view${views === 1 ? '' : 's'}`,
    watchedSeconds,
    requiredSeconds,
    percentWatched: effectiveDuration > 0 ? Math.min(100, Number(((watchedSeconds / effectiveDuration) * 100).toFixed(2))) : (freshView?.counted ? 100 : 0)
  });
});

function parseHttpRange(rangeHeader, fileSize) {
  const raw = String(rangeHeader || '').trim();
  if (!raw.startsWith('bytes=') || raw.includes(',')) return { invalid: true };
  const spec = raw.slice(6).trim();
  const dashIdx = spec.indexOf('-');
  if (dashIdx === -1) return { invalid: true };
  const startPart = spec.slice(0, dashIdx).trim();
  const endPart = spec.slice(dashIdx + 1).trim();

  if (startPart === '' && endPart === '') return { invalid: true };
  if (startPart === '') {
    const suffix = Number(endPart);
    if (!Number.isInteger(suffix) || suffix <= 0) return { invalid: true };
    const start = Math.max(0, fileSize - suffix);
    return { start, end: fileSize - 1 };
  }

  const start = Number(startPart);
  if (!Number.isInteger(start) || start < 0 || start >= fileSize) return { invalid: true };
  if (endPart === '') return { start, end: fileSize - 1 };
  const end = Number(endPart);
  if (!Number.isInteger(end) || end < start) return { invalid: true };
  return { start, end: Math.min(fileSize - 1, end) };
}

router.get('/stream/:id', (req, res) => {
  const row = db.prepare('SELECT * FROM videos WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Media not found' });

  const access = canViewerAccessVideo(row, req);
  if (!access.allowed) return res.status(access.status).json({ error: access.error, reason: access.reason });

  const qualities = safeParseJson(row.qualities_json, {});
  const qName = String(req.query.quality || '').trim();
  let mediaUrl = row.media_url;
  if (req.query.kind === 'audio') {
    if (!row.audio_url) return res.status(404).json({ error: 'Audio-only track unavailable for this item' });
    mediaUrl = row.audio_url;
  } else if (qName && qualities[qName]) {
    mediaUrl = qualities[qName];
  }

  if (!mediaUrl.startsWith('/uploads/')) {
    const safeExt = sanitizeExternalHttpUrl(mediaUrl);
    if (!safeExt) return res.status(400).json({ error: 'Unsafe or invalid media URL' });
    return res.redirect(safeExt);
  }

  const filePath = resolveUploadFile(mediaUrl);
  if (!filePath || !fs.existsSync(filePath)) return res.status(404).end();

  const stat = fs.statSync(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const mimeMap = {
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.mov': 'video/quicktime',
    '.mp3': 'audio/mpeg',
    '.m4a': 'audio/mp4',
    '.wav': 'audio/wav',
    '.ogg': 'audio/ogg'
  };
  const mime = mimeMap[ext] || 'application/octet-stream';
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (stat.size === 0) {
    if (req.headers.range) {
      res.writeHead(416, { 'Content-Range': 'bytes */0' });
      return res.end();
    }
    res.writeHead(200, { 'Content-Length': 0, 'Content-Type': mime });
    return res.end();
  }

  const range = req.headers.range;
  if (range) {
    const parsed = parseHttpRange(range, stat.size);
    if (parsed.invalid) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
      return res.end();
    }
    res.writeHead(206, {
      'Content-Range': `bytes ${parsed.start}-${parsed.end}/${stat.size}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': parsed.end - parsed.start + 1,
      'Content-Type': mime
    });
    return fs.createReadStream(filePath, { start: parsed.start, end: parsed.end }).pipe(res);
  }

  res.writeHead(200, { 'Content-Length': stat.size, 'Content-Type': mime, 'Accept-Ranges': 'bytes' });
  return fs.createReadStream(filePath).pipe(res);
});

router.get('/download/:id', async (req, res, next) => {
  try {
    const row = db.prepare('SELECT * FROM videos WHERE id = ?').get(req.params.id);
    if (!row) return res.status(404).json({ error: 'Video not found' });

    const access = canViewerAccessVideo(row, req);
    if (!access.allowed) return res.status(access.status).json({ error: access.error, reason: access.reason });

    const safeTitle = (row.title || row.id).replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').slice(0, 80).trim() || row.id;
    const format = req.query.format === 'mp3' ? 'mp3' : 'mp4';
    const qualities = safeParseJson(row.qualities_json, {});
    const qReq = String(req.query.quality || '');
    const selectedUrl = (format === 'mp3' && row.audio_url)
      ? row.audio_url
      : (qReq && qualities[qReq] ? qualities[qReq] : row.media_url);

    if (!String(selectedUrl).startsWith('/uploads/')) {
      const safeExt = sanitizeExternalHttpUrl(selectedUrl);
      if (!safeExt) return res.status(404).json({ error: 'Media file not available for download' });
      return res.redirect(safeExt);
    }

    const srcPath = resolveUploadFile(selectedUrl);
    if (!srcPath || !fs.existsSync(srcPath)) return res.status(404).json({ error: 'Local media file not available for download' });

    if (format === 'mp3') {
      if (path.extname(srcPath).toLowerCase() === '.mp3') return res.download(srcPath, `${safeTitle}.mp3`);
      const ver = Math.floor(fs.statSync(srcPath).mtimeMs || row.created_at || 0);
      const outMp3 = path.join(CACHE_DIR, `dl_${row.id}_${ver}.mp3`);
      await convertToMp3(srcPath, outMp3);
      return res.download(outMp3, `${safeTitle}.mp3`);
    }

    const ext = path.extname(srcPath) || '.mp4';
    return res.download(srcPath, `${safeTitle}${ext}`);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
