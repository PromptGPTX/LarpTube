const express = require('express');
const { db, safeParseJson } = require('../db');
const { formatVideo } = require('../serializers');
const { resolveViewerContext } = require('../viewer');
const { safeTimingEqual } = require('../tokens');
const { loadRankingContext, scoreFeedVideo, scoreSearchMatch } = require('../algorithm');

const router = express.Router();

function checkParentPin(req, cur) {
  if (!cur?.parent_pin) return true;
  const candidate = String(req.body?.pin ?? req.headers['x-kids-pin'] ?? '');
  return safeTimingEqual(candidate, cur.parent_pin);
}

function getControls() {
  const row = db.prepare('SELECT * FROM kids_controls WHERE id = 1').get();
  const profile = db.prepare('SELECT * FROM kids_profiles WHERE id = ?').get(row.active_profile_id)
    || db.prepare('SELECT * FROM kids_profiles LIMIT 1').get();

  let remainingSeconds = null;
  if (row.timer_minutes > 0 && row.timer_started_at > 0) {
    const elapsed = Math.floor((Date.now() - row.timer_started_at) / 1000);
    remainingSeconds = Math.max(0, row.timer_minutes * 60 - elapsed);
  }

  return {
    activeProfileId: profile?.id || 'kid_default',
    activeProfile: profile,
    searchEnabled: Boolean(row.search_enabled),
    timerMinutes: Number(row.timer_minutes || 0),
    timerStartedAt: Number(row.timer_started_at || 0),
    remainingSeconds,
    timerExpired: remainingSeconds === 0 && row.timer_minutes > 0,
    hasPin: Boolean(row.parent_pin),
    approvedVideoIds: safeParseJson(row.approved_video_ids_json, []),
    blockedVideoIds: safeParseJson(row.blocked_video_ids_json, []),
    blockedChannelIds: safeParseJson(row.blocked_channel_ids_json, [])
  };
}

const AGE_RANK = { preschool: 1, younger: 2, older: 3 };

router.get('/kids/feed', (req, res) => {
  const category = String(req.query.category || 'All');
  const q = String(req.query.q || '').trim().toLowerCase();
  const controls = getControls();
  const chMap = new Map(db.prepare('SELECT * FROM channels').all().map((c) => [c.id, c]));

  if (q && !controls.searchEnabled) {
    return res.status(403).json({ error: 'Search is disabled by Parental Controls on LarpTube Kids.' });
  }

  const viewer = resolveViewerContext(req);
  const ctx = loadRankingContext(viewer.activeChannelId || '');
  const rawRows = db.prepare(`
    SELECT * FROM videos
    WHERE visibility = 'public'
      AND COALESCE(copyright_status, 'none') != 'strike'
      AND (made_for_kids = 1 OR content_kind = 'kids' OR kids_age_group != '')
  `).all();
  rawRows.sort((a, b) => scoreFeedVideo(b, chMap.get(b.channel_id), ctx, 'recommended') - scoreFeedVideo(a, chMap.get(a.channel_id), ctx, 'recommended'));
  let videos = rawRows.map((r) => formatVideo(r, chMap.get(r.channel_id)));

  const blockedV = new Set(controls.blockedVideoIds);
  const blockedC = new Set(controls.blockedChannelIds);
  const approvedV = new Set(controls.approvedVideoIds);

  videos = videos.filter((v) => !blockedV.has(v.videoId) && !blockedC.has(v.channelId));

  const ageGroup = controls.activeProfile?.age_group || 'younger';
  if (ageGroup === 'approved_only') {
    videos = videos.filter((v) => approvedV.has(v.videoId));
  } else {
    const maxRank = AGE_RANK[ageGroup] || 2;
    videos = videos.filter((v) => (AGE_RANK[v.kidsAgeGroup] || 1) <= maxRank);
  }

  if (category !== 'All') {
    videos = videos.filter((v) => (v.kidsCategory || 'Explore').toLowerCase() === category.toLowerCase());
  }

  if (q) {
    videos = videos.filter((v) => scoreSearchMatch(q, { ...v, id: v.videoId, tags_json: JSON.stringify(v.tags || []), seo_keywords: v.seoKeywords }, chMap.get(v.channelId), ctx) > 0);
  }

  res.json({
    category,
    categories: ['All', 'Shows', 'Music', 'Learning', 'Explore'],
    controls,
    videos
  });
});

router.get('/kids/profiles', (_req, res) => {
  const profiles = db.prepare('SELECT * FROM kids_profiles ORDER BY created_at ASC').all();
  res.json({ profiles, controls: getControls() });
});

