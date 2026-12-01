const express = require('express');
const { db, updateViewerSettings } = require('../db');
const { formatVideo } = require('../serializers');
const { resolveViewerContext, canViewerOwnChannel } = require('../viewer');

const router = express.Router();

function getChannelMap() {
  return new Map(db.prepare('SELECT * FROM channels').all().map((c) => [c.id, c]));
}

// Per-viewer Settings (active_channel_id, theme, restricted_mode, playback prefs isolated per session/visitor)
router.get('/settings', (req, res) => {
  const viewer = resolveViewerContext(req);
  res.json({ settings: viewer.settings });
});

router.patch('/settings', (req, res) => {
  const viewer = resolveViewerContext(req);
  const partial = { ...(req.body || {}) };
  if ('active_channel_id' in partial && partial.active_channel_id) {
    const ch = db.prepare('SELECT * FROM channels WHERE id = ?').get(String(partial.active_channel_id));
    if (!ch) return res.status(404).json({ error: 'Channel not found' });
    if (!canViewerOwnChannel(viewer, ch)) {
      return res.status(403).json({
        error: ch.is_official
          ? 'Official channel can only be selected after multi-step verification.'
          : 'You cannot select a channel owned by another account.'
      });
    }
  }
  const updated = updateViewerSettings(viewer.viewerId, partial);
  res.json({ settings: updated });
});

// Watch History (per viewer)
router.get('/history', (req, res) => {
  const viewer = resolveViewerContext(req);
  const chMap = getChannelMap();
  const rows = db.prepare(`
    SELECT v.*, h.progress_seconds, h.watched_at
    FROM watch_history h
    JOIN videos v ON v.id = h.video_id
    WHERE h.viewer_id = ? AND v.visibility != 'private' AND COALESCE(v.copyright_status, 'none') != 'strike'
    ORDER BY h.watched_at DESC LIMIT 200
  `).all(viewer.viewerIdForActions);
  res.json({
    history: rows.map((r) => ({
      ...formatVideo(r, chMap.get(r.channel_id)),
      progressSeconds: r.progress_seconds,
      watchedAt: r.watched_at
    }))
  });
});

router.post('/history', (req, res) => {
  const viewer = resolveViewerContext(req);
  const videoId = req.body?.videoId;
  if (!videoId) return res.status(400).json({ error: 'videoId is required' });
  const exists = db.prepare('SELECT id FROM videos WHERE id = ?').get(videoId);
  if (!exists) return res.status(404).json({ error: 'Video not found' });

  db.prepare(`
    INSERT INTO watch_history (viewer_id, video_id, progress_seconds, watched_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(viewer_id, video_id) DO UPDATE SET
      progress_seconds = CASE WHEN excluded.progress_seconds > 0 THEN excluded.progress_seconds ELSE watch_history.progress_seconds END,
      watched_at = excluded.watched_at
  `).run(viewer.viewerIdForActions, videoId, Math.max(0, Number(req.body.progressSeconds || 0)), Date.now());
  res.json({ ok: true });
});

router.patch('/history/:videoId/progress', (req, res) => {
  const viewer = resolveViewerContext(req);
  const v = db.prepare('SELECT id, channel_id, duration_seconds FROM videos WHERE id = ?').get(req.params.videoId);
  if (!v) return res.status(404).json({ error: 'Video not found' });
  const progress = Math.max(0, Number(req.body?.progressSeconds || 0));
  const capped = v.duration_seconds > 0 ? Math.min(v.duration_seconds, progress) : progress;

  const prev = db.prepare('SELECT progress_seconds FROM watch_history WHERE viewer_id = ? AND video_id = ?')
    .get(viewer.viewerIdForActions, req.params.videoId);
  db.prepare(`
    INSERT INTO watch_history (viewer_id, video_id, progress_seconds, watched_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(viewer_id, video_id) DO UPDATE SET progress_seconds = excluded.progress_seconds, watched_at = excluded.watched_at
  `).run(viewer.viewerIdForActions, req.params.videoId, capped, Date.now());

  const delta = Math.max(0, Math.min(30, capped - Number(prev?.progress_seconds || 0)));
  if (delta > 0 && viewer.activeChannelId !== v.channel_id) {
    db.prepare('UPDATE videos SET watch_seconds = watch_seconds + ? WHERE id = ?').run(delta, req.params.videoId);
  }
  res.json({ ok: true, progressSeconds: capped });
});

