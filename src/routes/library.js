const express = require('express');
const { db, getSettings, updateSettings } = require('../db');
const { formatVideo } = require('../serializers');

const router = express.Router();

function getChannelMap() {
  return new Map(db.prepare('SELECT * FROM channels').all().map((c) => [c.id, c]));
}

// Settings
router.get('/settings', (_req, res) => {
  res.json({ settings: getSettings() });
});

router.patch('/settings', (req, res) => {
  res.json({ settings: updateSettings(req.body || {}) });
});

// Watch History
router.get('/history', (_req, res) => {
  const chMap = getChannelMap();
  const rows = db.prepare(`
    SELECT v.*, h.progress_seconds, h.watched_at
    FROM watch_history h
    JOIN videos v ON v.id = h.video_id
    ORDER BY h.watched_at DESC LIMIT 200
  `).all();
  res.json({
    history: rows.map((r) => ({
      ...formatVideo(r, chMap.get(r.channel_id)),
      progressSeconds: r.progress_seconds,
      watchedAt: r.watched_at
    }))
  });
});

router.post('/history', (req, res) => {
  const videoId = req.body?.videoId;
  if (!videoId) return res.status(400).json({ error: 'videoId is required' });
  const exists = db.prepare('SELECT id FROM videos WHERE id = ?').get(videoId);
  if (!exists) return res.status(404).json({ error: 'Video not found' });

  db.prepare(`
    INSERT INTO watch_history (video_id, progress_seconds, watched_at)
    VALUES (?, ?, ?)
    ON CONFLICT(video_id) DO UPDATE SET watched_at = excluded.watched_at
  `).run(videoId, Number(req.body.progressSeconds || 0), Date.now());
  res.json({ ok: true });
});

router.patch('/history/:videoId/progress', (req, res) => {
  const progress = Number(req.body.progressSeconds || 0);
  const prev = db.prepare('SELECT progress_seconds FROM watch_history WHERE video_id = ?').get(req.params.videoId);
  const delta = Math.max(0, Math.min(30, progress - Number(prev?.progress_seconds || 0)));
  db.prepare('UPDATE watch_history SET progress_seconds = ? WHERE video_id = ?').run(progress, req.params.videoId);
  if (delta > 0) {
    db.prepare('UPDATE videos SET watch_seconds = watch_seconds + ? WHERE id = ?').run(delta, req.params.videoId);
  }
  res.json({ ok: true });
});

router.delete('/history/:videoId', (req, res) => {
  db.prepare('DELETE FROM watch_history WHERE video_id = ?').run(req.params.videoId);
  res.json({ ok: true });
});

router.delete('/history', (_req, res) => {
  db.prepare('DELETE FROM watch_history').run();
  res.json({ ok: true });
});

// Liked Videos & Reactions
router.get('/likes', (_req, res) => {
  const chMap = getChannelMap();
  const rows = db.prepare(`
    SELECT v.*, vr.updated_at FROM video_reactions vr
    JOIN videos v ON v.id = vr.video_id
    WHERE vr.reaction = 'like'
    ORDER BY vr.updated_at DESC
  `).all();
  res.json({
    videos: rows.map((r) => formatVideo(r, chMap.get(r.channel_id)))
  });
});

router.post('/reactions', (req, res) => {
  const { videoId, reaction } = req.body;
  if (!videoId) return res.status(400).json({ error: 'videoId is required' });

  const existing = db.prepare('SELECT reaction FROM video_reactions WHERE video_id = ?').get(videoId);
  if (!reaction || existing?.reaction === reaction) {
    db.prepare('DELETE FROM video_reactions WHERE video_id = ?').run(videoId);
    return res.json({ videoId, reaction: null });
  }

  db.prepare(`
    INSERT INTO video_reactions (video_id, reaction, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(video_id) DO UPDATE SET reaction = excluded.reaction, updated_at = excluded.updated_at
  `).run(videoId, reaction, Date.now());
  res.json({ videoId, reaction });
});

// Watch Later
router.get('/watch-later', (_req, res) => {
  const chMap = getChannelMap();
  const rows = db.prepare(`
    SELECT v.*, wl.added_at FROM watch_later wl
    JOIN videos v ON v.id = wl.video_id
    ORDER BY wl.added_at DESC
  `).all();
  res.json({
    videos: rows.map((r) => formatVideo(r, chMap.get(r.channel_id)))
  });
});

router.post('/watch-later', (req, res) => {
  const videoId = req.body?.videoId;
  if (!videoId) return res.status(400).json({ error: 'videoId is required' });
  const existing = db.prepare('SELECT video_id FROM watch_later WHERE video_id = ?').get(videoId);
  if (existing) {
    db.prepare('DELETE FROM watch_later WHERE video_id = ?').run(videoId);
    return res.json({ videoId, saved: false });
  }
  db.prepare('INSERT INTO watch_later (video_id, added_at) VALUES (?, ?)').run(videoId, Date.now());
  res.json({ videoId, saved: true });
});

router.delete('/watch-later/:videoId', (req, res) => {
  db.prepare('DELETE FROM watch_later WHERE video_id = ?').run(req.params.videoId);
  res.json({ ok: true });
});

// Playlists
router.get('/playlists', (_req, res) => {
  const chMap = getChannelMap();
  const rows = db.prepare('SELECT * FROM playlists ORDER BY created_at DESC').all();
  const playlists = rows.map((pl) => {
    const items = db.prepare(`
      SELECT v.* FROM playlist_items pi
      JOIN videos v ON v.id = pi.video_id
      WHERE pi.playlist_id = ?
      ORDER BY pi.position ASC, pi.added_at DESC
    `).all(pl.id).map((v) => formatVideo(v, chMap.get(v.channel_id)));
    return {
      id: pl.id,
      name: pl.name,
      description: pl.description,
      visibility: pl.visibility,
      isMusicPlaylist: Boolean(pl.is_music_playlist),
      createdAt: pl.created_at,
      itemCount: items.length,
      thumbnail: items[0]?.thumbnail || '',
      items
    };
  });
  res.json({ playlists });
});

router.post('/playlists', (req, res) => {
  const name = String(req.body.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Playlist name is required' });
  const settings = getSettings();
  const channelId = String(req.body.channelId || settings.active_channel_id || '');
  const info = db.prepare('INSERT INTO playlists (channel_id, name, description, visibility, is_music_playlist, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
    channelId,
    name,
    String(req.body.description || ''),
    String(req.body.visibility || 'public'),
    req.body.isMusicPlaylist ? 1 : 0,
    Date.now()
  );
  const pl = db.prepare('SELECT * FROM playlists WHERE id = ?').get(info.lastInsertRowid);
  res.status(201).json({ playlist: { ...pl, itemCount: 0, thumbnail: '', items: [] } });
});

router.post('/playlists/:id/items', (req, res) => {
  const playlistId = Number(req.params.id);
  const videoId = req.body?.videoId;
  if (!videoId) return res.status(400).json({ error: 'videoId is required' });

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

router.delete('/playlists/:id/items/:videoId', (req, res) => {
  db.prepare('DELETE FROM playlist_items WHERE playlist_id = ? AND video_id = ?').run(Number(req.params.id), req.params.videoId);
  res.json({ ok: true });
});

router.delete('/playlists/:id', (req, res) => {
  db.prepare('DELETE FROM playlists WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

// Report History
router.get('/reports', (_req, res) => {
  const rows = db.prepare('SELECT * FROM reports ORDER BY created_at DESC LIMIT 100').all();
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
  const settings = getSettings();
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
    String(settings.active_channel_id || ''),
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
  db.prepare('DELETE FROM reports WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

module.exports = router;
