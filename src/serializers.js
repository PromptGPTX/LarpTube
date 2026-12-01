const { DEFAULT_STUDIO_SETTINGS, safeParseJson } = require('./db');
const { analyzeVideoSeo } = require('./algorithm');
const { sanitizeExternalHttpUrl } = require('./uploadGuard');

function formatCompactCount(num = 0) {
  const n = Number(num || 0);
  if (!Number.isFinite(n) || n < 1000) return String(Math.max(0, Math.round(n)));
  const units = [
    [1e12, 'T'],
    [1e9, 'B'],
    [1e6, 'M'],
    [1e3, 'K']
  ];
  for (const [threshold, suffix] of units) {
    if (n >= threshold) {
      const val = n / threshold;
      const str = val >= 100 || Number.isInteger(val)
        ? Math.round(val).toString()
        : val.toFixed(2).replace(/\.?0+$/, '');
      return `${str}${suffix}`;
    }
  }
  return String(Math.round(n));
}

function timeAgo(ts) {
  const sec = Math.max(1, Math.floor((Date.now() - Number(ts || Date.now())) / 1000));
  if (sec < 60) return 'Just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} minute${min === 1 ? '' : 's'} ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} hour${hr === 1 ? '' : 's'} ago`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `${day} day${day === 1 ? '' : 's'} ago`;
  const mo = Math.floor(day / 30);
  return `${mo} month${mo === 1 ? '' : 's'} ago`;
}

function mergeStudioSettings(rawJson) {
  const saved = safeParseJson(rawJson, {});
  return {
    general: { ...DEFAULT_STUDIO_SETTINGS.general, ...(saved.general || {}) },
    channel: { ...DEFAULT_STUDIO_SETTINGS.channel, ...(saved.channel || {}) },
    uploadDefaults: { ...DEFAULT_STUDIO_SETTINGS.uploadDefaults, ...(saved.uploadDefaults || {}) },
    permissions: Array.isArray(saved.permissions) ? saved.permissions : DEFAULT_STUDIO_SETTINGS.permissions,
    communityModeration: { ...DEFAULT_STUDIO_SETTINGS.communityModeration, ...(saved.communityModeration || {}) },
    agreements: { ...DEFAULT_STUDIO_SETTINGS.agreements, ...(saved.agreements || {}) },
    membershipGrowth: { ...DEFAULT_STUDIO_SETTINGS.membershipGrowth, ...(saved.membershipGrowth || {}) },
    supporterPerks: { ...DEFAULT_STUDIO_SETTINGS.supporterPerks, ...(saved.supporterPerks || {}) }
  };
}