router.delete('/history/:videoId', (req, res) => {
  const viewer = resolveViewerContext(req);
  db.prepare('DELETE FROM watch_history WHERE viewer_id = ? AND video_id = ?').run(viewer.viewerIdForActions, req.params.videoId);
  res.json({ ok: true });
});

router.delete('/history', (req, res) => {
  const viewer = resolveViewerContext(req);
  db.prepare('DELETE FROM watch_history WHERE viewer_id = ?').run(viewer.viewerIdForActions);
  res.json({ ok: true });
});

// Liked Videos & Reactions (per viewer)
router.get('/likes', (req, res) => {
  const viewer = resolveViewerContext(req);
  const chMap = getChannelMap();
  const rows = db.prepare(`
    SELECT v.*, vr.updated_at FROM video_reactions vr
    JOIN videos v ON v.id = vr.video_id
    WHERE vr.viewer_id = ? AND vr.reaction = 'like' AND v.visibility != 'private' AND COALESCE(v.copyright_status, 'none') != 'strike'
    ORDER BY vr.updated_at DESC
  `).all(viewer.viewerIdForActions);
  res.json({
    videos: rows.map((r) => formatVideo(r, chMap.get(r.channel_id)))
  });
});

router.post('/reactions', (req, res) => {
  const viewer = resolveViewerContext(req);
  const { videoId, reaction } = req.body || {};
  if (!videoId) return res.status(400).json({ error: 'videoId is required' });
  const vid = db.prepare('SELECT id FROM videos WHERE id = ?').get(videoId);
  if (!vid) return res.status(404).json({ error: 'Video not found' });
  if (reaction !== undefined && reaction !== null && reaction !== '' && !['like', 'dislike'].includes(reaction)) {
    return res.status(400).json({ error: 'Invalid reaction type (must be like or dislike)' });
  }

  const existing = db.prepare('SELECT reaction FROM video_reactions WHERE viewer_id = ? AND video_id = ?')
    .get(viewer.viewerIdForActions, videoId);
  if (!reaction || existing?.reaction === reaction) {
    db.prepare('DELETE FROM video_reactions WHERE viewer_id = ? AND video_id = ?').run(viewer.viewerIdForActions, videoId);
    return res.json({ videoId, reaction: null });
  }

  db.prepare(`
    INSERT INTO video_reactions (viewer_id, video_id, reaction, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(viewer_id, video_id) DO UPDATE SET reaction = excluded.reaction, updated_at = excluded.updated_at
  `).run(viewer.viewerIdForActions, videoId, reaction, Date.now());
  res.json({ videoId, reaction });
});

// Watch Later (per viewer)
router.get('/watch-later', (req, res) => {
  const viewer = resolveViewerContext(req);
  const chMap = getChannelMap();
  const rows = db.prepare(`
    SELECT v.*, wl.added_at FROM watch_later wl
    JOIN videos v ON v.id = wl.video_id
    WHERE wl.viewer_id = ? AND v.visibility != 'private' AND COALESCE(v.copyright_status, 'none') != 'strike'
    ORDER BY wl.added_at DESC
  `).all(viewer.viewerIdForActions);
  res.json({
    videos: rows.map((r) => formatVideo(r, chMap.get(r.channel_id)))
  });
});

router.post('/watch-later', (req, res) => {
  const viewer = resolveViewerContext(req);
  const videoId = req.body?.videoId;
  if (!videoId) return res.status(400).json({ error: 'videoId is required' });
  const vid = db.prepare('SELECT id FROM videos WHERE id = ?').get(videoId);
  if (!vid) return res.status(404).json({ error: 'Video not found' });

  const existing = db.prepare('SELECT video_id FROM watch_later WHERE viewer_id = ? AND video_id = ?')
    .get(viewer.viewerIdForActions, videoId);
  if (existing) {
    db.prepare('DELETE FROM watch_later WHERE viewer_id = ? AND video_id = ?').run(viewer.viewerIdForActions, videoId);
    return res.json({ videoId, saved: false });
  }
  db.prepare('INSERT INTO watch_later (viewer_id, video_id, added_at) VALUES (?, ?, ?)').run(viewer.viewerIdForActions, videoId, Date.now());
  res.json({ videoId, saved: true });
});

router.delete('/watch-later/:videoId', (req, res) => {
  const viewer = resolveViewerContext(req);
  db.prepare('DELETE FROM watch_later WHERE viewer_id = ? AND video_id = ?').run(viewer.viewerIdForActions, req.params.videoId);
  res.json({ ok: true });
});

