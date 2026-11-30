const { db, safeParseJson } = require('./db');

/**
 * Extracts timestamped chapter markers from a video description (e.g. "0:00 Intro").
 */
function extractChapters(description = '') {
  const lines = String(description).split(/\r?\n/);
  const chapters = [];
  for (const line of lines) {
    const m = line.match(/^\s*(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\s+(.+?)\s*$/);
    if (!m) continue;
    const sec = Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
    chapters.push({
      timeText: m[1] ? `${m[1]}:${m[2].padStart(2, '0')}:${m[3]}` : `${m[2]}:${m[3]}`,
      startOffset: sec,
      name: m[4].replace(/^[-–—:\s]+/, '').slice(0, 120)
    });
  }
  return chapters.sort((a, b) => a.startOffset - b.startOffset);
}

function normalizeTokens(text = '') {
  return String(text)
    .toLowerCase()
    .replace(/[#@]+/g, ' ')
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2);
}

/**
 * Evaluates a video's discoverability / SEO completeness (0-100) cleanly for
 * both search ranking bonuses and the LarpTube Studio SEO analyzer.
 */
function analyzeVideoSeo(videoLike, channelLike = null) {
  const title = String(videoLike?.title || '').trim();
  const description = String(videoLike?.description || '').trim();
  const tags = Array.isArray(videoLike?.tags)
    ? videoLike.tags
    : safeParseJson(videoLike?.tags_json || '[]', []);
  const seoKeywords = String(videoLike?.seoKeywords ?? videoLike?.seo_keywords ?? '').trim();
  const subtitles = Array.isArray(videoLike?.subtitles)
    ? videoLike.subtitles
    : safeParseJson(videoLike?.subtitles_json || '[]', []);
  const thumb = String(videoLike?.thumbnail ?? videoLike?.thumbnail_url ?? '').trim();
  const chapters = extractChapters(description);

  const checks = [
    {
      id: 'title_length',
      label: 'Optimal SEO Title (25–75 characters)',
      passed: title.length >= 25 && title.length <= 75,
      partial: title.length >= 10,
      points: title.length >= 25 && title.length <= 75 ? 25 : (title.length >= 10 ? 15 : 0),
      maxPoints: 25
    },
    {
      id: 'description_depth',
      label: 'Detailed description (50+ characters)',
      passed: description.length >= 50,
      partial: description.length >= 15,
      points: description.length >= 120 ? 20 : (description.length >= 50 ? 16 : (description.length >= 15 ? 8 : 0)),
      maxPoints: 20
    },
    {
      id: 'tags_keywords',
      label: 'Tags & SEO keywords (3+ tags or keywords)',
      passed: tags.length + (seoKeywords ? seoKeywords.split(',').filter(Boolean).length : 0) >= 3,
      partial: tags.length > 0 || Boolean(seoKeywords),
      points: Math.min(20, (tags.length + (seoKeywords ? seoKeywords.split(',').filter((k) => k.trim()).length : 0)) * 5),
      maxPoints: 20
    },
    {
      id: 'thumbnail',
      label: 'Thumbnail ready for high CTR',
      passed: Boolean(thumb),
      partial: false,
      points: thumb ? 15 : 0,
      maxPoints: 15
    },
    {
      id: 'chapters',
      label: 'Timestamps / Chapters in description (e.g. 0:00 Intro)',
      passed: chapters.length >= 2,
      partial: chapters.length === 1,
      points: chapters.length >= 2 ? 10 : (chapters.length === 1 ? 5 : 0),
      maxPoints: 10
    },
    {
      id: 'subtitles',
      label: 'Subtitles / Closed Captions (.vtt/.srt)',
      passed: subtitles.length > 0,
      partial: false,
      points: subtitles.length > 0 ? 10 : 0,
      maxPoints: 10
    }
  ];

  const score = Math.min(100, checks.reduce((sum, c) => sum + c.points, 0));
  const grade = score >= 80 ? 'A' : score >= 60 ? 'B' : score >= 40 ? 'C' : 'D';
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 70) || 'video';

  const combinedKeywords = [...new Set([
    ...tags.map((t) => String(t).trim()).filter(Boolean),
    ...seoKeywords.split(',').map((k) => k.trim()).filter(Boolean),
    ...(channelLike?.studioSettings?.channel?.keywords || '').split(',').map((k) => k.trim()).filter(Boolean)
  ])];

  return {
    score,
    grade,
    slug,
    chapters,
    keywords: combinedKeywords,
    checks
  };
}

/**
 * Loads aggregated engagement signals + active viewer context once per request so
 * ranking across feed, search, related videos, Music, and Kids stays O(N) fast.
 */
function loadRankingContext(viewerId = '') {
  const reactions = new Map();
  for (const r of db.prepare('SELECT video_id, reaction, COUNT(*) AS c FROM video_reactions GROUP BY video_id, reaction').all()) {
    const cur = reactions.get(r.video_id) || { likes: 0, dislikes: 0 };
    if (r.reaction === 'like') cur.likes = Number(r.c || 0);
    else cur.dislikes = Number(r.c || 0);
    reactions.set(r.video_id, cur);
  }

  const commentCounts = new Map();
  for (const r of db.prepare("SELECT target_id, COUNT(*) AS c FROM comments WHERE target_type != 'post' GROUP BY target_id").all()) {
    commentCounts.set(r.target_id, Number(r.c || 0));
  }

  const saveCounts = new Map();
  for (const r of db.prepare('SELECT video_id, COUNT(*) AS c FROM watch_later GROUP BY video_id').all()) {
    saveCounts.set(r.video_id, Number(r.c || 0));
  }
  for (const r of db.prepare('SELECT video_id, COUNT(*) AS c FROM playlist_items GROUP BY video_id').all()) {
    saveCounts.set(r.video_id, (saveCounts.get(r.video_id) || 0) + Number(r.c || 0));
  }

  const subscribedIds = new Set();
  if (viewerId) {
    for (const r of db.prepare('SELECT channel_id FROM subscriptions WHERE subscriber_channel_id = ?').all(viewerId)) {
      subscribedIds.add(r.channel_id);
    }
  }

  const categoryAffinity = new Map();
  const watchedVideos = new Set();
  for (const r of db.prepare(`
    SELECT h.video_id, h.progress_seconds, v.category, v.duration_seconds
    FROM watch_history h JOIN videos v ON v.id = h.video_id
    ORDER BY h.watched_at DESC LIMIT 80
  `).all()) {
    categoryAffinity.set(r.category || '', (categoryAffinity.get(r.category || '') || 0) + 1);
    if (r.duration_seconds > 0 && r.progress_seconds >= r.duration_seconds * 0.5) {
      watchedVideos.add(r.video_id);
    }
  }

  return { reactions, commentCounts, saveCounts, subscribedIds, categoryAffinity, watchedVideos, now: Date.now() };
}

function getEngagementScore(vRow, chRow, ctx) {
  const react = ctx.reactions.get(vRow.id) || { likes: 0, dislikes: 0 };
  const comments = ctx.commentCounts.get(vRow.id) || 0;
  const saves = ctx.saveCounts.get(vRow.id) || 0;
  const views = Number(vRow.views || 0);
  const watchSec = Number(vRow.watch_seconds || 0);
  const dur = Number(vRow.duration_seconds || 0);

  const likeRatio = (react.likes + 1) / (react.likes + react.dislikes + 2);
  const avgRetention = views > 0 && dur > 0 ? Math.min(1.5, watchSec / (views * dur)) : 0.35;
  const interactionVolume = Math.log10(1 + views * 1.2 + react.likes * 3 + comments * 4 + saves * 5);
  const channelPower = Math.log10(1 + Number(chRow?.subscribers_count || 0)) * 0.4;
  return interactionVolume * (0.65 + 0.35 * likeRatio) + avgRetention * 2.2 + channelPower;
}

function scoreFeedVideo(vRow, chRow, ctx, sortMode = 'recommended') {
  const ageHours = Math.max(0, (ctx.now - Number(vRow.created_at || ctx.now)) / 3600000);
  if (sortMode === 'latest') return Number(vRow.created_at || 0);

  const eng = getEngagementScore(vRow, chRow, ctx);
  const views = Number(vRow.views || 0);
  const react = ctx.reactions.get(vRow.id) || { likes: 0, dislikes: 0 };
  const comments = ctx.commentCounts.get(vRow.id) || 0;
  const saves = ctx.saveCounts.get(vRow.id) || 0;

  if (sortMode === 'top') {
    return views * 2 + react.likes * 6 + comments * 5 + saves * 4 + Number(vRow.watch_seconds || 0) * 0.05;
  }

  if (sortMode === 'trending') {
    const rawMomentum = 2 + views + react.likes * 4 + comments * 5 + saves * 4;
    return rawMomentum / Math.pow(ageHours + 2, 1.35);
  }

  // 'recommended' / For You ranking
  const freshness = 5.5 / Math.pow(ageHours + 2, 1.12);
  const seoBoost = (analyzeVideoSeo(vRow).score / 100) * 1.4;
  const subBoost = ctx.subscribedIds.has(vRow.channel_id) ? 3.2 : 0;
  const catCount = ctx.categoryAffinity.get(vRow.category || '') || 0;
  const affinityBoost = Math.min(2.5, catCount * 0.45);
  const alreadyCompletedPenalty = ctx.watchedVideos.has(vRow.id) ? -1.4 : 0;
  const promotedBoost = vRow.promoted ? 4.2 : 0;

  return eng + freshness + seoBoost + subBoost + affinityBoost + alreadyCompletedPenalty + promotedBoost;
}

function scoreSearchMatch(query, vRow, chRow, ctx) {
  const qLower = String(query || '').trim().toLowerCase();
  const tokens = normalizeTokens(qLower);
  if (!qLower && tokens.length === 0) return 0;

  const title = String(vRow.title || '').toLowerCase();
  const desc = String(vRow.description || '').toLowerCase();
  const tags = safeParseJson(vRow.tags_json || '[]', []).map((t) => String(t).toLowerCase());
  const seoKw = String(vRow.seo_keywords || '').toLowerCase();
  const cat = String(vRow.category || '').toLowerCase();
  const artist = String(vRow.music_artist || '').toLowerCase();
  const genre = String(vRow.music_genre || '').toLowerCase();
  const chName = String(chRow?.name || '').toLowerCase();
  const chHandle = String(chRow?.handle || '').toLowerCase();

  let relevance = 0;
  if (title === qLower) relevance += 160;
  else if (title.startsWith(qLower)) relevance += 95;
  else if (title.includes(qLower)) relevance += 70;

  if (tags.some((t) => t === qLower)) relevance += 55;
  if (chName.includes(qLower) || chHandle.includes(qLower)) relevance += 42;
  if (seoKw.includes(qLower)) relevance += 35;
  if (desc.includes(qLower)) relevance += 18;

  for (const tok of tokens) {
    if (title.includes(tok)) relevance += 28;
    if (tags.some((t) => t.includes(tok))) relevance += 22;
    if (seoKw.includes(tok)) relevance += 18;
    if (chName.includes(tok) || chHandle.includes(tok)) relevance += 15;
    if (cat.includes(tok) || artist.includes(tok) || genre.includes(tok)) relevance += 14;
    if (desc.includes(tok)) relevance += 6;
  }

  if (relevance <= 0) return 0;
  const qualityMult = 1 + Math.min(0.8, getEngagementScore(vRow, chRow, ctx) * 0.08);
  const seoBonus = (analyzeVideoSeo(vRow).score / 100) * 12;
  return relevance * qualityMult + seoBonus;
}

function scoreRelatedVideo(seedRow, candRow, chRow, ctx) {
  let score = getEngagementScore(candRow, chRow, ctx);
  if (candRow.category === seedRow.category) score += 22;
  if (candRow.channel_id === seedRow.channel_id) score += 14;
  if (candRow.content_kind === seedRow.content_kind) score += 8;

  const seedTags = new Set(safeParseJson(seedRow.tags_json || '[]', []).map((t) => String(t).toLowerCase()));
  const candTags = safeParseJson(candRow.tags_json || '[]', []).map((t) => String(t).toLowerCase());
  for (const t of candTags) {
    if (seedTags.has(t)) score += 16;
  }

  const seedTokens = new Set(normalizeTokens(`${seedRow.title} ${seedRow.seo_keywords || ''}`));
  for (const tok of normalizeTokens(`${candRow.title} ${candRow.seo_keywords || ''}`)) {
    if (seedTokens.has(tok)) score += 11;
  }

  if (ctx.watchedVideos.has(candRow.id)) score -= 12;
  if (candRow.promoted) score += 10;
  return score;
}

module.exports = {
  extractChapters,
  analyzeVideoSeo,
  loadRankingContext,
  scoreFeedVideo,
  scoreSearchMatch,
  scoreRelatedVideo
};