router.post('/kids/profiles', (req, res) => {
  const cur = db.prepare('SELECT * FROM kids_controls WHERE id = 1').get();
  if (!checkParentPin(req, cur)) {
    return res.status(403).json({ error: 'Incorrect parent PIN' });
  }
  const name = String(req.body.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Profile name is required' });
  const id = `kid_${Date.now().toString(36)}`;
  const ageGroup = ['preschool', 'younger', 'older', 'approved_only'].includes(req.body.ageGroup) ? req.body.ageGroup : 'younger';
  db.prepare('INSERT INTO kids_profiles (id, name, avatar_emoji, avatar_color, age_group, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
    id,
    name,
    String(req.body.avatarEmoji || '🧸'),
    String(req.body.avatarColor || '#ff7043'),
    ageGroup,
    Date.now()
  );
  if (req.body.activate !== false) {
    db.prepare('UPDATE kids_controls SET active_profile_id = ? WHERE id = 1').run(id);
  }
  res.status(201).json({ profile: db.prepare('SELECT * FROM kids_profiles WHERE id = ?').get(id), controls: getControls() });
});

router.put('/kids/profiles/:id', (req, res) => {
  const cur = db.prepare('SELECT * FROM kids_controls WHERE id = 1').get();
  if (!checkParentPin(req, cur)) {
    return res.status(403).json({ error: 'Incorrect parent PIN' });
  }
  const p = db.prepare('SELECT * FROM kids_profiles WHERE id = ?').get(req.params.id);
  if (!p) return res.status(404).json({ error: 'Profile not found' });
  const ageGroup = ['preschool', 'younger', 'older', 'approved_only'].includes(req.body.ageGroup) ? req.body.ageGroup : p.age_group;
  db.prepare('UPDATE kids_profiles SET name = ?, avatar_emoji = ?, avatar_color = ?, age_group = ? WHERE id = ?').run(
    String(req.body.name || p.name),
    String(req.body.avatarEmoji || p.avatar_emoji),
    String(req.body.avatarColor || p.avatar_color),
    ageGroup,
    req.params.id
  );
  res.json({ profile: db.prepare('SELECT * FROM kids_profiles WHERE id = ?').get(req.params.id), controls: getControls() });
});

router.delete('/kids/profiles/:id', (req, res) => {
  const cur = db.prepare('SELECT * FROM kids_controls WHERE id = 1').get();
  if (!checkParentPin(req, cur)) {
    return res.status(403).json({ error: 'Incorrect parent PIN' });
  }
  const count = db.prepare('SELECT COUNT(*) AS c FROM kids_profiles').get().c;
  if (count <= 1) return res.status(400).json({ error: 'Must keep at least one kid profile' });
  db.prepare('DELETE FROM kids_profiles WHERE id = ?').run(req.params.id);
  const first = db.prepare('SELECT id FROM kids_profiles LIMIT 1').get();
  db.prepare('UPDATE kids_controls SET active_profile_id = ? WHERE id = 1').run(first.id);
  res.json({ ok: true, controls: getControls() });
});

router.get('/kids/controls', (_req, res) => {
  res.json({ controls: getControls() });
});

router.put('/kids/controls', (req, res) => {
  const cur = db.prepare('SELECT * FROM kids_controls WHERE id = 1').get();
  if (!checkParentPin(req, cur)) {
    return res.status(403).json({ error: 'Incorrect parent PIN' });
  }

  const nextProfile = req.body.activeProfileId ?? cur.active_profile_id;
  const nextSearch = req.body.searchEnabled !== undefined ? (req.body.searchEnabled ? 1 : 0) : cur.search_enabled;
  const nextTimerMin = req.body.timerMinutes !== undefined ? Math.max(0, Number(req.body.timerMinutes) || 0) : cur.timer_minutes;
  const nextTimerStart = req.body.timerMinutes !== undefined
    ? (nextTimerMin > 0 ? Date.now() : 0)
    : cur.timer_started_at;
  const nextPin = req.body.clearPin ? '' : (req.body.newPin !== undefined ? String(req.body.newPin) : cur.parent_pin);
  const approved = req.body.approvedVideoIds !== undefined ? JSON.stringify(req.body.approvedVideoIds) : cur.approved_video_ids_json;
  const blockedV = req.body.blockedVideoIds !== undefined ? JSON.stringify(req.body.blockedVideoIds) : cur.blocked_video_ids_json;
  const blockedC = req.body.blockedChannelIds !== undefined ? JSON.stringify(req.body.blockedChannelIds) : cur.blocked_channel_ids_json;

  db.prepare(`
    UPDATE kids_controls SET
      active_profile_id = ?, search_enabled = ?, timer_minutes = ?, timer_started_at = ?,
      parent_pin = ?, approved_video_ids_json = ?, blocked_video_ids_json = ?, blocked_channel_ids_json = ?
    WHERE id = 1
  `).run(nextProfile, nextSearch, nextTimerMin, nextTimerStart, nextPin, approved, blockedV, blockedC);

  res.json({ controls: getControls() });
});

module.exports = router;