function formatChannel(row) {
  if (!row) return null;
  const subsCount = Number(row.subscribers_count || 0);
  return {
    id: row.id,
    name: row.name,
    handle: row.handle,
    avatar: row.avatar || '',
    banner: row.banner || '',
    watermark: row.watermark || '',
    watermarkTiming: row.watermark_timing || 'entire',
    watermarkStartSeconds: Number(row.watermark_start_seconds ?? 5),
    isOfficial: Boolean(row.is_official),
    bio: row.bio || '',
    country: row.country || 'Global',
    contactEmail: row.contact_email || '',
    links: safeParseJson(row.links_json, [])
      .map((l) => ({ title: String(l?.title || ''), url: sanitizeExternalHttpUrl(l?.url || '') }))
      .filter((l) => l.url),
    featuredVideoId: row.featured_video_id || '',
    returningVideoId: row.returning_video_id || '',
    layout: safeParseJson(row.layout_json, {
      show_for_you_shelf: true,
      show_uploads_shelf: true,
      show_shorts_shelf: true,
      show_music_shelf: true,
      show_posts_shelf: true,
      show_playlists_shelf: true,
      show_membership_tab: true
    }),
    membershipTiers: safeParseJson(row.membership_tiers_json, []),
    customEmojis: safeParseJson(row.custom_emojis_json, []),
    studioSettings: mergeStudioSettings(row.studio_settings_json),
    subscribersCount: subsCount,
    subscribersText: `${formatCompactCount(subsCount)} subscriber${subsCount === 1 ? '' : 's'}`,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function formatVideo(row, channelRow) {
  if (!row) return null;
  const views = Number(row.views || 0);
  return {
    videoId: row.id,
    title: row.title,
    description: row.description || '',
    filename: row.filename || '',
    mediaUrl: row.media_url,
    audioUrl: row.audio_url || '',
    thumbnail: row.thumbnail_url || '',
    thumbnailCandidates: safeParseJson(row.thumbnail_candidates_json, []),
    thumbnailAB: safeParseJson(row.thumbnail_ab_json, []),
    qualities: safeParseJson(row.qualities_json, {}),
    duration: row.content_kind === 'live' ? 'LIVE' : (row.duration || '0:00'),
    durationSeconds: Number(row.duration_seconds || 0),
    category: row.category || 'People & Blogs',
    contentKind: row.content_kind || 'video',
    visibility: row.visibility || 'public',
    madeForKids: Boolean(row.made_for_kids),
    ageRestricted: Boolean(row.age_restricted),
    paidPromotion: Boolean(row.paid_promotion),
    aiAltered: Boolean(row.ai_altered),
    allowAutoChapters: row.allow_auto_chapters !== 0,
    allowEmbedding: row.allow_embedding !== 0,
    notifySubscribers: row.notify_subscribers !== 0,
    shortsRemixing: row.shorts_remixing || 'all',
    language: row.language || 'English',
    captionCert: row.caption_cert || 'None',
    recordingDate: row.recording_date || '',
    recordingLocation: row.recording_location || '',
    license: row.license || 'Standard LarpTube License',
    commentsMode: row.comments_mode || 'on',
    commentsModeration: row.comments_moderation || 'basic',
    commentsWho: row.comments_who || 'anyone',
    commentsSort: row.comments_sort || 'top',
    showLikes: row.show_likes !== 0,
    premiere: Boolean(row.premiere),
    scheduledAt: row.scheduled_at || '',
    subtitles: safeParseJson(row.subtitles_json, []),
    endScreen: safeParseJson(row.end_screen_json, []),
    cards: safeParseJson(row.cards_json, []),
    checks: safeParseJson(row.checks_json, { status: 'passed', issues: [] }),
    kidsAgeGroup: row.kids_age_group || '',
    kidsCategory: row.kids_category || '',
    musicArtist: row.music_artist || channelRow?.name || '',
    musicAlbum: row.music_album || '',
    musicGenre: row.music_genre || '',
    lyrics: row.lyrics || '',
    tags: safeParseJson(row.tags_json, []),
    seoKeywords: row.seo_keywords || '',
    seo: analyzeVideoSeo(row, channelRow ? { studioSettings: mergeStudioSettings(channelRow.studio_settings_json) } : null),
    promoted: Boolean(row.promoted),
    promoteHeadline: row.promote_headline || '',
    promotedAt: Number(row.promoted_at || 0),
    fileHash: row.file_hash || '',
    copyrightStatus: row.copyright_status || 'none',
    restrictionsText: row.restrictions_text || 'None',
    isShort: row.content_kind === 'short',
    isLive: row.content_kind === 'live',
    isMusic: row.content_kind === 'music' || row.category === 'Music',
    isKids: Boolean(row.made_for_kids) || row.content_kind === 'kids' || Boolean(row.kids_age_group),
    membersOnly: Boolean(row.members_only),
    views,
    viewsText: `${views.toLocaleString()} view${views === 1 ? '' : 's'}`,
    watchSeconds: Number(row.watch_seconds || 0),
    publishedText: timeAgo(row.created_at),
    createdAt: row.created_at,
    channelId: row.channel_id,
    channelName: channelRow?.name || 'Creator',
    channelHandle: channelRow?.handle || '',
    channelAvatar: channelRow?.avatar || ''
  };
}

module.exports = {
  timeAgo,
  formatCompactCount,
  mergeStudioSettings,
  formatChannel,
  formatVideo
};