// Playlists
router.get('/playlists', (req, res) => {
  const viewer = resolveViewerContext(req);
  const chMap = getChannelMap();
  const rows = db.prepare(`
    SELECT * FROM playlists
    WHERE visibility = 'public' OR viewer_id = ? OR (channel_id != '' AND channel_id = ?)
    ORDER BY created_at DESC
  `).all(viewer.viewerIdForActions, viewer.activeChannelId || '');
  const playlists = rows.map((pl) => {
    const items = db.prepare(`
      SELECT v.* FROM playlist_items pi
      JOIN videos v ON v.id = pi.video_id
      WHERE pi.playlist_id = ? AND v.visibility != 'private' AND COALESCE(v.copyright_status, 'none') != 'strike'
      ORDER BY pi.position ASC, pi.added_at DESC
    `).all(pl.id).map((v) => formatVideo(v, chMap.get(v.channel_id)));
    return {
      id: pl.id,
      name: pl.name,
      description: pl.description,
      visibility: pl.visibility,
      isMusicPlaylist: Boolean(pl.is_music_playlist),
      isOwner: pl.viewer_id === viewer.viewerIdForActions || (pl.channel_id && pl.channel_id === viewer.activeChannelId),
      createdAt: pl.created_at,
      itemCount: items.length,
      thumbnail: items[0]?.thumbnail || '',
      items
    };
  });
  res.json({ playlists });
});

