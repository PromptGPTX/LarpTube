const express = require('express');
const { db, getSettings } = require('../db');
const { formatChannel, formatVideo } = require('../serializers');
const { loadRankingContext, scoreFeedVideo } = require('../algorithm');

const router = express.Router();

function getChannelMap() {
  return new Map(db.prepare('SELECT * FROM channels').all().map((c) => [c.id, c]));
}

router.get('/music/home', (req, res) => {
  const genre = String(req.query.genre || 'All');
  const chMap = getChannelMap();
  const ctx = loadRankingContext(getSettings().active_channel_id || '');

  let sql = `SELECT * FROM videos WHERE visibility = 'public' AND (content_kind = 'music' OR LOWER(category) = 'music')`;
  const params = [];
  if (genre && genre !== 'All') {
    sql += ` AND LOWER(music_genre) = LOWER(?)`;
    params.push(genre);
  }
  sql += ` LIMIT 120`;

  const rows = db.prepare(sql).all(...params);
  rows.sort((a, b) => scoreFeedVideo(b, chMap.get(b.channel_id), ctx, 'recommended') - scoreFeedVideo(a, chMap.get(a.channel_id), ctx, 'recommended'));
  const tracks = rows.slice(0, 80).map((r) => formatVideo(r, chMap.get(r.channel_id)));
  const artists = db.prepare(`
    SELECT DISTINCT c.* FROM channels c
    JOIN videos v ON v.channel_id = c.id
    WHERE v.visibility = 'public' AND (v.content_kind = 'music' OR LOWER(v.category) = 'music')
    ORDER BY c.subscribers_count DESC LIMIT 20
  `).all().map(formatChannel);

  const playlists = db.prepare(`SELECT * FROM playlists WHERE is_music_playlist = 1 ORDER BY created_at DESC`).all().map((pl) => {
    const items = db.prepare(`
      SELECT v.* FROM playlist_items pi JOIN videos v ON v.id = pi.video_id
      WHERE pi.playlist_id = ? ORDER BY pi.position ASC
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

  const genres = ['All', 'Pop', 'Lo-Fi', 'Hip-Hop', 'Electronic', 'Rock', 'Chill', 'Workout', 'Focus'];
  res.json({ genre, genres, tracks, artists, playlists });
});

router.get('/music/library', (_req, res) => {
  const chMap = getChannelMap();
  const likedSongs = db.prepare(`
    SELECT v.* FROM video_reactions vr JOIN videos v ON v.id = vr.video_id
    WHERE vr.reaction = 'like' AND (v.content_kind = 'music' OR LOWER(v.category) = 'music')
    ORDER BY vr.updated_at DESC
  `).all().map((v) => formatVideo(v, chMap.get(v.channel_id)));

  const playlists = db.prepare(`SELECT * FROM playlists ORDER BY created_at DESC`).all().map((pl) => {
    const items = db.prepare(`
      SELECT v.* FROM playlist_items pi JOIN videos v ON v.id = pi.video_id
      WHERE pi.playlist_id = ? ORDER BY pi.position ASC
    `).all(pl.id).map((v) => formatVideo(v, chMap.get(v.channel_id)));
    return { ...pl, itemCount: items.length, thumbnail: items[0]?.thumbnail || '', items };
  });

  res.json({ likedSongs, playlists });
});

module.exports = router;
