const express = require('express');
const { db } = require('../db');
const { formatChannel, formatVideo } = require('../serializers');
const { resolveViewerContext } = require('../viewer');
const { loadRankingContext, scoreFeedVideo } = require('../algorithm');

const router = express.Router();

function getChannelMap() {
  return new Map(db.prepare('SELECT * FROM channels').all().map((c) => [c.id, c]));
}

const MUSIC_TAXONOMY = [
  'All', 'Energize', 'Feel good', 'Relax', 'Workout', 'Party', 'Commute', 'Romance', 'Sad',
  'Focus', 'Sleep', 'Lo-Fi', 'Pop', 'Hip-Hop', 'Electronic', 'Rock', 'Chill'
];

router.get('/music/home', (req, res) => {
  const genre = String(req.query.genre || 'All');
  const q = String(req.query.q || '').trim().toLowerCase();
  const chMap = getChannelMap();
  const viewer = resolveViewerContext(req);
  const ctx = loadRankingContext(viewer.activeChannelId || '');

  let sql = `
    SELECT * FROM videos
    WHERE visibility = 'public'
      AND COALESCE(copyright_status, 'none') != 'strike'
      AND (content_kind = 'music' OR LOWER(category) = 'music')
  `;
  const params = [];
  if (genre && genre !== 'All') {
    sql += ` AND (LOWER(music_genre) = LOWER(?) OR LOWER(tags_json) LIKE LOWER(?))`;
    params.push(genre, `%${genre}%`);
  }

  let rows = db.prepare(sql).all(...params);
  if (q) {
    rows = rows.filter((r) =>
      String(r.title || '').toLowerCase().includes(q)
      || String(r.music_artist || '').toLowerCase().includes(q)
      || String(r.music_album || '').toLowerCase().includes(q)
      || String(r.music_genre || '').toLowerCase().includes(q)
    );
  }
  rows.sort((a, b) => scoreFeedVideo(b, chMap.get(b.channel_id), ctx, 'recommended') - scoreFeedVideo(a, chMap.get(a.channel_id), ctx, 'recommended'));
  const tracks = rows.slice(0, 100).map((r) => formatVideo(r, chMap.get(r.channel_id)));
  const artists = db.prepare(`
    SELECT DISTINCT c.* FROM channels c
    JOIN videos v ON v.channel_id = c.id
    WHERE v.visibility = 'public' AND COALESCE(v.copyright_status, 'none') != 'strike' AND (v.content_kind = 'music' OR LOWER(v.category) = 'music')
    ORDER BY c.subscribers_count DESC LIMIT 20
  `).all().map(formatChannel);

  const playlists = db.prepare(`
    SELECT * FROM playlists
    WHERE is_music_playlist = 1 AND (visibility = 'public' OR viewer_id = ?)
    ORDER BY created_at DESC
  `).all(viewer.viewerIdForActions).map((pl) => {
    const items = db.prepare(`
      SELECT v.* FROM playlist_items pi JOIN videos v ON v.id = pi.video_id
      WHERE pi.playlist_id = ? AND v.visibility != 'private' AND COALESCE(v.copyright_status, 'none') != 'strike'
      ORDER BY pi.position ASC
    `).all(pl.id).map((v) => formatVideo(v, chMap.get(v.channel_id)));
    return {
      id: pl.id,
      name: pl.name,
      description: pl.description,
      itemCount: items.length,
      thumbnail: items[0]?.thumbnail || '',
      items
    };
  });

  res.json({ genre, genres: MUSIC_TAXONOMY, tracks, artists, playlists });
});

router.get('/music/library', (req, res) => {
  const chMap = getChannelMap();
  const viewer = resolveViewerContext(req);
  const likedSongs = db.prepare(`
    SELECT v.* FROM video_reactions vr JOIN videos v ON v.id = vr.video_id
    WHERE vr.viewer_id = ? AND vr.reaction = 'like'
      AND COALESCE(v.copyright_status, 'none') != 'strike'
      AND (v.content_kind = 'music' OR LOWER(v.category) = 'music')
    ORDER BY vr.updated_at DESC
  `).all(viewer.viewerIdForActions).map((v) => formatVideo(v, chMap.get(v.channel_id)));

  const playlists = db.prepare(`
    SELECT * FROM playlists
    WHERE is_music_playlist = 1 AND (visibility = 'public' OR viewer_id = ?)
    ORDER BY created_at DESC
  `).all(viewer.viewerIdForActions).map((pl) => {
    const items = db.prepare(`
      SELECT v.* FROM playlist_items pi JOIN videos v ON v.id = pi.video_id
      WHERE pi.playlist_id = ? AND v.visibility != 'private' AND COALESCE(v.copyright_status, 'none') != 'strike'
      ORDER BY pi.position ASC
    `).all(pl.id).map((v) => formatVideo(v, chMap.get(v.channel_id)));
    return { ...pl, itemCount: items.length, thumbnail: items[0]?.thumbnail || '', items };
  });

  res.json({ likedSongs, playlists });
});

module.exports = router;