router.post('/playlists', (req, res) => {
  const viewer = resolveViewerContext(req);
  const name = String(req.body?.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Playlist name is required' });
  const channelId = String(req.body?.channelId || viewer.activeChannelId || '');
  const info = db.prepare('INSERT INTO playlists (channel_id, viewer_id, name, description, visibility, is_music_playlist, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    channelId,
    viewer.viewerIdForActions,
    name,
    String(req.body?.description || ''),
    ['public', 'unlisted', 'private'].includes(req.body?.visibility) ? req.body.visibility : 'public',
    req.body?.isMusicPlaylist ? 1 : 0,
    Date.now()
  );
  const pl = db.prepare('SELECT * FROM playlists WHERE id = ?').get(info.lastInsertRowid);
  res.status(201).json({ playlist: { ...pl, itemCount: 0, thumbnail: '', items: [], isOwner: true } });
});

router.post('/playlists/:id/items', (req, res) => {
  const viewer = resolveViewerContext(req);
  const playlistId = Number(req.params.id);
  const pl = db.prepare('SELECT * FROM playlists WHERE id = ?').get(playlistId);
  if (!pl) return res.status(404).json({ error: 'Playlist not found' });
  if (pl.viewer_id && pl.viewer_id !== 'DEFAULT_VIEWER' && pl.viewer_id !== viewer.viewerIdForActions && pl.channel_id !== viewer.activeChannelId) {
    return res.status(403).json({ error: 'Only the playlist owner can edit items.' });
  }
  const videoId = req.body?.videoId;
  if (!videoId) return res.status(400).json({ error: 'videoId is required' });
  const vid = db.prepare('SELECT id FROM videos WHERE id = ?').get(videoId);
  if (!vid) return res.status(404).json({ error: 'Video not found' });

  const existing = db.prepare('SELECT 1 FROM playlist_items WHERE playlist_id = ? AND video_id = ?').get(playlistId, videoId);
  if (existing) {
    db.prepare('DELETE FROM playlist_items WHERE playlist_id = ? AND video_id = ?').run(playlistId, videoId);
    return res.json({ playlistId, videoId, added: false });
  }
  const maxPos = db.prepare('SELECT COALESCE(MAX(position), 0) + 1 AS nextPos FROM playlist_items WHERE playlist_id = ?').get(playlistId);
  db.prepare('INSERT INTO playlist_items (playlist_id, video_id, position, added_at) VALUES (?, ?, ?, ?)').run(
    playlistId,
    videoId,
    maxPos?.nextPos || 0,
    Date.now()
  );
  res.json({ playlistId, videoId, added: true });
});

router.patch('/playlists/:id/reorder', (req, res) => {
  const viewer = resolveViewerContext(req);
  const playlistId = Number(req.params.id);
  const pl = db.prepare('SELECT * FROM playlists WHERE id = ?').get(playlistId);
  if (!pl) return res.status(404).json({ error: 'Playlist not found' });
  if (pl.viewer_id && pl.viewer_id !== 'DEFAULT_VIEWER' && pl.viewer_id !== viewer.viewerIdForActions && pl.channel_id !== viewer.activeChannelId) {
    return res.status(403).json({ error: 'Only the playlist owner can reorder items.' });
  }
  const orderedIds = Array.isArray(req.body?.videoIds) ? req.body.videoIds : [];
  const stmt = db.prepare('UPDATE playlist_items SET position = ? WHERE playlist_id = ? AND video_id = ?');
  orderedIds.forEach((vid, idx) => stmt.run(idx, playlistId, String(vid)));
  res.json({ ok: true });
});

router.delete('/playlists/:id/items/:videoId', (req, res) => {
  const viewer = resolveViewerContext(req);
  const pl = db.prepare('SELECT * FROM playlists WHERE id = ?').get(Number(req.params.id));
  if (!pl) return res.status(404).json({ error: 'Playlist not found' });
  if (pl.viewer_id && pl.viewer_id !== 'DEFAULT_VIEWER' && pl.viewer_id !== viewer.viewerIdForActions && pl.channel_id !== viewer.activeChannelId) {
    return res.status(403).json({ error: 'Only the playlist owner can remove items.' });
  }
  db.prepare('DELETE FROM playlist_items WHERE playlist_id = ? AND video_id = ?').run(Number(req.params.id), req.params.videoId);
  res.json({ ok: true });
});

router.delete('/playlists/:id', (req, res) => {
  const viewer = resolveViewerContext(req);
  const pl = db.prepare('SELECT * FROM playlists WHERE id = ?').get(Number(req.params.id));
  if (!pl) return res.status(404).json({ error: 'Playlist not found' });
  if (pl.viewer_id && pl.viewer_id !== 'DEFAULT_VIEWER' && pl.viewer_id !== viewer.viewerIdForActions && pl.channel_id !== viewer.activeChannelId) {
    return res.status(403).json({ error: 'Only the playlist owner can delete this playlist.' });
  }
  db.prepare('DELETE FROM playlists WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

// Report History (scoped per reporter)
router.get('/reports', (req, res) => {
  const viewer = resolveViewerContext(req);
  const rows = db.prepare('SELECT * FROM reports WHERE reporter_channel_id = ? OR reporter_channel_id = ? ORDER BY created_at DESC LIMIT 100')
    .all(viewer.viewerIdForActions, viewer.activeChannelId || '');
  res.json({
    reports: rows.map((r) => ({
      id: r.id,
      reporterChannelId: r.reporter_channel_id,
      targetType: r.target_type,
      targetId: r.target_id,
      targetTitle: r.target_title,
      reason: r.reason,
      details: r.details,
      status: r.status,
      createdAt: r.created_at,
      reportedText: new Date(r.created_at).toLocaleString()
    }))
  });
});

router.post('/reports', (req, res) => {
  const viewer = resolveViewerContext(req);
  const targetType = ['video', 'short', 'channel', 'comment', 'post'].includes(req.body?.targetType) ? req.body.targetType : 'video';
  const targetId = String(req.body?.targetId || '').trim();
  const reason = String(req.body?.reason || '').trim();
  if (!targetId || !reason) return res.status(400).json({ error: 'targetId and reason are required' });

  const id = `rep_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  db.prepare(`
    INSERT INTO reports (id, reporter_channel_id, target_type, target_id, target_title, reason, details, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'Submitted - Under review', ?)
  `).run(
    id,
    String(viewer.activeChannelId || viewer.viewerIdForActions || ''),
    targetType,
    targetId,
    String(req.body?.targetTitle || targetId),
    reason,
    String(req.body?.details || ''),
    Date.now()
  );
  const created = db.prepare('SELECT * FROM reports WHERE id = ?').get(id);
  res.status(201).json({
    report: {
      id: created.id,
      targetType: created.target_type,
      targetId: created.target_id,
      targetTitle: created.target_title,
      reason: created.reason,
      details: created.details,
      status: created.status,
      createdAt: created.created_at,
      reportedText: new Date(created.created_at).toLocaleString()
    }
  });
});

router.delete('/reports/:id', (req, res) => {
  const viewer = resolveViewerContext(req);
  const existing = db.prepare('SELECT * FROM reports WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Report not found' });
  if (existing.reporter_channel_id && existing.reporter_channel_id !== viewer.viewerIdForActions && existing.reporter_channel_id !== viewer.activeChannelId) {
    return res.status(403).json({ error: 'Permission denied' });
  }
  db.prepare('DELETE FROM reports WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

module.exports = router;
